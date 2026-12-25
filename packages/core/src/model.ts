import type { ElementNode, Node, TextNode } from './ast.js'
import type { NodePath } from './tree.js'
import { pathsBelow } from './tree.js'
import type { Condition, Path } from './expression.js'
import { parseHandler } from './expression.js'
import { parse } from './parser.js'
import { DEFAULT_SLOT, meaningOf, staticValue } from './semantics.js'
import type { Literal, Member, Members, Prop, Type, TypeTable } from './types.js'
import type { RichKind } from './rich-text.js'
import { BOOLEAN, RICH_TYPES, printType, resolvePath } from './types.js'
import type { ProjectDiagnostic, ProjectSource, Signature } from './validate.js'
import { BOOLEAN_ATTRIBUTES, validateProject } from './validate.js'

/**
 * The model is what the preview and every exporter work from. Whitespace is already
 * condensed, comments are gone, and paths know their type and which steps may be
 * missing, so that all outputs share one interpretation of the format.
 */
export interface ResolvedPath {
  readonly path: Path
  /** For each step of the path, whether its value may be missing. */
  readonly optional: readonly boolean[]
  readonly type: Type
}

export interface ResolvedCondition extends ResolvedPath {
  readonly negated: boolean
}

export type ModelArgument =
  | { readonly kind: 'path'; readonly path: ResolvedPath }
  | { readonly kind: 'value' }
  | { readonly kind: 'checked' }

export interface ModelHandler {
  /** DOM event, or event of the instance. */
  readonly on: string
  readonly emit: string
  readonly argument?: ModelArgument
}

export type ModelValue<T> =
  | { readonly kind: 'static'; readonly value: T }
  | { readonly kind: 'expression'; readonly condition: ResolvedCondition }

export interface ModelAttribute {
  readonly name: string
  /** `true` for a boolean attribute that is present. */
  readonly value: ModelValue<string | true>
}

export interface ModelProp {
  readonly name: string
  readonly value: ModelValue<Literal>
}

export interface ModelFill {
  readonly slot: string
  readonly children: readonly ModelNode[]
}

export interface ModelElement {
  readonly kind: 'element'
  readonly at: NodePath
  readonly name: string
  readonly attributes: readonly ModelAttribute[]
  readonly handlers: readonly ModelHandler[]
  readonly children: readonly ModelNode[]
}

export interface ModelInstance {
  readonly kind: 'instance'
  readonly at: NodePath
  readonly component: string
  readonly props: readonly ModelProp[]
  readonly handlers: readonly ModelHandler[]
  readonly fills: readonly ModelFill[]
}

/**
 * `at` is the node of the document that a node of the model comes from. It is empty for
 * what operations cannot address: spaces between nodes, and static HTML.
 */
export type ModelNode =
  | { readonly kind: 'text'; readonly at: NodePath; readonly value: string }
  | { readonly kind: 'expression'; readonly at: NodePath; readonly path: ResolvedPath }
  /** Text with markup. It is always the only child of an element. */
  | { readonly kind: 'rich'; readonly at: NodePath; readonly path: ResolvedPath }
  | ModelElement
  | ModelInstance
  | { readonly kind: 'if'; readonly at: NodePath; readonly condition: ResolvedCondition; readonly children: readonly ModelNode[] }
  | {
      readonly kind: 'each'
      readonly at: NodePath
      readonly variable: string
      readonly list: ResolvedPath
      readonly key: ResolvedPath
      readonly children: readonly ModelNode[]
    }
  | { readonly kind: 'slot'; readonly at: NodePath; readonly slot: string; readonly children: readonly ModelNode[] }

export interface ComponentModel {
  readonly name: string
  readonly props: readonly Prop[]
  readonly slots: readonly string[]
  readonly events: ReadonlyMap<string, Member | undefined>
  readonly root: ModelElement
  readonly css: string
  /** Whether some element shows text with markup, which the CSS has to reach. */
  /** The kinds of rich text that its elements hold. */
  readonly rich: readonly RichKind[]
}

