import type { ElementNode, Node, NodePath } from '@onesight/core'
import { VOID_ELEMENTS, getAttribute, indexedChildren, nodeAt, parse, serialize } from '@onesight/core'

export type RowKind = 'element' | 'instance' | 'control' | 'slot' | 'text' | 'comment'

export interface Row {
  /** Path as text, which identifies the row. */
  readonly id: string
  readonly path: NodePath
  readonly kind: RowKind
  readonly name: string
  readonly detail: string
}

export function idOf(path: NodePath): string {
  return path.join('.')
}

/** Whether `inner` is `outer` or is inside it. */
export function contains(outer: NodePath, inner: NodePath): boolean {
  return outer.every((step, depth) => inner[depth] === step)
}

/** The `<template component>`, or `<template state>`, of a document, unless it cannot be parsed. */
export function rootOf(html: string): ElementNode | undefined {
  try {
    return parse(html).find((node): node is ElementNode => node.type === 'element')
  } catch {
    return undefined
  }
}

/** One row per node of a component, in document order. Empty if it cannot be parsed. */
export function rowsOf(html: string): Row[] {
  const root = rootOf(html)
  const rows: Row[] = []
  const visit = (element: ElementNode, path: NodePath): void => {
    indexedChildren(element).forEach((node, index) => {
      const at = [...path, index]
      rows.push({ id: idOf(at), path: at, ...describe(node) })
      if (node.type === 'element') visit(node, at)
    })
  }
  if (root) visit(root, [])
  return rows
}

/** Where a node is after its document changed, or `undefined` if it is gone. */
export function follow(before: string, after: string, path: NodePath): NodePath | undefined {
  let from: Node | undefined = rootOf(before)
  let to: Node | undefined = rootOf(after)
  const result: number[] = []
  for (const step of path) {
    if (from?.type !== 'element' || to?.type !== 'element') return undefined
    const old = indexedChildren(from)
    const current = indexedChildren(to)
    const index = align(old, current).get(step)
    if (index === undefined) return undefined
    result.push(index)
    from = old[step]
    to = current[index]
  }
  return result
}

/** Pairs the nodes that did not change and, between those, the ones of the same kind. */
function align(old: readonly Node[], current: readonly Node[]): Map<number, number> {
  const pairs = new Map<number, number>()
  const looks: ((node: Node) => string)[] = [
    (node) => serialize([node]),
    (node) => JSON.stringify(describe(node)),
    (node) => { const { kind, name } = describe(node); return kind === 'text' ? kind : `${kind} ${name}` },
    // It is another element, as a heading of another level, with all that it had.
    (node) => (node.type === 'element' ? serialize([node]).replace(/^<[\w-]+|<\/[\w-]+>\s*$/g, '') : JSON.stringify(node)),
  ]
  const pair = (level: number, a: number, aEnd: number, b: number, bEnd: number): void => {
    const look = looks[level]
    if (!look || a >= aEnd || b >= bEnd) return
    const left = old.slice(a, aEnd).map(look)
    const right = current.slice(b, bEnd).map(look)
    let [lastA, lastB] = [a, b]
    for (const [x, y] of commonSubsequence(left, right)) {
      pair(level + 1, lastA, a + x, lastB, b + y)
      pairs.set(a + x, b + y)
      ;[lastA, lastB] = [a + x + 1, b + y + 1]
    }
    pair(level + 1, lastA, aEnd, lastB, bEnd)
  }
  pair(0, 0, old.length, 0, current.length)
  return pairs
}

function commonSubsequence(a: readonly string[], b: readonly string[]): [number, number][] {
  const lengths = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i]![j] = a[i] === b[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!)
    }
  }
  const result: [number, number][] = []
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) result.push([i++, j++])
    else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i++
    else j++
  }
  return result
}

export function nodeOf(html: string, path: NodePath): Node | undefined {
  const root = rootOf(html)
  return root && nodeAt(root, path)
}

export function classesOf(node: Node | undefined): string[] {
  if (node?.type !== 'element') return []
  const value = getAttribute(node, 'class')?.value
  return value?.kind === 'static' ? value.value.trim().split(/\s+/).filter(Boolean) : []
}

/** The source of the text that `setText` would replace, or `undefined` if the node has none. */
export function textOf(node: Node): string | undefined {
  if (node.type === 'comment') return undefined
  if (node.type !== 'element') return serialize([node]).trim()
  const isText = node.children.every(({ type }) => type === 'text' || type === 'expression')
  if (!isText || VOID_ELEMENTS.has(node.name) || node.name === 'template') return undefined
  return serialize(node.children).trim()
}

/** What someone typed, as source: braces are bindings, and the rest is text. */
export function textSource(typed: string): string {
  return typed.replace(/&(?!(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);)/gi, '&amp;').replaceAll('<', '&lt;')
}

function describe(node: Node): Pick<Row, 'kind' | 'name' | 'detail'> {
  if (node.type === 'text') return { kind: 'text', name: shorten(node.value), detail: '' }
  if (node.type === 'expression') return { kind: 'text', name: serialize([node]), detail: '' }
  if (node.type === 'comment') return { kind: 'comment', name: shorten(node.value), detail: '' }

  const valueOf = (name: string): string | undefined => {
    const value = getAttribute(node, name)?.value
    return value?.kind === 'static' ? value.value : undefined
  }
  if (node.name === 'template') {
    const condition = valueOf('if')
    if (condition !== undefined) return { kind: 'control', name: 'if', detail: condition }
    const loop = valueOf('each')
    if (loop !== undefined) return { kind: 'control', name: 'each', detail: loop }
    return { kind: 'slot', name: 'fill', detail: valueOf('slot') ?? '' }
  }
  if (node.name === 'slot') return { kind: 'slot', name: 'slot', detail: valueOf('name') ?? 'default' }
  if (node.name.includes('-')) return { kind: 'instance', name: node.name, detail: '' }
  const state = node.name === 'a' ? valueOf('state') : undefined
  if (state !== undefined) return { kind: 'element', name: 'a', detail: `→ ${state}` }
  return { kind: 'element', name: node.name, detail: classesOf(node).map((name) => `.${name}`).join('') }
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 40 ? `${line.slice(0, 39)}…` : line
}
