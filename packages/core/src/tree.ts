import type { ElementNode, Node, TextNode } from './ast.js'
import { VOID_ELEMENTS } from './ast.js'

/**
 * Position of a node: the index at each level, starting from the children of
 * `<template component>`. Text that is only whitespace has no index. `[]` is the
 * `<template component>` itself.
 */
export type NodePath = readonly number[]

export class TreeError extends Error {}

const isSpace = (node: Node | undefined): node is TextNode =>
  node?.type === 'text' && /^[ \t\r\n\f]*$/.test(node.raw ?? node.value)

/** The children that have an index. */
export function indexedChildren(element: ElementNode): Node[] {
  return element.children.filter((node) => !isSpace(node))
}

/** The path of every node below an element. */
export function pathsBelow(root: ElementNode): Map<Node, NodePath> {
  const paths = new Map<Node, NodePath>()
  const visit = (element: ElementNode, path: NodePath): void => {
    indexedChildren(element).forEach((child, index) => {
      paths.set(child, [...path, index])
      if (child.type === 'element') visit(child, [...path, index])
    })
  }
  visit(root, [])
  return paths
}

export function nodeAt(root: ElementNode, path: NodePath): Node {
  let node: Node = root
  for (const index of path) {
    const next: Node | undefined = node.type === 'element' ? indexedChildren(node)[index] : undefined
    if (!next) throw new TreeError(`There is no node ${printNodePath(path)}.`)
    node = next
  }
  return node
}

export function elementAt(root: ElementNode, path: NodePath): ElementNode {
  const node = nodeAt(root, path)
  if (node.type !== 'element') throw new TreeError(`Node ${printNodePath(path)} is not an element.`)
  return node
}

export function printNodePath(path: NodePath): string {
  return path.length === 0 ? '[]' : path.join('.')
}

/** Replaces the node at a path, rebuilding its ancestors and nothing else. */
export function replaceAt(root: ElementNode, path: NodePath, replacement: Node): ElementNode {
  const [index, ...rest] = path
  if (index === undefined) return replacement as ElementNode
  const child = nodeAt(root, [index])
  const next = rest.length === 0 ? replacement : replaceAt(child as ElementNode, rest, replacement)
  return { ...root, children: root.children.map((node) => (node === child ? next : node)) }
}

/** Indentation of the line where a node starts, or `undefined` if it does not start one. */
function indentOf(root: ElementNode, path: NodePath): string | undefined {
  if (path.length === 0) return ''
  const parent = elementAt(root, path.slice(0, -1))
  const node = nodeAt(root, path)
  const before = parent.children[parent.children.indexOf(node) - 1]
  return before?.type === 'text' ? /\n([ \t]*)$/.exec(before.raw ?? before.value)?.[1] : undefined
}

function isPreformatted(root: ElementNode, path: NodePath): boolean {
  return path.some((_, depth) => elementAt(root, path.slice(0, depth + 1)).name === 'pre')
}

/** Moves the line breaks inside nodes from one indentation to another. */
function reindent(nodes: readonly Node[], from: string, to: string): Node[] {
  if (from === to) return [...nodes]
  const shift = (raw: string): string =>
    raw.replace(/\n([ \t]*)/g, (_, indent: string) => `\n${indent.startsWith(from) ? to + indent.slice(from.length) : indent}`)
  return nodes.map((node) => {
    if (node.type === 'text') return node.raw === undefined ? node : { ...node, raw: shift(node.raw), value: shift(node.value) }
    if (node.type !== 'element') return node
    return {
      ...node,
      attributes: node.attributes.map((attribute) =>
        // Only the space before the name: a line break inside a value is content.
        attribute.raw === undefined ? attribute : { ...attribute, raw: attribute.raw.replace(/^\s+/, shift) },
      ),
      ...(node.rawOpenEnd !== undefined && { rawOpenEnd: shift(node.rawOpenEnd) }),
      children: node.name === 'pre' ? node.children : reindent(node.children, from, to),
    }
  })
}

