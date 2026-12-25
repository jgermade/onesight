import { isSafeAddress } from '@onesight/core'

export type Mark = 'em' | 'strong' | 'a'

const NAMES: Readonly<Record<string, Mark | undefined>> = { EM: 'em', I: 'em', STRONG: 'strong', B: 'strong', A: 'a' }
const BLOCKS = new Set(['DIV', 'P', 'LI'])
/** What a page that is pasted has, and is not text of it. */
const UNSEEN = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TITLE', 'svg'])

/** The nodes that the user edited, as a `RichText`. What is not allowed there leaves only its text. */
export function richTextFrom(root: Node): string {
  return lineFrom([...root.childNodes], false)
}

/** What nodes have, as markup inside a line. `<code>` is only for texts with blocks. */
export function lineFrom(nodes: readonly Node[], hasCode: boolean): string {
  return print(nodes, new Set(), hasCode).replace(/[ \t\r\n]+/g, ' ').trim().replace(/(?: ?<br>)+$/, '').trim()
}

function print(nodes: readonly Node[], open: ReadonlySet<Mark>, hasCode: boolean): string {
  return nodes.map((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      return (child as Text).data.replace(/\u00a0/g, ' ').replace(/&(?=#|[a-z])/gi, '&amp;').replace(/</g, '&lt;')
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return ''
    const element = child as Element
    if (UNSEEN.has(element.tagName)) return ''
    if (element.tagName === 'BR') return '<br>'
    const inside = (marks: ReadonlySet<Mark>): string => print([...element.childNodes], marks, hasCode)
    if (hasCode && element.tagName === 'CODE' && !element.parentElement?.closest('code')) {
      const content = inside(open)
      return content === '' ? '' : `<code>${content}</code>`
    }
    const mark = NAMES[element.tagName]
    const address = element.getAttribute('href') ?? ''
    if (!mark || open.has(mark) || (mark === 'a' && !isSafeAddress(address))) {
      const content = inside(open)
      return BLOCKS.has(element.tagName) ? ` ${content}` : content
    }
    const content = inside(new Set(open).add(mark))
    if (content === '') return ''
    if (mark !== 'a') return `<${mark}>${content}</${mark}>`
    const others = ['target', 'rel'].flatMap((name) => {
      const value = element.getAttribute(name)
      return value === null ? [] : [` ${name}="${value.replace(/["<>]/g, '')}"`]
    })
    return `<a href="${address.replace(/&/g, '&amp;')}"${others.join('')}>${content}</a>`
  }).join('')
}

/** The mark around the selection, if it is all inside one. */
export function markAround(range: Range, mark: Mark, root: Node): Element | undefined {
  for (let node: Node | null = range.commonAncestorContainer; node && node !== root; node = node.parentNode) {
    if (NAMES[(node as Element).tagName] === mark) return node as Element
  }
  return undefined
}

function unwrap(element: Element): void {
  element.replaceWith(...element.childNodes)
}

/** Puts a mark on the selection, or takes away the one that it is in. */
export function toggleMark(selection: Selection, mark: Mark, root: Node, address?: string): void {
  if (selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  const lines = linesIn(range, root)
  if (lines.length > 1) return toggleInLines(selection, lines, mark, root, address)
  const around = markAround(range, mark, root)
  if (around && address) {
    around.setAttribute('href', address)
  } else if (around) {
    const [first, last] = [around.firstChild, around.lastChild]
    unwrap(around)
    if (first && last) selection.setBaseAndExtent(first, 0, last, last.nodeType === Node.TEXT_NODE ? (last as Text).length : last.childNodes.length)
  } else if (!range.collapsed) {
    const element = root.ownerDocument!.createElement(mark)
    if (address) element.setAttribute('href', address)
    element.append(range.extractContents())
    for (const inner of element.querySelectorAll('*')) if (NAMES[inner.tagName] === mark) unwrap(inner)
    range.insertNode(element)
    selection.selectAllChildren(element)
  }
}

/** The part of a range that is in each paragraph, heading or item. */
function linesIn(range: Range, root: Node): Range[] {
  const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const lines: { block: Element | null; range: Range }[] = []
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    if (text.data.trim() === '' || !range.intersectsNode(text)) continue
    const start = text === range.startContainer ? range.startOffset : 0
    const end = text === range.endContainer ? range.endOffset : text.length
    if (start === end) continue
    const block = text.parentElement!.closest(LINES)
    let line = lines.at(-1)
    if (line?.block !== block) {
      line = { block, range: root.ownerDocument!.createRange() }
      line.range.setStart(text, start)
      lines.push(line)
    }
    line!.range.setEnd(text, end)
  }
  return lines.map((line) => line.range)
}
const LINES = 'p, h1, h2, h3, h4, h5, h6, li, dt, dd, div'

/** A mark cannot go around several blocks: each one gets its own. */
function toggleInLines(selection: Selection, lines: readonly Range[], mark: Mark, root: Node, address?: string): void {
  const isMarked = lines.every((line) => markAround(line, mark, root))
  const done = lines.flatMap((line) => {
    if (!isMarked && !address && markAround(line, mark, root)) return [line]
    selection.removeAllRanges()
    selection.addRange(line)
    toggleMark(selection, mark, root, address)
    return selection.rangeCount > 0 ? [selection.getRangeAt(0).cloneRange()] : []
  })
  const [first, last] = [done[0], done.at(-1)]
  if (first && last) selection.setBaseAndExtent(first.startContainer, first.startOffset, last.endContainer, last.endOffset)
}
