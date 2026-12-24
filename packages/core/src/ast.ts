import type { Condition } from './expression.js'

/** Offsets into the source the node was parsed from. */
export interface Span {
  readonly start: number
  readonly end: number
}

/**
 * Nodes are immutable. Each one keeps the exact source of its own tokens in `raw`
 * fields; the serializer prints those when present and the canonical form when not.
 * To change a node, build a new one without the `raw` of the part that changed.
 */
export interface TextNode {
  readonly type: 'text'
  /** Decoded text. */
  readonly value: string
  readonly raw?: string
  readonly span?: Span
}

export interface ExpressionNode {
  readonly type: 'expression'
  readonly condition: Condition
  readonly raw?: string
  readonly span?: Span
}

export interface CommentNode {
  readonly type: 'comment'
  readonly value: string
  readonly span?: Span
}

export type AttributeValue =
  | { readonly kind: 'bare' }
  | { readonly kind: 'static'; readonly value: string }
  | { readonly kind: 'expression'; readonly condition: Condition }

export interface Attribute {
  readonly name: string
  readonly value: AttributeValue
  /** Source of the attribute, including the whitespace before it. */
  readonly raw?: string
  readonly span?: Span
}

export interface ElementNode {
  readonly type: 'element'
  readonly name: string
  readonly attributes: readonly Attribute[]
  readonly children: readonly Node[]
  /** Source from the last attribute to the end of the opening tag. */
  readonly rawOpenEnd?: string
  readonly rawClose?: string
  /** Span of the opening tag. */
  readonly span?: Span
}

export type Node = TextNode | ExpressionNode | CommentNode | ElementNode

export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'source', 'track', 'wbr',
])

export function getAttribute(element: ElementNode, name: string): Attribute | undefined {
  return element.attributes.find((attribute) => attribute.name === name)
}

/** Whitespace and comments: nothing that the component renders by itself. */
export function isBlank(node: Node): boolean {
  return node.type === 'comment' || (node.type === 'text' && /^[ \t\r\n\f\uFEFF]*$/.test(node.value))
}
