import type { Load } from './home.types'

const base = import.meta.env.BASE_URL.replace(/\/$/, '')

export const load: Load = () => ({
  editor: `${base}/editor.webp`,
  map: `${base}/map.webp`,
  isReleased: process.env.HAS_RELEASE === 'true',
})
