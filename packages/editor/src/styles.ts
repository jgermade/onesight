export interface StyleField {
  readonly property: string
  readonly label: string
  /** The only values it takes, for a list. */
  readonly keywords?: readonly string[]
  /** Design tokens to suggest. */
  readonly tokens?: 'color' | 'other'
}

export interface StyleGroup {
  readonly name: string
  /** Shown only while the element is laid out this way. */
  readonly when?: 'flex' | 'grid' | 'inFlex' | 'inGrid'
  readonly fields: readonly StyleField[]
}

const ALIGN = ['stretch', 'start', 'center', 'end', 'baseline']
const JUSTIFY = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly']

export const STYLE_GROUPS: readonly StyleGroup[] = [
  { name: 'Layout', fields: [
    { property: 'display', label: 'Display', keywords: ['block', 'flex', 'grid', 'inline-block', 'none'] },
  ] },
  { name: 'Flex container', when: 'flex', fields: [
    { property: 'flex-direction', label: 'Direction', keywords: ['row', 'column', 'row-reverse', 'column-reverse'] },
    { property: 'justify-content', label: 'Justify', keywords: JUSTIFY },
    { property: 'align-items', label: 'Align', keywords: ALIGN },
    { property: 'flex-wrap', label: 'Wrap', keywords: ['nowrap', 'wrap'] },
    { property: 'gap', label: 'Gap', tokens: 'other' },
  ] },
  { name: 'Grid container', when: 'grid', fields: [
    { property: 'grid-template-columns', label: 'Columns' },
    { property: 'grid-template-rows', label: 'Rows' },
    { property: 'justify-items', label: 'Justify', keywords: ALIGN },
    { property: 'align-items', label: 'Align', keywords: ALIGN },
    { property: 'gap', label: 'Gap', tokens: 'other' },
  ] },
  { name: 'Flex item', when: 'inFlex', fields: [
    { property: 'flex', label: 'Flex' },
    { property: 'align-self', label: 'Align self', keywords: ALIGN },
  ] },
  { name: 'Grid item', when: 'inGrid', fields: [
    { property: 'grid-column', label: 'Column' },
    { property: 'grid-row', label: 'Row' },
  ] },
  { name: 'Size and spacing', fields: [
    { property: 'width', label: 'Width' },
    { property: 'height', label: 'Height' },
    { property: 'padding', label: 'Padding', tokens: 'other' },
    { property: 'margin', label: 'Margin', tokens: 'other' },
  ] },
  { name: 'Text', fields: [
    { property: 'color', label: 'Color', tokens: 'color' },
    { property: 'font-size', label: 'Size', tokens: 'other' },
    { property: 'font-weight', label: 'Weight' },
    { property: 'line-height', label: 'Line height' },
    { property: 'text-align', label: 'Align', keywords: ['start', 'center', 'end', 'justify'] },
  ] },
  { name: 'Box', fields: [
    { property: 'background', label: 'Background', tokens: 'color' },
    { property: 'border', label: 'Border' },
    { property: 'border-radius', label: 'Radius', tokens: 'other' },
  ] },
]

/** How an option is drawn: the styles of a small box with some pieces in it. */
export function lookOf(property: string, value: string, style: CSSStyleDeclaration): Record<string, string> {
  if (property === 'text-align') return { display: 'grid', 'justify-items': value === 'justify' ? 'stretch' : value }
  if (property === 'display') {
    const looks: Record<string, Record<string, string>> = {
      block: { display: 'grid' }, flex: { display: 'flex' }, grid: { display: 'grid', 'grid-template-columns': '1fr 1fr' },
      'inline-block': { display: 'grid', 'justify-items': 'start' }, none: { display: 'grid', opacity: '0.25' },
    }
    return looks[value] ?? {}
  }
  if (property === 'justify-items') return { display: 'grid', 'justify-items': value }
  if (property === 'align-self') return { display: 'flex', 'align-items': value }
  const isColumn = property !== 'flex-direction' && style.display.includes('flex') && style.flexDirection.startsWith('column')
  return { display: 'flex', ...(isColumn && { 'flex-direction': 'column' }), [property]: value }
}

/** The custom properties of `tokens.css`, as `var(…)`. */
export function tokensOf(css: string): Record<'color' | 'other', string[]> {
  const tokens = { color: [] as string[], other: [] as string[] }
  for (const [, name, value] of css.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
    const reference = `var(${name})`
    const list = CSS.supports('color', value!.trim()) ? tokens.color : tokens.other
    if (!list.includes(reference)) list.push(reference)
  }
  return tokens
}

interface Found {
  /** As a value: `var(--name)`. */
  readonly reference: string
  /** As the element sees it. */
  readonly value: string
}

/** The custom properties with a color. */
export const colorsOf = (css: string, style: CSSStyleDeclaration): Found[] => propertiesFor('color', css, style)
/** The custom properties with a shadow. A length or `none` is not one. */
export const shadowsOf = (css: string, style: CSSStyleDeclaration): Found[] =>
  propertiesFor('box-shadow', css, style).filter(({ value }) => value.includes(' '))

function propertiesFor(property: string, css: string, style: CSSStyleDeclaration): Found[] {
  const names = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name!))
  return [...names].flatMap((name) => {
    const value = style.getPropertyValue(name).trim()
    return value !== '' && CSS.supports(property, value) ? [{ reference: `var(${name})`, value }] : []
  })
}