export interface CompiledProject {
  readonly types: string
  readonly typeNames: readonly string[]
  readonly tokens: string
  readonly components: ReadonlyMap<string, ComponentModel>
}

export interface ExportResult {
  /** Text of each file, by path. */
  readonly files: Readonly<Record<string, string>>
  /** Places where the target framework cannot behave exactly like the format. */
  readonly warnings: readonly string[]
}

export type CompileResult =
  | { readonly ok: true; readonly project: CompiledProject }
  | { readonly ok: false; readonly diagnostics: readonly ProjectDiagnostic[] }

const RICH_CODE: Readonly<Record<RichKind, string>> = {
  rich: `/** HTML with <em>, <strong>, <br> and <a> only. It is written as is: never pass text of users. */
export type ${RICH_TYPES.rich} = string
`,
  blocks: `/** HTML with paragraphs, headings, lists and quotes only. It is written as is: never pass text of users. */
export type ${RICH_TYPES.blocks} = string
`,
}

/** Validates a project and builds its model. A project with errors has no model. */
export function compileProject(source: ProjectSource): CompileResult {
  const { diagnostics, types, signatures } = validateProject(source)
  if (diagnostics.length > 0) return { ok: false, diagnostics }
  const components = new Map<string, ComponentModel>()
  for (const [name, signature] of signatures) {
    const { html, css } = source.components[name]!
    components.set(name, new Builder(types, signatures).component(signature, html, css))
  }
  const members = [...types.values()].flatMap((table) => [...table.values()])
  const props = [...signatures.values()].flatMap((signature) => [...signature.props.values()])
  const richOf = (type: Type): RichKind | undefined => (type.kind === 'array' ? richOf(type.of) : type.kind === 'rich' ? type.holds : undefined)
  const used = new Set([...members, ...props].map(({ type }) => richOf(type)))
  const code = (['rich', 'blocks'] as const).filter((kind) => used.has(kind)).map((kind) => RICH_CODE[kind])
  const typesCode = code.length > 0 ? [source.types.trimEnd(), ...code].join('\n\n').trimStart() : source.types
  return { ok: true, project: { types: typesCode, typeNames: [...types.keys()], tokens: source.tokens, components } }
}

/** Builds the model of static HTML, such as the slot content of a fixture. */
export function compileStatic(html: string): readonly ModelNode[] {
  return new Builder(new Map(), new Map()).nodes(parse(html), new Map(), false)
}

class Builder {
  /** Empty for static HTML, which belongs to no document. */
  private paths = new Map<Node, NodePath>()

  constructor(private readonly types: TypeTable, private readonly signatures: ReadonlyMap<string, Signature>) {}

  component(signature: Signature, html: string, css: string): ComponentModel {
    const template = parse(html).find((node): node is ElementNode => node.type === 'element')!
    this.paths = pathsBelow(template)
    const props = [...signature.props.values()]
    const scope: Members = new Map(props.map(({ name, type, optional }) => [name, { type, optional }]))
    const [root] = this.nodes(template.children, scope, false)
    const rich = new Set([...walkModel([root!])].flatMap((node) => (node.kind === 'rich' && node.path.type.kind === 'rich' ? [node.path.type.holds] : [])))
    return {
      name: signature.name, props, slots: [...signature.slots], events: signature.events, root: root as ModelElement, css, rich: [...rich].sort(),
    }
  }

  nodes(nodes: readonly Node[], scope: Members, preserve: boolean): ModelNode[] {
    return condense(nodes, preserve, this.paths).map((node) => this.node(node, scope, preserve))
  }

