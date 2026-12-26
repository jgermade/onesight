
/** What the params of each view are, to read them from an address: a list has the only values that there are. */
const kinds: { [V in View]: Record<string, { kind: 'text' | 'number' | 'boolean' | readonly string[]; isOptional: boolean }> } = {
__KINDS__}
const texts = (text: string): string => text.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
/** The ones without params go first: `/team/new` before `/team/{id}`. */
const patterns = views.flatMap((view) => languages.map((language) => {
  const path = paths[view][language].replace(/\/$/, '')
  const names = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!)
  return { view, language, names, pattern: new RegExp(`^${path.split(/\{\w+\}/).map(texts).join('([^/]+)')}/?$`) }
})).sort((a, b) => a.names.length - b.names.length)

function read(text: string, kind: 'text' | 'number' | 'boolean' | readonly string[]): unknown {
  if (kind === 'text') return text
  if (kind === 'number') return text.trim() === '' || Number.isNaN(Number(text)) ? undefined : Number(text)
  if (kind === 'boolean') return text === 'true' ? true : text === 'false' ? false : undefined
  return kind.includes(text) ? text : undefined
}

/** The view of an address, if there is one and it has what the view needs. */
export function viewAt(address: string): { view: View; language: Language; params: Record<string, unknown> } | undefined {
  const { pathname, searchParams } = new URL(address, 'http://localhost')
  if (!`${pathname}/`.startsWith(`${base}/`)) return undefined
  for (const { view, language, names, pattern } of patterns) {
    const found = pattern.exec(pathname.slice(base.length))
    if (!found) continue
    let given: Map<string, string>
    try {
      given = new Map([...searchParams, ...names.map((name, index): [string, string] => [name, decodeURIComponent(found[index + 1]!)])])
    } catch {
      return undefined
    }
    const all = Object.entries(kinds[view])
    const params = Object.fromEntries(all.flatMap(([name, { kind }]) => {
      const text = given.get(name)
      const value = text === undefined ? undefined : read(text, kind)
      return value === undefined ? [] : [[name, value]]
    }))
    if (all.every(([name, { isOptional }]) => isOptional || Object.hasOwn(params, name))) return { view, language, params }
  }
  return undefined
}
