import type { ElementNode, Node } from './ast.js'

/**
 * Position of a node: the index at each level, starting from the children of
 * `<template component>`. Text that is only whitespace has no index. `[]` is the
 * `<template component>` itself.
 */
export type NodePath = readonly number[]

export class TreeError extends Error {}

const isSpace = (node: Node): boolean => node.type === 'text' && /^[ \t\r\n\f]*$/.test(node.raw ?? node.value)

/** The children that have an index. */
export function indexedChildren(element: ElementNode): Node[] {
  return element.children.filter((node) => !isSpace(node))
}

export function nodeAt(root: ElementNode, path: NodePath): Node {
  let node: Node = root
  for (const index of path) {
    const next: Node | undefined = node.type === 'element' ? indexedChildren(node)[index] : undefined
    if (!next) throw new TreeError(`There is no node ${path.join('.')}.`)
    node = next
  }
  return node
}
