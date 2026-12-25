/** What is typed, as the name of a component: `Our team` is `our-team`, and `Hero` is `site-hero`. */
export function componentName(typed: string): string {
  const words = typed.normalize('NFKD').replace(/\p{M}/gu, '').replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^[-\d]+|-+$/g, '')
  return words === '' || words.includes('-') ? words : `site-${words}`
}

const ELEMENTS: Readonly<Record<string, string>> = {
  page: 'main', header: 'header', footer: 'footer', nav: 'nav', menu: 'nav', hero: 'section', section: 'section', gallery: 'section', card: 'article', form: 'form',
}
/** The element to start from, by the last word of the name. */
export function startOf(name: string): string {
  const word = name.split('-').at(-1)!
  const element = ELEMENTS[word] ?? 'div'
  return `<${element} class="${word}"></${element}>`
}
