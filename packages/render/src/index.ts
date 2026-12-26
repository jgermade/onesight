import type {
  CompiledProject, ComponentModel, DataPath, ModelArgument, ModelElement, ModelHandler, ModelInstance, ModelLink, ModelNode,
  NodePath, ResolvedCondition, ResolvedPath,
} from '@onesight/core'
import { watchAway } from './away.js'
import { compileStatic, scopeAttribute, scopeCss, scopeValue } from '@onesight/core'

export { watchAway }

export interface RenderOptions {
  readonly props: Readonly<Record<string, unknown>>
  /** Static HTML by slot name, as fixtures give it. */
  readonly slots?: Readonly<Record<string, string>>
  readonly onEvent?: (event: string, argument: unknown) => void
  /**
   * Called for every element and text that the component writes, with its place in the
   * document. Another component counts as one node: the root element of its instance.
   * `items` has, for each variable of the lists around it, where its item is in the props.
   */
  readonly onNode?: (node: Node, at: NodePath, items: Items) => void
  /** Called for every text at any depth that shows a value of the props, with its place in them. */
  readonly onValue?: (text: Text, place: DataPath) => void
  /** Called when the user follows a link to a view, at any depth, instead of what the browser does. */
  readonly onLink?: (view: string, params: Readonly<Record<string, unknown>>) => void
}

export type Items = ReadonlyMap<string, DataPath>

type Scope = ReadonlyMap<string, unknown>

/** What the nodes written by one component need to render. */
interface Frame {
  /** `undefined` for slot content that belongs to no component. */
  readonly component: string | undefined
  readonly scope: Scope
  readonly items: Items
  /** Where the value of each name in scope is in the props of the outermost component, if it is there. */
  readonly places: ReadonlyMap<string, DataPath | undefined>
  readonly slots: ReadonlyMap<string, (namespace: string) => Node[]>
  readonly emit: (event: string, argument: unknown) => void
  readonly onNode?: RenderOptions['onNode']
}

const HTML = 'http://www.w3.org/1999/xhtml'
const SVG = 'http://www.w3.org/2000/svg'
const MATHML = 'http://www.w3.org/1998/Math/MathML'

/** Tokens and the scoped CSS of every component. */
export function renderStyles(project: CompiledProject): string {
  const styles = [...project.components.values()].map(({ name, css, rich }) => scopeCss(css, name, rich))
  return [project.tokens, ...styles].join('\n')
}

/** Renders a component once. To show other props, render it again. */
export function renderComponent(
  project: CompiledProject,
  name: string,
  { props, slots = {}, onEvent = () => {}, onNode, onValue, onLink }: RenderOptions,
  document: Document,
): Element {
  const model = componentOf(project, name)
  watchAway(document)
  const none = { component: undefined, scope: new Map(), items: new Map(), places: new Map(), slots: new Map(), emit: () => {} }
  const content = Object.entries(slots).map(([slot, html]) => {
    const nodes = compileStatic(html)
    return [slot, (namespace: string) => renderer.nodes(nodes, none, namespace)] as const
  })
  const renderer = new Renderer(project, document, onValue, onLink)
  const places = new Map(model.props.map(({ name }) => [name, [name]]))
  return renderer.component(model, props, places, new Map(content), onEvent, HTML, onNode)
}

function componentOf(project: CompiledProject, name: string): ComponentModel {
  const model = project.components.get(name)
  if (!model) throw new Error(`There is no component "${name}".`)
  return model
}

class Renderer {
  constructor(
    private readonly project: CompiledProject, private readonly document: Document,
    private readonly onValue: RenderOptions['onValue'], private readonly onLink: RenderOptions['onLink'],
  ) {}

  component(
    model: ComponentModel,
    props: Readonly<Record<string, unknown>>,
    places: Frame['places'],
    slots: Frame['slots'],
    emit: Frame['emit'],
    namespace: string,
    onNode?: RenderOptions['onNode'],
  ): Element {
    const scope = new Map(model.props.map((prop) => [prop.name, props[prop.name] ?? prop.default]))
    const frame: Frame = { component: model.name, scope, items: new Map(), places, slots, emit, ...(onNode && { onNode }) }
    const root = model.root.kind === 'instance' ? this.instance(model.root, frame, namespace) : this.element(model.root, frame, namespace)
    onNode?.(root, model.root.at, new Map())
    return root
  }

  nodes(nodes: readonly ModelNode[], frame: Frame, namespace: string): Node[] {
    return nodes.flatMap((node) => this.node(node, frame, namespace))
  }

