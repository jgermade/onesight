
const prefixed: readonly string[] = [__PREFIXED__]
/** The language of a page, by its address. */
export function languageOf({ pathname }: URL): Language {
  const [first = ''] = (pathname.startsWith(base) ? pathname.slice(base.length) : pathname).split('/').filter(Boolean)
  return prefixed.includes(first) ? first as Language : languages[0]
}

/** What a link to the page where it is has, so that it can look different. */
export const currentIn = ({ pathname }: URL, link: string): 'page' | undefined =>
  link.replace(/\/?(\?.*)?$/, '') === pathname.replace(/\/$/, '') ? 'page' : undefined

/** The same without slashes around, as the routes of Astro have it. */
export function routeOf(view: View, language: Language, params: Readonly<Record<string, unknown>>): string | undefined {
  return paths[view][language].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name])).replace(/^\/|\/$/g, '') || undefined
}

/** Whether the address of a view has params. */
export const hasParams = (view: View): boolean => paths[view][languages[0]].includes('{')
