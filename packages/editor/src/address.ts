/* The site of an app has its files from `/`, and the editor of the app can be under another path. */

/** As it can go in a `url()` without quotes. */
const escaped = (path: string): string => path.replace(/['()]/g, (mark) => `%${mark.charCodeAt(0).toString(16)}`)

/** Where this page is, without the `/` at the end: empty if it is alone in its server. */
export const BASE = escaped(new URL('.', location.href).pathname.slice(0, -1))

/** Where a file of the site is for the browser. `base` is where its editor is. */
export const addressOf = (url: string, base = BASE): string => (/^\/(?!\/)/.test(url) ? base + url : url)
/** The address of the site for one of the browser. */
export const siteAddressOf = (address: string): string => (BASE !== '' && address.startsWith(`${BASE}/`) ? address.slice(BASE.length) : address)

/** Styles that find the files of the site. */
export const cssAt = (css: string, base = BASE): string => (base === '' ? css : css.replace(/(url\(\s*["']?)(?=\/(?!\/))/g, (before) => before + base))

const LINKS = ['src', 'srcset', 'poster', 'style']

/** Changes the elements to find the files of the site. They must be where nothing is loaded yet. */
export function moveFiles(root: Element, base = BASE): void {
  if (base === '') return
  for (const element of [root, ...root.querySelectorAll(LINKS.map((name) => `[${name}]`).join())]) {
    for (const name of LINKS) {
      const value = element.getAttribute(name)
      if (value === null) continue
      const moved = name === 'style' ? cssAt(value, base) : name === 'srcset' ? value.replace(/(^|,)(\s*)(?=\/(?!\/))/g, (before) => before + base) : addressOf(value, base)
      if (moved !== value) element.setAttribute(name, moved)
    }
  }
}
