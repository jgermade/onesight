/** `rich` is markup inside a line, a `RichText`; `blocks` also has paragraphs and lists, a `RichBlocks`. */
export type RichKind = 'rich' | 'blocks'

export type Type =
  | { readonly kind: 'string' }
  | { readonly kind: 'number' }
  | { readonly kind: 'boolean' }
  /** A string with limited markup: inside a line, or with blocks. */
  | { readonly kind: 'rich'; readonly holds: RichKind }
  | { readonly kind: 'union'; readonly values: readonly string[] }
  | { readonly kind: 'named'; readonly name: string }
  | { readonly kind: 'array'; readonly of: Type }

export type Literal = string | number | boolean

export interface Member {
  readonly type: Type
  readonly optional: boolean
}

export interface Prop extends Member {
  readonly name: string
  readonly default?: Literal
}
