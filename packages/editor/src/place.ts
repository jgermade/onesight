import type { CompiledProject, ElementNode, NodePath, Operation } from '@onesight/core'
import { DEFAULT_SLOT, VOID_ELEMENTS, indexedChildren } from '@onesight/core'
import { cell } from './derive.js'
import { contains, nodeOf } from './tree.js'

/** What is being dragged: a node of the document, or new markup. */
export interface Dragged {
  readonly label: string
  /** Name of the element. */
  readonly tag: string
  readonly path?: NodePath
  readonly html?: string
  /** A component of the project, which takes its texts when it goes in. */
  readonly isComponent?: boolean
  /** What changes before it goes in. */
  readonly before?: readonly Operation[]
  /** The node stays where it is, and a copy goes to the new place. */
  readonly isCopy?: boolean
}

export interface Place {
  readonly kind: 'before' | 'after' | 'inside'
  readonly path: NodePath
}

/** Where an operation puts a node. */
export interface Target {
  readonly parent: NodePath
  readonly index: number
}

/** The browser hides the data of a drag until the drop, so it is kept here. */
export const dragged = cell<Dragged>()
export const place = cell<Place>()

export function endDrag(): void {
  dragged.value = undefined
  place.value = undefined
}

export function startDrag(event: DragEvent, item: Dragged): void {
  dragged.value = item
  const { dataTransfer } = event
  if (!dataTransfer) return
  dataTransfer.effectAllowed = item.path ? 'copyMove' : 'copy'
  dataTransfer.setData('text/plain', item.label)
  const chip = document.createElement('div')
  chip.className = 'chip'
  chip.textContent = item.label
  document.body.append(chip)
  dataTransfer.setDragImage(chip, -8, -8)
  // The browser takes its picture after this event.
  setTimeout(() => chip.remove())
}

const isMac = /Mac|iP(?:hone|ad)/.test(navigator.platform)

/** Ctrl makes a copy of what is being moved. On a Mac it is Alt, as in its other programs. */
export function chooseEffect(event: DragEvent): void {
  const item = dragged.value
  if (!item?.path) return
  const isCopy = isMac ? event.altKey : event.ctrlKey
  if (isCopy !== (item.isCopy ?? false)) dragged.value = { ...item, isCopy }
  if (event.dataTransfer) event.dataTransfer.dropEffect = isCopy ? 'copy' : 'move'
}

const CLOSED = new Set(['textarea', 'select', 'iframe'])
/** Elements that hold text and not blocks, as HTML defines them. */
const PHRASING = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'button', 'a', 'label', 'span', 'small', 'strong', 'em'])
const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'section', 'article', 'header', 'footer', 'main', 'nav', 'ul', 'ol', 'table', 'form'])

/** Whether something can be put inside a node. */
export function canHold(html: string, path: NodePath, project: CompiledProject | undefined): boolean {
  const node = nodeOf(html, path)
  if (node?.type !== 'element' || VOID_ELEMENTS.has(node.name) || CLOSED.has(node.name)) return false
  return !node.name.includes('-') || project?.components.get(node.name)?.slots.includes(DEFAULT_SLOT) === true
}

export function isTextElement(html: string, path: NodePath): boolean {
  const node = nodeOf(html, path)
  if (node?.type !== 'element' || !PHRASING.has(node.name)) return false
  // A link can be a whole card, unless it is in a text.
  const isCard = node.name === 'a' && !node.children.some(({ type }) => type === 'expression') && (node.children.length === 0 || node.children.some((child) => child.type === 'element' && !PHRASING.has(child.name)))
  return !isCard || path.slice(0, -1).some((_, depth) => isTextElement(html, path.slice(0, depth + 1)))
}

/** Where a click in the palette puts an item, from the selected node: inside it if it makes sense. */
export function insertedIn(html: string, path: NodePath, holds: boolean, { tag }: Dragged): 'inside' | 'after' {
  if (path.length < 2) return 'inside'
  if (!holds) return 'after'
  if (!isTextElement(html, path)) return 'inside'
  const node = nodeOf(html, path) as ElementNode
  // An icon goes in its button, and a text after a text. A box or a text will be a `<span>`.
  if (BLOCKS.has(tag) && tag !== 'div' && tag !== 'p') return 'after'
  const isControl = ['a', 'button', 'label', 'summary'].includes(node.name) && !['a', 'button', 'label'].includes(tag)
  const isBox = node.children.every((child) => child.type === 'element' || child.type === 'comment' || (child.type === 'text' && child.value.trim() === ''))
  return isControl || isBox ? 'inside' : 'after'
}
/** A box or a text in a line of text is a `<span>`. */
export function inText<T extends Dragged & { readonly html: string }>(html: string, parent: NodePath, item: T): T {
  if (!isTextElement(html, parent) || (item.tag !== 'div' && item.tag !== 'p')) return item
  return { ...item, tag: 'span', html: item.html.replace(new RegExp(`^<${item.tag}`), '<span').replace(new RegExp(`${item.tag}>$`), 'span>') }
}

export function countChildren(html: string, path: NodePath): number {
  const node = nodeOf(html, path)
  return node?.type === 'element' ? indexedChildren(node).length : 0
}

/** `undefined` if the item cannot go there, or is there already. */
export function targetOf(html: string, { kind, path }: Place, item: Dragged): Target | undefined {
  // A component has one root element.
  if (kind !== 'inside' && path.length < 2) return undefined
  const target = kind === 'inside'
    ? { parent: path, index: countChildren(html, path) }
    : { parent: path.slice(0, -1), index: path.at(-1)! + (kind === 'after' ? 1 : 0) }
  if (isTextElement(html, target.parent) && BLOCKS.has(item.tag)) return undefined
  return item.path && !item.isCopy && !movedPath(item.path, target) ? undefined : target
}

/** Where a node is after moving it. `undefined` if it would not move, or is moved into itself. */
export function movedPath(from: NodePath, { parent, index }: Target): NodePath | undefined {
  if (contains(from, parent)) return undefined
  const level = from.length - 1
  const last = from[level]!
  const isSibling = parent.length === level && contains(parent, from)
  if (isSibling && (index === last || index === last + 1)) return undefined
  const path = [...parent, index]
  // Taking the node out moves back the ones after it.
  if (contains(from.slice(0, -1), path) && path[level]! > last) path[level]!--
  return path
}
