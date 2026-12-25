/** `rich` is markup inside a line, a `RichText`; `blocks` also has paragraphs and lists, a `RichBlocks`. */
export type RichKind = 'rich' | 'blocks'

const INLINE = ['em', 'strong', 'br', 'a']
const BLOCKS = ['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'dl', 'blockquote']
const INSIDE = [...INLINE, 'code']

/** What each tag may hold. The ones that are not here hold what is inside a line. */
const HOLDS: ReadonlyMap<string, readonly string[]> = new Map([
  ['ul', ['li']], ['ol', ['li']], ['dl', ['dt', 'dd']], ['blockquote', BLOCKS], ['li', [...INSIDE, ...BLOCKS]], ['dd', [...INSIDE, ...BLOCKS]],
])

/** Tags that each kind may hold. */
export const RICH_TAGS: Readonly<Record<RichKind, ReadonlySet<string>>> = {
  rich: new Set(INLINE), blocks: new Set([...INSIDE, ...BLOCKS, 'li', 'dt', 'dd']),
}

/** Elements that may hold blocks. In others, such as `<p>`, the browser moves them out. */
export const BLOCK_HOLDERS: ReadonlySet<string> = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'dialog', 'div', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'header', 'li',
  'main', 'nav', 'section', 'td', 'th',
])

const LINK_ATTRIBUTES = new Set(['href', 'target', 'rel'])
const SCHEMES = new Set(['http', 'https', 'mailto', 'tel'])

/** Whether a link may go to an address. It is as strict as the exported code needs, which does not check. */
export function isSafeAddress(address: string): boolean {
  // The browser drops some control characters and reads references, which could hide a scheme.
  if (/[\u0000-\u0020<>"]|&(?:#|colon|tab|newline)/i.test(address)) return false
  // A mark that the site replaces, as in {link:contact}: no scheme starts with a brace.
  if (address.startsWith('{')) return true
  const scheme = /^([^/?#]*?):/.exec(address)?.[1]
  return scheme === undefined || SCHEMES.has(scheme.toLowerCase())
}

/** Why a text is not valid, or `undefined` if it is. */
export function richTextProblem(text: string, kind: RichKind = 'rich'): string | undefined {
  const open: string[] = []
  const allowed = (): readonly string[] => {
    const holder = open.at(-1)
    if (kind === 'rich') return INLINE
    return holder === undefined ? BLOCKS : HOLDS.get(holder) ?? INSIDE
  }
  const names = kind === 'rich' ? 'only <em>, <strong>, <br> and <a href="…">' : 'only paragraphs, headings from <h2> to <h4>, lists, quotes, <em>, <strong>, <code>, <br> and <a href="…">'
  let end = 0
  for (const { 0: tag, index } of text.matchAll(/<[^>]*>?/g)) {
    if (text.slice(end, index).trim() !== '' && !allowed().includes('em')) return misplacedText(open.at(-1))
    end = index + tag.length
    const closing = /^<\/([a-z][a-z0-9]*)>$/.exec(tag)?.[1]
    if (closing && RICH_TAGS[kind].has(closing) && closing !== 'br') {
      if (open.pop() !== closing) return `"${tag}" does not close the last open tag.`
      continue
    }
    const [, name, rest = ''] = /^<([a-z][a-z0-9]*)((?:\s+[a-z]+="[^"]*")*)\s*\/?>$/.exec(tag) ?? []
    if (!name || !RICH_TAGS[kind].has(name) || (tag.endsWith('/>') && name !== 'br')) return `"${tag}" is not allowed: ${names}. A literal "<" is &lt;.`
    if (!allowed().includes(name)) return `<${name}> cannot be ${open.length > 0 ? `inside <${open.at(-1)}>` : 'outside a paragraph or list'}.`
    const attributes = [...rest.matchAll(/([a-z]+)="([^"]*)"/g)]
    if (name !== 'a' && attributes.length > 0) return `<${name}> takes no attributes.`
    if (name === 'br') continue
    if (name === 'a') {
      if (open.includes('a')) return 'A link cannot be inside another.'
      const wrong = attributes.find(([, attribute]) => !LINK_ATTRIBUTES.has(attribute!))
      if (wrong) return `A link only takes href, target and rel, not "${wrong[1]}".`
      const addresses = attributes.filter(([, attribute]) => attribute === 'href')
      if (addresses.length !== 1) return 'A link needs one href.'
      if (!isSafeAddress(addresses[0]![2]!)) return `A link cannot go to "${addresses[0]![2]}".`
    }
    open.push(name)
  }
  if (open.length > 0) return `<${open.at(-1)}> is not closed.`
  return kind === 'blocks' && text.slice(end).trim() !== '' ? misplacedText(undefined) : undefined
}

function misplacedText(holder: string | undefined): string {
  return holder === undefined ? 'Its text must be inside a paragraph, a heading or a list.' : `<${holder}> cannot hold text of its own.`
}
