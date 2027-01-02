import type { Row } from './tree'

/** Drawn with a line, in a square of 16. */
export const ICONS = {
  undo: 'M6 3 2.5 6.5 6 10M3 6.5h6.2a3.6 3.6 0 0 1 0 7.2H7',
  redo: 'M10 3l3.5 3.5L10 10M13 6.5H6.8a3.6 3.6 0 0 0 0 7.2H9',
  phone: 'M5.5 1.5h5a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM7.3 12.4h1.4',
  tablet: 'M3.5 1.5h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM7 12.4h2',
  desktop: 'M2.5 2.5h11a1 1 0 0 1 1 1V10a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1zM5.5 14h5M8 11v3',
  fill: 'M1.5 8h13M4.5 5l-3 3 3 3M11.5 5l3 3-3 3',
  plus: 'M8 3v10M3 8h10',
  language: 'M2 3.5h7M5.5 2v1.5M7.6 3.5C7 6.3 5 8.4 2.2 9.5M3.7 5.6C4.5 7.3 6 8.6 7.8 9.2M7.5 14l3-7.5 3 7.5M8.5 11.7h4',
  next: 'M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3.5 13.5h9',
  minus: 'M3 8h10',
  up: 'M8 13V3M4 7l4-4 4 4',
  down: 'M8 3v10M4 9l4 4 4-4',
  trash: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.7 9h6.6l.7-9',
  pencil: 'M2.8 13.2l.6-2.9 7.4-7.4a1.4 1.4 0 0 1 2 0l.3.3a1.4 1.4 0 0 1 0 2l-7.4 7.4zM9.6 4.1l2.3 2.3',
  close: 'M4 4l8 8M12 4l-8 8',
  box: 'M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z',
  section: 'M2 2.5h12v4.5H2zM2 9.5h12v4H2z',
  heading: 'M4 3v10M12 3v10M4 8h8',
  text: 'M3 4.5V3h10v1.5M8 3v10M6.2 13h3.6',
  button: 'M4.5 5h7a3 3 0 0 1 0 6h-7a3 3 0 0 1 0-6zM6 8h4',
  link: 'M6.5 9.5l3-3M7.2 4.6l1.3-1.3a3 3 0 0 1 4.2 4.2l-1.3 1.3M8.8 11.4l-1.3 1.3a3 3 0 0 1-4.2-4.2l1.3-1.3',
  list: 'M6 4h8M6 8h8M6 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01',
  field: 'M2.5 4.5h11a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM4.2 6.8v2.4',
  image: 'M3 2.5h10a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM2.2 11.2 5.8 7.6l3 3 1.7-1.7 3.3 3.2M10.8 5.6h.01',
  corners: 'M2.5 13.5V8A5.5 5.5 0 0 1 8 2.5h5.5M8.5 13.5h.01M13.5 13.5h.01M13.5 8.5h.01',
  opacity: 'M8 2a6 6 0 0 1 0 12A6 6 0 0 1 8 2zM8 2v12M8 5h4.9M8 8h6M8 11h4.9',
  space: 'M2.5 1.8h11M2.5 14.2h11M5 5.5h6v5H5zM8 1.8v1.7M8 12.5v1.7',
  brand: 'M8 1.8l5.5 6.2L8 14.2 2.5 8z',
  check: 'M8 1.8l5 1.9v4c0 3.2-2.2 5.4-5 6.5-2.8-1.1-5-3.3-5-6.5v-4zM5.8 8l1.6 1.6 2.9-3.2',
  decoration: 'M4.5 3.5v9M8 6h5.5M8 10h3.5M3 3.5h3M3 12.5h3',
  size: 'M2.5 5.5v5M13.5 5.5v5M2.5 8h11M5 6L3 8l2 2M11 6l2 2-2 2',
  palette: 'M8 1.8c-3.6 0-6.2 2.7-6.2 6.2S4.4 14.2 8 14.2c1.3 0 1.5-.9 1.1-1.7-.5-1.1.2-2.1 1.4-2.1h1.4c1.5 0 2.3-1 2.3-2.6C14.2 4.3 11.5 1.8 8 1.8zM5 8.2h.01M6.5 5.2h.01M9.9 5h.01',
  chart: 'M2 11 6 6.5l3 2.5 5-6v10.5H2zM2 11v2.5',
  chartLine: 'M2 11.5 6 6.5l3 3 5-6.5',
  chartBars: 'M2.5 8.5h2.5v5H2.5zM6.8 3h2.5v10.5H6.8zM11 6h2.5v7.5H11z',
  chartRing: 'M8 2a6 6 0 1 1-5.7 7.9M2.1 7A6 6 0 0 1 5 2.8',
  app: 'M2.5 2.5h11a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM1.5 6h13M4 4.3h.01M6 4.3h.01',
  component: 'M8 1.8 14.2 8 8 14.2 1.8 8z',
  nestable: 'M8 1.8 14.2 8 8 14.2 1.8 8zM8 5.6v4.8M5.6 8h4.8',
  collapse: 'M2.5 2.5h11v11h-11zM6 2.5v11M11 6 9 8l2 2',
  expand: 'M2.5 2.5h11v11h-11zM6 2.5v11M9 6l2 2-2 2',
  play: 'M4.5 2.5v11l9-5.5z',
  flag: 'M3.5 14.5v-13M3.5 2.5h9l-2.2 3 2.2 3h-9',
  export: 'M8 10V2M5 5l3-3 3 3M3 9v4.5h10V9',
  structure: 'M5.5 1.5h5v4h-5zM1.5 10.5h5v4h-5zM9.5 10.5h5v4h-5zM8 5.5V8M4 10.5V8h8v2.5',
  page: 'M4 1.5h5.5L12.5 4.5v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM9.3 1.7v3h3',
  control: 'M6 2.5c-3 0-1 5-3.2 5.5C5 8.5 3 13.5 6 13.5M10 2.5c3 0 1 5 3.2 5.5C11 8.5 13 13.5 10 13.5',
  slot: 'M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3',
  people: 'M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM1.5 13.5c0-2.6 1.9-4 4.5-4s4.5 1.4 4.5 4M10.5 2.8a2.4 2.4 0 0 1 0 4.5M12.2 9.8c1.5.5 2.3 1.8 2.3 3.7',
  person: 'M8 7.5a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5zM2.8 14c0-2.9 2.2-4.4 5.2-4.4s5.2 1.5 5.2 4.4',
  server: 'M3 2.5h10a.5.5 0 0 1 .5.5v3.5a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5zM3 9h10a.5.5 0 0 1 .5.5V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V9.5a.5.5 0 0 1 .5-.5zM5 4.75h.01M5 11.25h.01',
  settings: 'M2 5h6.2M11.8 5H14M10 3.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM2 11h2.2M7.8 11H14M6 9.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z',
  key: 'M5.5 7.2a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6zM7.9 8.1l5.6-5.6M11 5l2 2',
  mail: 'M2.5 3.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM2 4.5l6 4.5 6-4.5',
  branch: 'M4.5 5.5v5M4.5 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM4.5 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM11.5 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM11.5 5.5c0 3-7 2-7 5',
  comment: 'M2.5 3h11v7.5H8L5 13v-2.5H2.5z',
} as const
export type IconName = keyof typeof ICONS

const TAGS: Readonly<Record<string, IconName>> = {
  section: 'section', header: 'section', footer: 'section', main: 'section', nav: 'section', article: 'section', aside: 'section',
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  p: 'text', span: 'text', strong: 'text', em: 'text', small: 'text', blockquote: 'text', figcaption: 'text', time: 'text',
  button: 'button', a: 'link', ul: 'list', ol: 'list', dl: 'list', table: 'list',
  label: 'field', input: 'field', select: 'field', br: 'text', textarea: 'field', form: 'field',
  chart: 'chart', slot: 'slot', img: 'image', picture: 'image', video: 'image', svg: 'image', figure: 'image',
}
export const iconOfTag = (tag: string): IconName => (tag.includes('-') ? 'component' : TAGS[tag] ?? 'box')

/** `isNestable` is whether other elements go inside it, if it is a component. It can be an app too. */
export function iconOfRow({ kind, name }: Pick<Row, 'kind' | 'name'>, isNestable = false, isApp = false): IconName {
  if (kind === 'element') return iconOfTag(name)
  return kind === 'instance' ? (isApp ? 'app' : isNestable ? 'nestable' : 'component') : kind
}
