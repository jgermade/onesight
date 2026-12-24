const NAMED: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
}

/** Returns the decoded text, or the first character reference it does not support. */
export function decodeEntities(raw: string): { value: string } | { unsupported: string } {
  let unsupported: string | undefined
  const value = raw.replace(/&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|([A-Za-z][A-Za-z0-9]*));/g, (match, hex, dec, name) => {
    if (name !== undefined) {
      if (Object.hasOwn(NAMED, name)) return NAMED[name]!
    } else {
      const code = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10)
      if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code)
    }
    unsupported ??= match
    return match
  })
  return unsupported === undefined ? { value } : { unsupported }
}

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\u00a0': '&nbsp;', '{': '&#123;', '}': '&#125;',
}

export function escapeText(value: string): string {
  return value.replace(/[&<>{}\u00a0]/g, (character) => ESCAPES[character]!)
}

export function escapeAttribute(value: string): string {
  return value.replace(/[&"{}\u00a0]/g, (character) => ESCAPES[character]!)
}
