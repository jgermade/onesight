import type {
  CompiledProject, ComponentModel, DataPath, ModelArgument, ModelElement, ModelHandler, ModelInstance, ModelLink, ModelNode,
  ModelChart, ModelValue, NodePath, ResolvedCondition, ResolvedPath,
} from '@onesight/core'
import { watchAway } from './away.js'
import { masked, unmasked, watchMask } from './mask.js'
import { drawChart, drawLabels, drawTicks } from './chart.js'
import { compileStatic, scopeAttribute, scopeCss, scopeValue } from '@onesight/core'

export { watchAway, watchMask }

export interface RenderOptions {
  readonly props: Readonly<Record<string, unknown>>
  /** Static HTML by slot name, as fixtures give it. */
  readonly slots?: Readonly<Record<string, string>>
  /** What the component remembers, if it is not what it starts with. */
  readonly remembers?: Readonly<Record<string, unknown>> | undefined
  /** What every component inside remembers. Who draws again something that people use gives the same one. */
  readonly memory?: Memory
  /** Called for the root of a component that is drawn again because of what it remembers, before it is seen. */
  readonly onRedraw?: (root: Element) => void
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
  readonly onLink?: OnLink
  /**
   * An app that is inside is drawn as its first state. Who knows in which one it is now says which component that is, and hears it.
   * `key` is where the app is, and `tell` is for what uses it.
   */
  readonly onApp?: (app: string, key: string, props: Readonly<Record<string, unknown>>, tell: (event: string, argument: unknown) => void) => ShownApp | undefined
}
type OnLink = (view: string, params: Readonly<Record<string, unknown>>) => void

/** The state that an app is in. */
export interface ShownApp {
  readonly component: string
  readonly props: Readonly<Record<string, unknown>>
  /** What is inside of it only goes on remembering with the same one. */
  readonly key: string
  readonly onEvent: (event: string, argument: unknown) => void
  readonly onLink: OnLink
}

/** By the place of each component, which is the same in each drawing. */
export type Memory = Map<string, { readonly values: Map<string, unknown>; redraw: () => void }>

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
  /** Where the component is, and the keys of the lists around. */
  readonly key: string
  readonly row: string
  readonly memory: ReadonlyMap<string, unknown>
  readonly remember: (changes: ReadonlyMap<string, unknown>) => void
  readonly onNode?: RenderOptions['onNode']
  readonly onLink?: OnLink | undefined
}

const HTML = 'http://www.w3.org/1999/xhtml'
const SVG = 'http://www.w3.org/2000/svg'
const MATHML = 'http://www.w3.org/1998/Math/MathML'

/** Tokens and the scoped CSS of every component. */
export function renderStyles(project: CompiledProject): string {
  const styles = [...project.components.values()].map(({ name, css, rich }) => scopeCss(css, name, rich))
  return [project.tokens, ...styles].join('\n')
}

/** Renders a component. To show other props, render it again. What it remembers changes by itself. */
export function renderComponent(
  project: CompiledProject,
  name: string,
  { props, slots = {}, remembers, memory = new Map(), onEvent = () => {}, onNode, onValue, onLink, onApp, onRedraw }: RenderOptions,
  document: Document,
): Element {
  const model = componentOf(project, name)
  watchAway(document)
  watchMask(document)
  const none = { component: undefined, scope: new Map(), items: new Map(), places: new Map(), slots: new Map(), emit: () => {}, key: '', row: '', memory: new Map(), remember: () => {}, onLink }
  const content = Object.entries(slots).map(([slot, html]) => {
    const nodes = compileStatic(html)
    return [slot, (namespace: string) => renderer.nodes(nodes, none, namespace)] as const
  })
  const renderer = new Renderer(project, document, memory, onValue, onApp, onRedraw)
  const places = new Map(model.props.map(({ name }) => [name, [name]]))
  const drawn = renderer.component(model, props, places, new Map(content), onEvent, HTML, '', onLink, remembers, onNode)
  renderer.forgetOthers()
  return drawn
}

function componentOf(project: CompiledProject, name: string): ComponentModel {
  const model = project.components.get(name)
  if (!model) throw new Error(`There is no component "${name}".`)
  return model
}

