import type { App, AppState, ViewSettings } from './model.js'
import type { NodePath } from './tree.js'
import type { Literal } from './types.js'

/**
 * Changes to a component. In a list, every path refers to the document as the
 * previous operations left it.
 */
export type Operation =
  /** Creates the component, or the view. `html` is its root element. */
  | { readonly op: 'create'; readonly html: string; readonly view?: boolean | undefined }
  /** Inserts markup before the child at `index`; at the end when it is omitted. */
  | { readonly op: 'insert'; readonly parent: NodePath; readonly index?: number | undefined; readonly html: string }
  /** `parent` and `index` refer to the document before the move. */
  | { readonly op: 'move'; readonly node: NodePath; readonly parent: NodePath; readonly index?: number | undefined }
  | { readonly op: 'remove'; readonly node: NodePath }
  /** `"{path}"` binds an expression, `true` writes the bare name and `null` removes it. */
  | { readonly op: 'setAttr'; readonly node: NodePath; readonly name: string; readonly value: string | true | null }
  /** Replaces a text or expression node, or the whole text of an element. */
  | { readonly op: 'setText'; readonly node: NodePath; readonly text: string }
  /** Makes an element be of another kind, such as an `h1`, with all that it has. */
  | { readonly op: 'setTag'; readonly node: NodePath; readonly tag: string }
  /** `null` removes the declaration. `media` is the query of an `@media` rule. */
  | {
      readonly op: 'setStyle'
      readonly selector: string
      readonly media?: string | undefined
      readonly declarations: Readonly<Record<string, string | null>>
    }
  /** Creates or replaces a `@keyframes` rule, with the declarations of each step. `null` removes it. */
  | { readonly op: 'setKeyframes'; readonly name: string; readonly frames: Readonly<Record<string, Readonly<Record<string, string>>>> | null }
  /** `fixture` is the value given to the cases that lack a required prop. */
  | {
      readonly op: 'addProp'
      readonly name: string
      readonly type: string
      readonly optional?: boolean | undefined
      readonly default?: Literal | undefined
      readonly fixture?: unknown
    }
  /**
   * Takes from another component or view the props that the markup uses and are not there yet, such as the ones of a
   * layout, with their types and their example. `names` takes only those.
   */
  | { readonly op: 'copyProps'; readonly from: string; readonly names?: readonly string[] | undefined }
  /** Whether who uses the component can leave a prop out. */
  | { readonly op: 'setProp'; readonly name: string; readonly optional: boolean }
  /** Takes away a prop that the markup does not use, with its values here and where the component is used. */
  | { readonly op: 'removeProp'; readonly name: string }
  /** Declares something that the component remembers by itself, or changes it. Without `type`, it forgets it. */
  | { readonly op: 'setMemory'; readonly name: string; readonly type: string | null; readonly default?: Literal | undefined }
  /**
   * Adds a value to a string union prop, creating the prop (which then needs
   * `default`) and its `data-*` attribute on `node`, the root by default.
   */
  | {
      readonly op: 'addVariant'
      readonly prop: string
      readonly value: string
      readonly default?: string | undefined
      readonly node?: NodePath | undefined
      readonly declarations?: Readonly<Record<string, string | null>> | undefined
    }
  /** Creates or replaces a fixture case; `null` removes it. */
  | {
      readonly op: 'setFixture'
      readonly name: string
      readonly fixture: {
        readonly props: Readonly<Record<string, unknown>>
        readonly slots?: Readonly<Record<string, string>> | undefined
        readonly remembers?: Readonly<Record<string, Literal>> | undefined
      } | null
    }
  | { readonly op: 'setCode'; readonly code: string | null }
  /** Changes what the view has in `views.json`. `null` takes one away. */
  | { readonly op: 'setView'; readonly settings: { readonly [Key in keyof ViewSettings]?: ViewSettings[Key] | null } }
  | { readonly op: 'setStart' }
  /** Creates an app, without any state yet. Its states are created with `create`, on `<app>/<state>`. */
  | { readonly op: 'createApp' }
  /**
   * Makes an app of a component, with its name, and a first state with what it had, `main` if nothing else is said.
   * Its props are what the app needs, and its events what it tells.
   */
  | { readonly op: 'turnIntoApp'; readonly state?: string | undefined }
  /** Changes what an app has. `null` takes one away. */
  | { readonly op: 'setApp'; readonly settings: { readonly [Key in Exclude<keyof App, 'states'>]?: App[Key] | null } }
  /** Changes what a state of an app does. `null` takes one away. */
  | { readonly op: 'setState'; readonly settings: { readonly [Key in keyof AppState]?: AppState[Key] | null } }
  /** Creates or replaces a shared type. A member name ending in `?` is optional. */
  | { readonly op: 'setType'; readonly name: string; readonly members: Readonly<Record<string, string>> }

export class OperationError extends Error {
  constructor(readonly index: number, message: string) {
    super(message)
    this.name = 'OperationError'
  }
}
