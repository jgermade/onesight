import { lineFrom } from './rich'

const BLOCKS = new Set([
  'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'BLOCKQUOTE', 'PRE', 'DIV', 'SECTION', 'ARTICLE', 'ASIDE', 'MAIN', 'HEADER',
  'FOOTER', 'NAV', 'FIGURE', 'FIGCAPTION', 'ADDRESS', 'TABLE', 'CAPTION', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'HR',
])
/** The first heading of a page is of the page, and there are no more than four levels. */
const HEADINGS: Readonly<Record<string, string>> = { H1: 'h2', H2: 'h2', H3: 'h3', H4: 'h4', H5: 'h4', H6: 'h4' }

/**
 * What the user edited, as a `RichBlocks`. The browser, or what was pasted, can leave any markup:
 * what is not allowed leaves its text, and all text ends in a paragraph, a heading or an item.
 */
export function richBlocksFrom(root: Node): string {
  return blocksIn(root).join('\n')
}

type Part = { readonly line: string } | { readonly blocks: readonly string[] }

function partsOf(node: Node): Part[] {
  const parts: Part[] = []
  let run: Node[] = []
  const flush = (): void => {
    const line = lineFrom(run, true)
    if (line !== '') parts.push({ line })
    run = []
  }
  for (const child of node.childNodes) {
    const element = child.nodeType === Node.ELEMENT_NODE ? child as Element : undefined
    if (!element || !(BLOCKS.has(element.tagName) || hasBlocks(element))) {
      run.push(child)
      continue
    }
    flush()
    parts.push({ blocks: blocksOf(element) })
  }
  flush()
  return parts
}

const hasBlocks = (element: Element): boolean => [...element.querySelectorAll('*')].some(({ tagName }) => BLOCKS.has(tagName))
const blocksIn = (node: Node): string[] => partsOf(node).flatMap((part) => ('line' in part ? [`<p>${part.line}</p>`] : part.blocks))

function blocksOf(element: Element): string[] {
  const { tagName } = element
  if (tagName === 'UL' || tagName === 'OL') {
    const items = itemsOf(element)
    const name = tagName.toLowerCase()
    return items.length > 0 ? [`<${name}>\n${items.map((item) => `<li>${item}</li>`).join('\n')}\n</${name}>`] : []
  }
  if (tagName === 'DL') {
    const terms = termsOf(element)
    return terms === '' ? [] : [`<dl>${terms}\n</dl>`]
  }
  if (tagName === 'BLOCKQUOTE') {
    const blocks = blocksIn(element)
    return blocks.length > 0 ? [`<blockquote>${blocks.join('\n')}</blockquote>`] : []
  }
  const heading = HEADINGS[tagName]
  if (!heading || hasBlocks(element)) return blocksIn(element)
  const line = lineFrom([...element.childNodes], true)
  return line === '' ? [] : [`<${heading}>${line}</${heading}>`]
}

/** What an item has: its text goes alone, without a paragraph. */
const contentOf = (node: Node): string => partsOf(node).flatMap((part) => ('line' in part ? [part.line] : part.blocks)).join('\n')

function itemsOf(list: Element): string[] {
  const items: string[] = []
  for (const child of list.childNodes) {
    const isList = child.nodeName === 'UL' || child.nodeName === 'OL'
    const content = child.nodeName === 'LI' ? contentOf(child) : isList ? blocksOf(child as Element).join('\n') : lineFrom([child], true)
    if (content === '') continue
    // The browser puts a list right inside another, and not in an item.
    if (isList && items.length > 0) items.push(`${items.pop()}\n${content}`)
    else items.push(content)
  }
  return items
}

/** Each term starts a line, with its description beside it. */
function termsOf(list: Element): string {
  let text = ''
  for (const child of list.children) {
    if (child.tagName !== 'DT' && child.tagName !== 'DD') {
      text += termsOf(child)
      continue
    }
    const name = child.tagName.toLowerCase()
    const content = name === 'dt' ? lineFrom([...child.childNodes], true) : contentOf(child)
    if (content !== '') text += `${name === 'dd' && text.endsWith('</dt>') ? '' : '\n'}<${name}>${content}</${name}>`
  }
  return text
}

/** What a line of the text can be. */
export const BLOCK_TOOLS = [
  { name: 'p', label: 'Paragraph', sign: '¶' }, { name: 'h2', label: 'Heading 2', sign: 'H2' }, { name: 'h3', label: 'Heading 3', sign: 'H3' },
  { name: 'h4', label: 'Heading 4', sign: 'H4' }, { name: 'ul', label: 'List', sign: '•' }, { name: 'ol', label: 'Numbered list', sign: '1.' },
  { name: 'blockquote', label: 'Quote', sign: '❝' },
] as const
export type BlockName = typeof BLOCK_TOOLS[number]['name']

/** The element of the line where the selection starts. */
export function lineAt(range: Range, root: Element): Element | undefined {
  const { startContainer: node } = range
  const line = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest('p, h2, h3, h4, li, dt, dd, blockquote')
  return line && line !== root && root.contains(line) ? line : undefined
}

export function blockAt(range: Range, root: Element): BlockName | undefined {
  const line = lineAt(range, root)
  const holder = line?.closest('li, blockquote')
  if (holder && holder !== root && root.contains(holder)) return holder.tagName === 'LI' ? holder.parentElement!.tagName.toLowerCase() as BlockName : 'blockquote'
  const name = line?.tagName.toLowerCase()
  return BLOCK_TOOLS.find((tool) => tool.name === name)?.name
}

/** Changes what the selected lines are. The browser does it, so that its own undo works. */
export function setBlock(page: Document, range: Range, root: Element, name: BlockName): void {
  const run = (command: string, value?: string): boolean => page.execCommand(command, false, value)
  const LISTS = { ul: 'insertUnorderedList', ol: 'insertOrderedList' } as const
  const now = blockAt(range, root)
  const isList = name === 'ul' || name === 'ol'
  // Again takes it away.
  if (now === 'blockquote') run('outdent')
  if (now === name && !isList) return void run('formatBlock', 'p')
  if ((now === 'ul' || now === 'ol') && !isList) run(LISTS[now])
  if (isList) {
    if (now?.startsWith('h')) run('formatBlock', 'p')
    run(LISTS[name])
  } else run('formatBlock', name)
}