class Renderer {
  constructor(
    private readonly project: CompiledProject, private readonly document: Document, private readonly memory: Memory,
    private readonly onValue: RenderOptions['onValue'], private readonly onApp: RenderOptions['onApp'],
    private readonly onRedraw: RenderOptions['onRedraw'],
  ) {}

  /** The components that each one drew inside, and the ones that are being drawn. */
  private readonly drawn = new Map<string, Set<string>>()
  private readonly drawing: string[] = []

  private inside(key: string): string[] {
    return [...this.drawn.get(key) ?? []].flatMap((inner) => [inner, ...this.inside(inner)])
  }
  /** What is no longer there forgets. */
  forgetOthers(): void {
    for (const key of this.memory.keys()) if (!this.drawn.has(key)) this.memory.delete(key)
  }

  component(
    model: ComponentModel,
    props: Readonly<Record<string, unknown>>,
    places: Frame['places'],
    slots: Frame['slots'],
    emit: Frame['emit'],
    namespace: string,
    key: string,
    onLink: OnLink | undefined,
    start?: RenderOptions['remembers'],
    onNode?: RenderOptions['onNode'],
  ): Element {
    const memory = this.memory.get(key)?.values ?? new Map(model.remembers.map(({ name, default: first }) => [name, start?.[name] ?? first]))
    this.drawn.get(this.drawing.at(-1) ?? '')?.add(key)
    const draw = (): Element => {
      const scope = new Map([...model.props.map((prop) => [prop.name, props[prop.name] ?? prop.default] as const), ...memory])
      const frame: Frame = { component: model.name, scope, items: new Map(), places, slots, emit, key, row: '', memory, remember, onLink, ...(onNode && { onNode }) }
      this.drawn.set(key, new Set())
      this.drawing.push(key)
      const root = model.root.kind === 'instance' ? this.instance(model.root, frame, namespace) : this.element(model.root, frame, namespace)
      this.drawing.pop()
      onNode?.(root, model.root.at, new Map())
      return root
    }
    const remember = (changes: ReadonlyMap<string, unknown>): void => {
      if ([...changes].every(([name, value]) => memory.get(name) === value)) return
      for (const [name, value] of changes) memory.set(name, value)
      // Who contains it may have drawn it again since then.
      this.memory.get(key)?.redraw()
    }
    const redraw = (): void => {
      const before = this.inside(key)
      const next = draw()
      const now = new Set(this.inside(key))
      for (const inner of before) if (!now.has(inner)) this.memory.delete(inner)
      this.onRedraw?.(next)
      takePlace(root, next)
      root = next
    }
    if (memory.size > 0) this.memory.set(key, { values: memory, redraw })
    let root = draw()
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
        const value = read(node.list, frame.scope) ?? []
        const list = node.chart ? shapesOf(node.chart, value, frame.scope) : value as readonly unknown[]
        const path = placeIn(node.list.path, frame.items)
        // What a chart writes is not a value of the props that can be changed there.
        const place = node.chart ? undefined : placeOf(node.list, frame.places)
        return list.flatMap((item, index) => {
          const scope = new Map(frame.scope).set(node.variable, item)
          const items = new Map(frame.items).set(node.variable, [...path, String(index)])
          const places = new Map(frame.places).set(node.variable, place && [...place, String(index)])
          const row = node.chart ? frame.row : `${frame.row}[${String(read(node.key, scope))}]`
          return this.nodes(node.children, { ...frame, scope, items, places, row }, namespace)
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
      if (handler) act(handler, frame, () => argument)
    }
    const key = `${frame.key}/${node.at.join('.')}${frame.row}`
    const model = componentOf(this.project, node.component)
    const shown = model.isApp ? this.onApp?.(model.name, key, props, emit) : undefined
    if (shown) return this.component(componentOf(this.project, shown.component), shown.props, new Map(), new Map(), shown.onEvent, namespace, shown.key, shown.onLink)
    return this.component(model, props, places, new Map(slots), emit, namespace, key, frame.onLink)
  }

  private element(node: ModelElement, frame: Frame, parentNamespace: string): Element {
    const namespace = node.name === 'svg' ? SVG : node.name === 'math' ? MATHML : parentNamespace
    const element = this.document.createElementNS(namespace, node.name)
    if (frame.component) element.setAttribute(scopeAttribute(frame.component), scopeValue(node))
    const childNamespace = node.name === 'foreignObject' ? HTML : namespace
    element.append(...this.nodes(node.children, frame, childNamespace))
    const shape = node.attributes.find(({ name }) => name === MASK)?.value
    const mask = shape?.kind === 'static' ? String(shape.value) : undefined
    for (const { name, value } of node.attributes) {
      const given = value.kind === 'static' ? value.value : evaluate(value.condition, frame.scope)
      const isMasked = mask !== undefined && name === 'value' && value.kind === 'expression'
      setAttribute(element, name, isMasked ? masked(given as string | undefined, mask) : given, value.kind)
    }
    if (node.link) this.link(element, node.link, frame)
    for (const handler of node.handlers) this.listen(element, handler, frame)
    const away = node.handlers.map(({ on }) => on).filter((on) => on === 'escape' || on === 'outside')
    if (away.length > 0) element.setAttribute('data-onesight-hears', away.join(' '))
    return element
  }

  private link(element: Element, { view, params, address }: ModelLink, { scope, onLink }: Frame): void {
    if (address.some((part) => typeof part !== 'string')) {
      element.setAttribute('href', address.map((part) => (typeof part === 'string' ? part : encodeURIComponent(String(read(part, scope))))).join(''))
    }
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
      act(handler, frame, (kind) => (kind === 'value' && field.hasAttribute(MASK) ? unmasked(field.value) : field[kind]))
    })
  }
}