  private node(node: ModelNode, frame: Frame, namespace: string): Node[] {
    const track = <T extends Node>(created: T): T[] => {
      if (node.at.length > 0) frame.onNode?.(created, node.at, frame.items)
      return [created]
    }
    switch (node.kind) {
      case 'text':
        return track(this.document.createTextNode(node.value))
      case 'expression':
        return track(this.show(this.document.createTextNode(String(read(node.path, frame.scope) ?? '')), node.path, frame))
      case 'rich': {
        const template = this.document.createElement('template')
        // `compileProject` refuses what is not valid in the fixtures.
        template.innerHTML = String(read(node.path, frame.scope) ?? '')
        const content = this.document.importNode(template.content, true)
        // Its tags are not nodes of the document: only the texts say where they come from.
        const walker = this.document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) track(this.show(walker.currentNode as Text, node.path, frame))
        return [...content.childNodes]
      }
      case 'if':
        return test(node.condition, frame.scope) ? this.nodes(node.children, frame, namespace) : []
      case 'each': {
        const list = (read(node.list, frame.scope) ?? []) as readonly unknown[]
        const path = placeIn(node.list.path, frame.items)
        const place = placeOf(node.list, frame.places)
        return list.flatMap((item, index) => {
          const scope = new Map(frame.scope).set(node.variable, item)
          const items = new Map(frame.items).set(node.variable, [...path, String(index)])
          const places = new Map(frame.places).set(node.variable, place && [...place, String(index)])
          return this.nodes(node.children, { ...frame, scope, items, places }, namespace)
        })
      }
      case 'slot':
        return frame.slots.get(node.slot)?.(namespace) ?? this.nodes(node.children, frame, namespace)
      case 'instance':
        return track(this.instance(node, frame, namespace))
      case 'element':
        return track(this.element(node, frame, namespace))
    }
  }

  private show(text: Text, path: ResolvedPath, frame: Frame): Text {
    const place = placeOf(path, frame.places)
    if (place) this.onValue?.(text, place)
    return text
  }

  private instance(node: ModelInstance, frame: Frame, namespace: string): Element {
    const props: Record<string, unknown> = {}
    const places = new Map<string, DataPath | undefined>()
    for (const { name, value } of node.props) {
      props[name] = value.kind === 'static' ? value.value : evaluate(value.condition, frame.scope)
      if (value.kind === 'expression' && !value.condition.negated) places.set(name, placeOf(value.condition, frame.places))
    }
    const slots = node.fills.map((fill) => [fill.slot, (inner: string) => this.nodes(fill.children, frame, inner)] as const)
    const emit = (event: string, argument: unknown): void => {
      const handler = node.handlers.find(({ on }) => on === event)
      if (handler) frame.emit(handler.emit, argumentOf(handler.argument, frame.scope, () => argument))
    }
    return this.component(componentOf(this.project, node.component), props, places, new Map(slots), emit, namespace)
  }

  private element(node: ModelElement, frame: Frame, parentNamespace: string): Element {
    const namespace = node.name === 'svg' ? SVG : node.name === 'math' ? MATHML : parentNamespace
    const element = this.document.createElementNS(namespace, node.name)
    if (frame.component) element.setAttribute(scopeAttribute(frame.component), scopeValue(node))
    const childNamespace = node.name === 'foreignObject' ? HTML : namespace
    element.append(...this.nodes(node.children, frame, childNamespace))
    for (const { name, value } of node.attributes) {
      setAttribute(element, name, value.kind === 'static' ? value.value : evaluate(value.condition, frame.scope), value.kind)
    }
    if (node.link) this.link(element, node.link, frame.scope)
    for (const handler of node.handlers) this.listen(element, handler, frame)
    const away = node.handlers.map(({ on }) => on).filter((on) => on === 'escape' || on === 'outside')
    if (away.length > 0) element.setAttribute('data-onesight-hears', away.join(' '))
    return element
  }

  private link(element: Element, { view, params, address }: ModelLink, scope: Scope): void {
    if (address.some((part) => typeof part !== 'string')) {
      element.setAttribute('href', address.map((part) => (typeof part === 'string' ? part : encodeURIComponent(String(read(part, scope))))).join(''))
    }
    const { onLink } = this
    if (!onLink) return
    element.addEventListener('click', (event) => {
      event.preventDefault()
      onLink(view, Object.fromEntries(params.map(({ name, value }) => [name, value.kind === 'static' ? value.value : evaluate(value.condition, scope)])))
    })
  }

  private listen(element: Element, handler: ModelHandler, frame: Frame): void {
    element.addEventListener(handler.on, (event) => {
      if (handler.on === 'submit') event.preventDefault()
      const field = element as HTMLInputElement
      const current = (kind: 'value' | 'checked'): unknown => field[kind]
      frame.emit(handler.emit, argumentOf(handler.argument, frame.scope, current))
    })
  }
}

function setAttribute(element: Element, name: string, value: unknown, kind: 'static' | 'expression'): void {
  // The current value and state of a field are properties; the attributes are only initial.
  const isField = ['input', 'textarea', 'select'].includes(element.localName)
  if (isField && name === 'value' && (kind === 'expression' || element.localName !== 'input')) {
    ;(element as HTMLInputElement).value = String(value ?? '')
    return
  }
  if (isField && name === 'checked' && kind === 'expression') {
    ;(element as HTMLInputElement).checked = value === true
    return
  }
  const isText = /^(?:data|aria)-/.test(name)
  if (value === undefined || value === null || (value === false && !isText)) return
  element.setAttribute(name, value === true && !isText ? '' : String(value))
}

function argumentOf(argument: ModelArgument | undefined, scope: Scope, current: (kind: 'value' | 'checked') => unknown): unknown {
  if (!argument) return undefined
  return argument.kind === 'path' ? read(argument.path, scope) : current(argument.kind)
}

/** Where the value of a path is in the props of the component. */
export function placeIn([first, ...rest]: DataPath, items: Items): DataPath {
  return [...(items.get(first!) ?? [first!]), ...rest]
}

function placeOf({ path: [first, ...rest] }: ResolvedPath, places: Frame['places']): DataPath | undefined {
  const place = places.get(first!)
  return place && [...place, ...rest]
}

function read({ path }: ResolvedPath, scope: Scope): unknown {
  const [first, ...rest] = path
  return rest.reduce<unknown>((value, name) => (value as Record<string, unknown> | null | undefined)?.[name], scope.get(first))
}

function test(condition: ResolvedCondition, scope: Scope): boolean {
  return Boolean(read(condition, scope)) !== condition.negated
}

function evaluate(condition: ResolvedCondition, scope: Scope): unknown {
  return condition.negated ? test(condition, scope) : read(condition, scope)
}