const space = (raw: string): TextNode => ({ type: 'text', value: raw, raw })

/** Inserts nodes before the child at `index`, following the layout of the siblings. */
export function insertAt(root: ElementNode, parentPath: NodePath, index: number, nodes: readonly Node[], from = ''): ElementNode {
  const parent = elementAt(root, parentPath)
  requireContent(parent)
  const siblings = indexedChildren(parent)
  if (index < 0 || index > siblings.length) {
    throw new TreeError(`Index ${index} is out of range: ${printNodePath(parentPath)} has ${siblings.length} children.`)
  }
  const trimmed = trim(nodes)
  const children = [...parent.children]

  if (isPreformatted(root, parentPath)) {
    const at = index === siblings.length ? children.length : children.indexOf(siblings[index]!)
    children.splice(at, 0, ...trimmed)
  } else if (siblings.length === 0) {
    const indent = indentOf(root, parentPath)
    const isBlock = trimmed.some((node) => node.type === 'element') && trimmed.every((node) => node.type === 'element' || node.type === 'comment' || isSpace(node))
    children.length = 0
    if (indent !== undefined && isBlock) {
      const inner = `${indent}  `
      children.push(space(`\n${inner}`), ...reindent(trimmed, from, inner), space(`\n${indent}`))
    } else {
      children.push(...reindent(trimmed, from, indent ?? from))
    }
  } else {
    const isLast = index === siblings.length
    const reference = siblings[isLast ? index - 1 : index]!
    const at = children.indexOf(reference)
    const before = children[at - 1]
    const separator = isSpace(before) ? [space(before.raw ?? before.value)] : []
    const indent = /\n([ \t]*)$/.exec(separator[0]?.raw ?? '')?.[1] ?? from
    const added = reindent(trimmed, from, indent)
    if (isLast) children.splice(at + 1, 0, ...separator, ...added)
    else children.splice(at, 0, ...added, ...separator)
  }
  return replaceAt(root, parentPath, { ...parent, children })
}

export function requireContent(element: ElementNode): void {
  if (VOID_ELEMENTS.has(element.name)) throw new TreeError(`<${element.name}> cannot have content.`)
}

export function removeAt(root: ElementNode, path: NodePath): ElementNode {
  if (path.length === 0) throw new TreeError('The component itself cannot be removed.')
  const parentPath = path.slice(0, -1)
  const parent = elementAt(root, parentPath)
  const children = [...parent.children]
  const at = children.indexOf(nodeAt(root, path))
  const keepsSpace = isPreformatted(root, parentPath)
  if (!keepsSpace && isSpace(children[at - 1])) children.splice(at - 1, 2)
  else children.splice(at, 1)
  return replaceAt(root, parentPath, { ...parent, children: !keepsSpace && children.every(isSpace) ? [] : children })
}

/** Moves a node. `parentPath` and `index` refer to the tree before the move. */
export function moveNode(root: ElementNode, path: NodePath, parentPath: NodePath, index: number): ElementNode {
  if (path.length === 0) throw new TreeError('The component itself cannot be moved.')
  if (path.every((step, depth) => parentPath[depth] === step)) throw new TreeError('A node cannot be moved into itself.')
  // A copy: nodes are found by identity, and for a moment both are in the tree.
  const copy = { ...nodeAt(root, path) }
  const inserted = insertAt(root, parentPath, index, [copy], indentOf(root, path) ?? '')
  const level = parentPath.length
  const shifts = path.length > level && parentPath.every((step, depth) => path[depth] === step) && path[level]! >= index
  return removeAt(inserted, shifts ? path.map((step, depth) => (depth === level ? step + 1 : step)) : path)
}

function trim(nodes: readonly Node[]): Node[] {
  const start = nodes.findIndex((node) => !isSpace(node))
  return start === -1 ? [] : nodes.slice(start, nodes.findLastIndex((node) => !isSpace(node)) + 1)
}