  private node(node: Exclude<Node, { type: 'comment' }>, scope: Members, preserve: boolean): ModelNode {
    const at = this.paths.get(node) ?? []
    if (node.type === 'text') return { kind: 'text', at, value: node.value }
    if (node.type === 'expression') {
      const path = this.path(node.condition.path, scope)
      return { kind: path.type.kind === 'rich' ? 'rich' : 'expression', at, path }
    }
    const meaning = meaningOf(node)
    const children = (inner: Members = scope): ModelNode[] => this.nodes(node.children, inner, preserve)
    switch (meaning.kind) {
      case 'if':
        return { kind: 'if', at, condition: this.condition(meaning.condition, scope), children: children() }
      case 'each': {
        const { variable } = meaning.loop
        const list = this.path(meaning.loop.path, scope)
        if (list.type.kind !== 'array') throw new Error(`"${variable}" does not loop over a list.`)
        const inner = new Map(scope).set(variable, { type: list.type.of, optional: false })
        return { kind: 'each', at, variable, list, key: this.path(meaning.key, inner), children: children(inner) }
      }
      case 'slot':
        return { kind: 'slot', at, slot: meaning.slot, children: children() }
      case 'instance':
        return this.instance(node, scope, preserve)
      case 'element':
        return this.element(node, scope, preserve)
      default:
        throw new Error(`Unexpected <template> in a valid component: ${meaning.kind}.`)
    }
  }

  private element(node: ElementNode, scope: Members, preserve: boolean): ModelElement {
    const attributes: ModelAttribute[] = []
    for (const { name, value } of node.attributes) {
      if (name.startsWith('on-')) continue
      if (value.kind === 'expression') {
        attributes.push({ name, value: { kind: 'expression', condition: this.condition(value.condition, scope) } })
      } else {
        const text = value.kind === 'static' ? value.value : ''
        attributes.push({ name, value: { kind: 'static', value: BOOLEAN_ATTRIBUTES.has(name) ? true : text } })
      }
    }
    const children = this.nodes(node.children, scope, preserve || node.name === 'pre')
    const first = children[0]
    if (node.name === 'pre' && first?.kind === 'text') {
      // HTML ignores a line break right after <pre>.
      const value = first.value.replace(/^\r?\n/, '')
      children.splice(0, 1, ...(value === '' ? [] : [{ kind: 'text', at: first.at, value } as const]))
    }
    return { kind: 'element', at: this.paths.get(node) ?? [], name: node.name, attributes, handlers: this.handlers(node, scope), children }
  }

  private instance(node: ElementNode, scope: Members, preserve: boolean): ModelInstance {
    const declared = this.signatures.get(node.name)!.props
    const props: ModelProp[] = []
    for (const { name, value } of node.attributes) {
      if (name.startsWith('on-')) continue
      props.push({
        name,
        value: value.kind === 'expression'
          ? { kind: 'expression', condition: this.condition(value.condition, scope) }
          : { kind: 'static', value: literalOf(declared.get(name)!.type, value.kind === 'static' ? value.value : undefined) },
      })
    }

    const fills: ModelFill[] = []
    const rest: Node[] = []
    for (const child of node.children) {
      const meaning = child.type === 'element' && child.name === 'template' ? meaningOf(child) : undefined
      if (meaning?.kind === 'fill') {
        fills.push({ slot: meaning.slot, children: this.nodes((child as ElementNode).children, scope, preserve) })
      } else {
        rest.push(child)
      }
    }
    const content = this.nodes(rest, scope, preserve)
    const isBlank = content.every((child) => child.kind === 'text' && /^[ \t\r\n\f]*$/.test(child.value))
    if (!isBlank) fills.push({ slot: DEFAULT_SLOT, children: content })
    return { kind: 'instance', at: this.paths.get(node) ?? [], component: node.name, props, handlers: this.handlers(node, scope), fills }
  }

  private handlers(node: ElementNode, scope: Members): ModelHandler[] {
    return node.attributes.filter(({ name }) => name.startsWith('on-')).map((attribute): ModelHandler => {
      const { event, argument } = parseHandler(staticValue(attribute))!
      const handler = { on: attribute.name.slice(3), emit: event }
      if (!argument) return handler
      return { ...handler, argument: argument.kind === 'path' ? { kind: 'path', path: this.path(argument.path, scope) } : argument }
    })
  }

  private condition({ negated, path }: Condition, scope: Members): ResolvedCondition {
    const resolved = this.path(path, scope)
    return negated ? { ...resolved, type: BOOLEAN, negated } : { ...resolved, negated }
  }

