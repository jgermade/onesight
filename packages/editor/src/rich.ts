import { isSafeAddress } from '@onesight/core'

export type Mark = 'em' | 'strong' | 'a'

const NAMES: Readonly<Record<string, Mark | undefined>> = { EM: 'em', I: 'em', STRONG: 'strong', B: 'strong', A: 'a' }
const BLOCKS = new Set(['DIV', 'P', 'LI'])

/** The nodes that the user edited, as a `RichText`. What is not allowed there leaves only its text. */
export function richTextFrom(root: Node): string {
  return print(root, new Set()).replace(/[ \t\r\n]+/g, ' ').replace(/(?:<br>)+$/, '').trim()
}

function print(node: Node, open: ReadonlySet<Mark>): string {
  return [...node.childNodes].map((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      return (child as Text).data.replace(/\u00a0/g, ' ').replace(/&(?=#|[a-z])/gi, '&amp;').replace(/</g, '&lt;')
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return ''
    const element = child as Element
    if (element.tagName === 'BR') return '<br>'
    const mark = NAMES[element.tagName]
    const address = element.getAttribute('href') ?? ''
    if (!mark || open.has(mark) || (mark === 'a' && !isSafeAddress(address))) {
      const content = print(element, open)
      return BLOCKS.has(element.tagName) ? ` ${content}` : content
    }
    const content = print(element, new Set(open).add(mark))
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
