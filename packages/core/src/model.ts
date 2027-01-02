import type { Path } from './expression.js'
import type { NodePath } from './tree.js'
import type { Literal, Member, Prop, RichKind, Type } from './types.js'
import type { ProjectDiagnostic } from './validate.js'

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
  /** The event of the component that it tells, before it changes anything. */
  readonly emit?: string
  readonly argument?: ModelArgument
  /** What the component remembers from then on. */
  readonly changes?: readonly Change[]
}

export interface Change {
  readonly name: string
  readonly to: { readonly kind: 'opposite' | 'value' | 'checked' } | { readonly kind: 'static'; readonly value: Literal }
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

export interface ModelLink {
  readonly view: string
  readonly params: readonly ModelProp[]
  /** Texts as they are, and values to encode. With only texts, it is also the `href` of the element. */
  readonly address: readonly (string | ResolvedPath)[]
}

export interface ModelElement {
  readonly kind: 'element'
  readonly at: NodePath
  readonly name: string
  readonly attributes: readonly ModelAttribute[]
  readonly handlers: readonly ModelHandler[]
  readonly children: readonly ModelNode[]
  /** Where an `<a view>` goes. */
  readonly link?: ModelLink
}

export interface ModelInstance {
  readonly kind: 'instance'
  readonly at: NodePath
  readonly component: string
  readonly props: readonly ModelProp[]
  readonly handlers: readonly ModelHandler[]
  readonly fills: readonly ModelFill[]
}

export interface ModelChart {
  readonly draws: 'shapes' | 'ticks' | 'labels'
  readonly part: 'line' | 'area' | 'edge' | 'bars' | 'ring'
  /** Where the numbers are in each `item`, one for each series. In the labels, where the text is. */
  readonly of: readonly ResolvedPath[]
  readonly series: number
  readonly stacked: boolean
  readonly ticks?: number
  readonly min?: ModelValue<Literal>
  readonly max?: ModelValue<Literal>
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
      /** With it, the list is the shapes that draw the one of the path. */
      readonly chart?: ModelChart
    }
  | { readonly kind: 'slot'; readonly at: NodePath; readonly slot: string; readonly children: readonly ModelNode[] }

export interface ComponentModel {
  readonly name: string
  /** A screen, which nothing contains. */
  readonly isView: boolean
  /** An app seen from outside: it has inside the first of its states. */
  readonly isApp?: boolean
  readonly props: readonly Prop[]
  /** What it remembers by itself, each one with the value that it starts with. */
  readonly remembers: readonly Prop[]
  readonly slots: readonly string[]
  readonly events: ReadonlyMap<string, Member | undefined>
  /** In a view it can be another component. */
  readonly root: ModelElement | ModelInstance
  readonly css: string
  /** The kinds of rich text that its elements hold. */
  readonly rich: readonly RichKind[]
}

export interface CompiledProject {
  readonly types: string
  readonly typeNames: readonly string[]
  readonly tokens: string
  readonly components: ReadonlyMap<string, ComponentModel>
  readonly views: Views
  /** The map of the views. */
  readonly flow: readonly Flow[]
  /** In a design with apps, what each one does and the map of its states. */
  readonly apps?: Readonly<Record<string, { readonly does: App; readonly flow: readonly Flow[] }>>
  /** Where each app is used. */
  readonly places?: readonly AppPlace[]
}

/** An app inside of a state of another one. */
export interface AppPlace {
  readonly app: string
  readonly in: string
  readonly state: string
}

export interface Flow {
  readonly view: string
  /** As `/team/{id}`. */
  readonly address: string
  readonly to: readonly FlowStep[]
  /** Its events that are for the code of the user. */
  readonly free: readonly string[]
  /** Whether something takes there from the first view. */
  readonly isReached: boolean
}

export interface FlowStep {
  readonly view: string
  /** The event that takes there, or where the link is. */
  readonly event?: string
  readonly linkIn?: string
}

/** `$value` is the argument of the event. */
export type ViewAction =
  | { readonly go: string; readonly with?: Readonly<Record<string, unknown>> }
  | { readonly toggle: string }
  | { readonly set: string; readonly to: unknown }

/** A text, or one of the texts of the site. */
export type Words = string | { readonly $content: string }

/** What a view does, from `views.json`. */
export interface ViewSettings {
  readonly title?: Words
  /** What a web says of the page to others. */
  readonly description?: Words
  /** The same one in every language, or one for each. */
  readonly path?: string | Readonly<Record<string, string>>
  readonly params?: readonly string[]
  readonly state?: Readonly<Record<string, unknown>>
  readonly on?: Readonly<Record<string, ViewAction>>
}

/** What an app does, from `<app>.app.json`. The types are written as in `props`. */
export interface App {
  /** What who uses it gives. */
  readonly needs?: Readonly<Record<string, string>>
  /** What it has while it lasts. Without a value to start with, it is not there until a state keeps it. */
  readonly keeps?: Readonly<Record<string, string>>
  readonly asks?: Readonly<Record<string, { readonly with?: Readonly<Record<string, string>>; readonly gives?: string }>>
  /** Its events for who uses it, with the type of their value. */
  readonly tells?: Readonly<Record<string, string | null>>
  readonly start?: string
  readonly states?: Readonly<Record<string, AppState>>
}

export interface AppState extends Omit<ViewSettings, 'state' | 'on'> {
  /** What its events change, with the value that it has each time that somebody enters. */
  readonly keeps?: Readonly<Record<string, unknown>>
  readonly on?: Readonly<Record<string, AppAct>>
  /** What it asks for when somebody enters, and its two ways out. */
  readonly ask?: string
  readonly done?: AppAct
  readonly failed?: AppAct
}

/** A value is `$value`, which is what comes with the event, something that the app has, `{receipt}`, or one that is written. */
export interface AppAct {
  readonly go?: string
  readonly with?: Readonly<Record<string, unknown>>
  readonly tell?: string
  readonly value?: unknown
  readonly keep?: Readonly<Record<string, unknown>>
  readonly toggle?: string
}

export interface Views {
  readonly start?: string
  readonly views: Readonly<Record<string, ViewSettings>>
}

export type CompileResult =
  | { readonly ok: true; readonly project: CompiledProject }
  | { readonly ok: false; readonly diagnostics: readonly ProjectDiagnostic[] }

/** Prints a path as JavaScript, with `?.` after each step that may be missing. */
export function printAccess({ path, optional }: ResolvedPath): string {
  return path.map((name, index) => (index === 0 ? name : `${optional[index - 1] ? '?.' : '.'}${name}`)).join('')
}

/** `user-list` → `UserList`. */
export function pascalCase(name: string): string {
  return name.split('-').map((part) => part[0]!.toUpperCase() + part.slice(1)).join('')
}

/** Value of the scope attribute: the kind of rich text that an element shows, because the CSS needs to know. */
export function scopeValue({ children }: ModelElement): '' | RichKind {
  const type = children[0]?.kind === 'rich' ? children[0].path.type : undefined
  return type?.kind === 'rich' ? type.holds : ''
}

/** Every node, at any depth. */
export function* walkModel(nodes: readonly ModelNode[]): Generator<ModelNode> {
  for (const node of nodes) {
    yield node
    if (node.kind === 'instance') for (const fill of node.fills) yield* walkModel(fill.children)
    else if ('children' in node) yield* walkModel(node.children)
  }
}