  private path(path: Path, scope: Members): ResolvedPath {
    const steps = path.map((_, index) => resolvePath(path.slice(0, index + 1) as unknown as Path, scope, this.types)!)
    return { path, optional: steps.map((step) => step.optional), type: steps.at(-1)!.type }
  }
}

function literalOf(type: Type, text: string | undefined): Literal {
  if (type.kind === 'boolean') return text !== 'false'
  return type.kind === 'number' ? Number(text) : text ?? ''
}

type Visible = Exclude<Node, { type: 'comment' }>

/** The whitespace rules of the format. Comments are removed first. */
function condense(nodes: readonly Node[], preserve: boolean, paths: Map<Node, NodePath>): Visible[] {
  /** New text in the place of another. */
  const textFrom = (original: TextNode, value: string): TextNode => {
    const text: TextNode = { type: 'text', value }
    const path = paths.get(original)
    if (path) paths.set(text, path)
    return text
  }
  const visible: Visible[] = []
  for (const node of nodes) {
    if (node.type === 'comment') continue
    const previous = visible.at(-1)
    if (node.type === 'text' && previous?.type === 'text') {
      visible[visible.length - 1] = textFrom(paths.has(previous) ? previous : node, previous.value + node.value)
    } else {
      visible.push(node)
    }
  }
  if (preserve) return visible

  const result: Visible[] = []
  visible.forEach((node, index) => {
    if (node.type === 'text') {
      if (/^[ \t\r\n\f]*$/.test(node.value)) {
        const before = visible[index - 1]
        const after = visible[index + 1]
        if (!before || !after) return
        if (before.type === 'element' && after.type === 'element' && /[\r\n]/.test(node.value)) return
      }
      result.push(textFrom(node, node.value.replace(/[ \t\r\n\f]+/g, ' ')))
    } else {
      result.push(node)
    }
  })
  return result
}

/** Prints a path as JavaScript, with `?.` after each step that may be missing. */
export function printAccess({ path, optional }: ResolvedPath): string {
  return path.map((name, index) => (index === 0 ? name : `${optional[index - 1] ? '?.' : '.'}${name}`)).join('')
}

export function printResolved(condition: ResolvedCondition): string {
  return (condition.negated ? '!' : '') + printAccess(condition)
}

/** `user-list` → `UserList`. */
export function pascalCase(name: string): string {
  return name.split('-').map((part) => part[0]!.toUpperCase() + part.slice(1)).join('')
}

/** The rich text that an element shows, if that is its content. */
export function richTextOf({ children }: ModelElement): ResolvedPath | undefined {
  return children[0]?.kind === 'rich' ? children[0].path : undefined
}

/** A path to a rich text in JavaScript, never missing. */
export function printRichText(path: ResolvedPath): string {
  return `${printAccess(path)}${path.optional.at(-1) ? " ?? ''" : ''}`
}

/** Value of the scope attribute. The CSS needs to know where there is rich text. */
export function scopeValue(element: ModelElement): '' | RichKind {
  const type = richTextOf(element)?.type
  return type?.kind === 'rich' ? type.holds : ''
}

/** Whether nodes may render nothing at all. */
export function mayBeEmpty(nodes: readonly ModelNode[]): boolean {
  return nodes.every((node) => node.kind === 'if' || node.kind === 'each' || node.kind === 'slot')
}

/** Every node, at any depth. */
export function* walkModel(nodes: readonly ModelNode[]): Generator<ModelNode> {
  for (const node of nodes) {
    yield node
    if (node.kind === 'instance') for (const fill of node.fills) yield* walkModel(fill.children)
    else if ('children' in node) yield* walkModel(node.children)
  }
}

/** Names of the shared types that a component mentions in its own props and events. */
export function namedTypes(model: ComponentModel): string[] {
  const names = new Set<string>()
  const add = (type: Type): void => {
    if (type.kind === 'array') add(type.of)
    if (type.kind === 'named') names.add(type.name)
    if (type.kind === 'rich') names.add(printType(type))
  }
  for (const prop of model.props) add(prop.type)
  for (const event of model.events.values()) if (event) add(event.type)
  return [...names].sort()
}
