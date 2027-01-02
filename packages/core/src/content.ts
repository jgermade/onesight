import type { Literal } from './types.js'

/** Texts that live outside the components, as data: this package cannot read their files. */
export interface ProjectContent {
  /** The first one is shown when none is asked for. */
  readonly languages: readonly string[]
  /** By language and by path of the file, which is the same in every language. */
  readonly files: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  /** The words that each language takes from the first one, because it lacks them. */
  readonly pending?: Readonly<Record<string, readonly ContentReference[]>>
}

/** A value in a content file: `{ "$content": "components/Hero.yml#buttons.contact" }`. */
export interface ContentReference {
  readonly file: string
  readonly key: readonly string[]
}

/** Where a value inside the props of a fixture comes from. */
export type ValueSource =
  | ({ readonly kind: 'content' } & ContentReference)
  | { readonly kind: 'fixture'; readonly path: DataPath }

/** Names of members and indexes of lists, from the outside in. */
export type DataPath = readonly string[]

export class ContentError extends Error {
  override readonly name = 'ContentError'
}

/** A change of one item of a list. */
export type ListChange =
  | { readonly kind: 'duplicate' | 'remove'; readonly index: number }
  | { readonly kind: 'move'; readonly index: number; readonly to: number }

export interface Fixture {
  readonly props: Readonly<Record<string, unknown>>
  readonly slots?: Readonly<Record<string, string>>
  /** What the component remembers in this case, if it is not what it starts with. */
  readonly remembers?: Readonly<Record<string, Literal>>
}
