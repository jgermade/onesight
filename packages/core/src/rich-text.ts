/** Tags that a `RichText` may hold. */
export const RICH_TAGS: ReadonlySet<string> = new Set(['em', 'strong', 'br', 'a'])

const LINK_ATTRIBUTES = new Set(['href', 'target', 'rel'])
const SCHEMES = new Set(['http', 'https', 'mailto', 'tel'])

/** Whether a link may go to an address. It is as strict as the exported code needs, which does not check. */
export function isSafeAddress(address: string): boolean {
  // The browser drops some control characters and reads references, which could hide a scheme.
  if (/[\u0000-\u0020<>"]|&(?:#|colon|tab|newline)/i.test(address)) return false
  const scheme = /^([^/?#]*?):/.exec(address)?.[1]
  return scheme === undefined || SCHEMES.has(scheme.toLowerCase())
}

/** Why a text is not a valid `RichText`, or `undefined` if it is. */
export function richTextProblem(text: string): string | undefined {
  const open: string[] = []
  for (const [tag] of text.matchAll(/<[^>]*>?/g)) {
    if (/^<br\s*\/?>$/.test(tag)) continue
    const closing = /^<\/(em|strong|a)>$/.exec(tag)?.[1]
    if (closing) {
      if (open.pop() !== closing) return `"${tag}" does not close the last open tag.`
      continue
    }
    const [, name, rest = ''] = /^<(em|strong|a)((?:\s+[a-z]+="[^"]*")*)\s*>$/.exec(tag) ?? []
    if (!name) return `"${tag}" is not allowed: only <em>, <strong>, <br> and <a href="…">. A literal "<" is &lt;.`
    const attributes = [...rest.matchAll(/([a-z]+)="([^"]*)"/g)]
    if (name !== 'a' && attributes.length > 0) return `<${name}> takes no attributes.`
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
  return open.length > 0 ? `<${open.at(-1)}> is not closed.` : undefined
}
