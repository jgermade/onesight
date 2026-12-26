import type { Load } from './home.types'

/** The files of the card, as the design has them and as each exporter wrote them. */
const files = import.meta.glob<string>(['../../../design/coffee-card/coffee-card.html', '../../code/*/coffee-card/coffee-card.{vue,tsx,svelte,html}', '../coffee-card/coffee-card.astro'], {
  query: '?raw', import: 'default', eager: true,
})
const base = import.meta.env.BASE_URL.replace(/\/$/, '')

const escaped = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Code as a RichText: the tags are strong and the texts are em. */
function paint(path: string): string {
  const code = files[path]
  if (code === undefined) throw new Error(`There is no ${path}.`)
  let done = 0
  let result = ''
  for (const found of code.trim().matchAll(/<\/?[a-z][\w-]*|"[^"\n]*"|'[^'\n]*'/g)) {
    const [text] = found
    const tag = text.startsWith('<') ? 'strong' : 'em'
    result += `${escaped(code.trim().slice(done, found.index))}<${tag}>${escaped(text)}</${tag}>`
    done = found.index + text.length
  }
  return result + escaped(code.trim().slice(done))
}

export const load: Load = () => ({
  editor: `${base}/editor.webp`,
  map: `${base}/map.webp`,
  source: paint('../../../design/coffee-card/coffee-card.html'),
  vue: paint('../../code/vue/coffee-card/coffee-card.vue'),
  react: paint('../../code/react/coffee-card/coffee-card.tsx'),
  svelte: paint('../../code/svelte/coffee-card/coffee-card.svelte'),
  astro: paint('../coffee-card/coffee-card.astro'),
  jq79: paint('../../code/jq79/coffee-card/coffee-card.html'),
  isReleased: process.env.HAS_RELEASE === 'true',
})