/** Tells the event, and then the component remembers something else. */
function act({ emit, argument, changes = [] }: ModelHandler, frame: Frame, current: (kind: 'value' | 'checked') => unknown): void {
  // The element that hears may be of before the last change.
  const scope = new Map([...frame.scope, ...frame.memory])
  if (emit !== undefined) frame.emit(emit, argumentOf(argument, scope, current))
  if (changes.length === 0) return
  frame.remember(new Map(changes.map(({ name, to }) =>
    [name, to.kind === 'static' ? to.value : to.kind === 'opposite' ? frame.memory.get(name) !== true : current(to.kind)])))
}

/** Where an element is, as the indexes of it and what is around it. */
function placeInside(element: Element, root: Element): number[] {
  const place: number[] = []
  for (let at = element; at !== root && at.parentElement; at = at.parentElement) place.unshift([...at.parentElement.children].indexOf(at))
  return place
}
/** Changes an element for another one. If the one that is being used is in it, the focus and the cursor go to the new one. */
export function takePlace(before: Element, next: Element): void {
  const { activeElement } = before.ownerDocument
  const focused = activeElement && before.contains(activeElement) ? activeElement as HTMLInputElement : undefined
  const place = focused && placeInside(focused, before)
  const cursor = focused && 'selectionStart' in focused ? [focused.selectionStart, focused.selectionEnd] as const : undefined
  before.replaceWith(next)
  const now = place?.reduce<Element | undefined>((element, index) => element?.children[index], next) as HTMLInputElement | undefined
  if (!now || now.localName !== focused?.localName) return
  now.focus()
  // Not every kind of field has a cursor.
  if (cursor && cursor[0] !== null) now.setSelectionRange(cursor[0], cursor[1])
}

const MASK = 'data-onesight-mask'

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

function shapesOf({ draws, part, of, series, stacked, ticks, min, max }: ModelChart, value: unknown, scope: Scope): readonly unknown[] {
  const list = Array.isArray(value) ? value : [value]
  const limit = (given: ModelValue<unknown> | undefined): number | undefined =>
    (given && (given.kind === 'static' ? given.value : evaluate(given.condition, scope)) as number | undefined) ?? undefined
  const row = (item: unknown): unknown[] => of.map((path) => read(path, new Map([['item', item]])))
  if (draws === 'labels') return drawLabels(part, list.map((item) => row(item)[0] as string))
  const rows = of.length > 0 ? list.map((item) => row(item) as number[]) : list
  const options = { series, stacked, min: limit(min), max: limit(max), ...(ticks !== undefined && { ticks }) }
  return draws === 'ticks' ? drawTicks(part, rows, options) : drawChart(part, rows, options)
}

function test(condition: ResolvedCondition, scope: Scope): boolean {
  return Boolean(read(condition, scope)) !== condition.negated
}

function evaluate(condition: ResolvedCondition, scope: Scope): unknown {
  return condition.negated ? test(condition, scope) : read(condition, scope)
}

