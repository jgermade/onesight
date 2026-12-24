import type { ElementNode, Node, NodePath } from '@onesight/core'
import { getAttribute, indexedChildren, parse, serialize } from '@onesight/core'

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

/** One row per node of a component, in document order. Empty if it cannot be parsed. */
export function rowsOf(html: string): Row[] {
  let nodes: readonly Node[]
  try {
    nodes = parse(html)
  } catch {
    return []
  }
  const root = nodes.find((node): node is ElementNode => node.type === 'element')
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
  const classes = valueOf('class')?.trim().split(/\s+/).filter(Boolean) ?? []
  return { kind: 'element', name: node.name, detail: classes.map((name) => `.${name}`).join('') }
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 40 ? `${line.slice(0, 39)}…` : line
}
