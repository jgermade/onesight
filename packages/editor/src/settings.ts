import { splitValue } from './box-values.js'

type Declarations = ReadonlyMap<string, string>
type Change = Record<string, string | null>

/** One value of the quick menu: where it is read, and how it is written. */
export interface Setting {
  /** Whether a rule gives it. */
  readonly gives: (declarations: Declarations) => boolean
  /** As it is written in a rule. */
  readonly read: (declarations: Declarations, page: Page) => string | undefined
  readonly write: (value: string, declarations: Declarations, page: Page) => Change
  /** What takes it out of a rule. Empty if the rule does not have it. */
  readonly remove: (declarations: Declarations) => Change
  /** To check what is typed. */
  readonly property: string
}

/** What has to be asked to the browser. */
export interface Page {
  /** Whether a value is a color, also through a custom property. */
  readonly isColor: (value: string) => boolean
  /** Whether the element has no border now. */
  readonly isBorderless: boolean
}

const IMPORTANT = /\s*!important$/
const plain = (value: string | undefined): string | undefined => value?.replace(IMPORTANT, '')
const like = (value: string, before: string | undefined): string => (before && IMPORTANT.test(before) ? `${value} !important` : value)
/** Of several properties that give the same, the last one written wins. */
const setterOf = (declarations: Declarations, properties: readonly string[]): string | undefined =>
  [...declarations.keys()].findLast((property) => properties.includes(property))
const without = (declarations: Declarations, properties: readonly string[]): Change =>
  Object.fromEntries(properties.filter((property) => declarations.has(property)).map((property) => [property, null]))

export function single(property: string): Setting {
  return {
    property,
    gives: (declarations) => declarations.has(property),
    read: (declarations) => plain(declarations.get(property)),
    write: (value, declarations) => ({ [property]: like(value, declarations.get(property)) }),
    remove: (declarations) => without(declarations, [property]),
  }
}

const BACKGROUNDS = ['background', 'background-color']

export const background: Setting = {
  property: 'background',
  gives: (declarations) => setterOf(declarations, BACKGROUNDS) !== undefined,
  read: (declarations) => plain(declarations.get(setterOf(declarations, BACKGROUNDS) ?? '')),
  write(value, declarations, { isColor }) {
    const setter = setterOf(declarations, BACKGROUNDS) ?? 'background'
    const before = declarations.get(setter)
    // A color goes under an image or a gradient, and does not replace it.
    const isImage = setter === 'background' && before !== undefined && !isColor(plain(before)!)
    const property = !isColor(value) ? 'background' : isImage ? 'background-color' : setter
    return { [property]: like(value, before) }
  },
  remove(declarations) {
    const setter = setterOf(declarations, BACKGROUNDS)
    return setter ? { [setter]: null } : {}
  },
}

export type BorderPart = 'width' | 'style' | 'color'
const BORDER_STYLE = /^(?:none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/
const BORDER_WIDTH = /^(?:thin|medium|thick|-?\.?\d|calc\(|min\(|max\(|clamp\()/

/** The parts of a `border`, in any order. */
export function splitBorder(text: string, isColor: Page['isColor']): Partial<Record<BorderPart, string>> {
  const parts: Partial<Record<BorderPart, string>> = {}
  for (const part of splitValue(text)) {
    const isWidth = BORDER_WIDTH.test(part) || (part.startsWith('var(') && !isColor(part))
    parts[BORDER_STYLE.test(part) ? 'style' : isWidth ? 'width' : 'color'] = part
  }
  return parts
}

export function border(part: BorderPart): Setting {
  const property = `border-${part}`
  const setter = (declarations: Declarations): string | undefined => setterOf(declarations, ['border', property])
  return {
    property,
    // Also when it is only for some sides.
    gives: (declarations) => [...declarations.keys()].some((name) => /^border(?:-(?:top|right|bottom|left|block|inline).*|-width|-style|-color)?$/.test(name) && !name.endsWith('-radius')),
    read(declarations, { isColor }) {
      const found = setter(declarations)
      const text = plain(declarations.get(found ?? ''))
      return text === undefined || found !== 'border' ? text : splitBorder(text, isColor)[part]
    },
    write(value, declarations, { isColor, isBorderless }) {
      const found = setter(declarations)
      const before = declarations.get(found ?? '')
      if (found === property || (!found && !isBorderless)) {
        const isHidden = isBorderless && part !== 'style'
        return { [property]: like(value, before), ...(isHidden && { 'border-style': 'solid' }) }
      }
      if (value === 'none') return { border: like('none', before) }
      const now = splitBorder(plain(before) ?? '', isColor)
      const isNone = now.style === undefined || now.style === 'none' || now.style === 'hidden' || now.width === '0'
      const parts = { width: '1px', ...now, ...(isNone && { width: '1px', style: 'solid' }), [part]: value }
      return { border: like([parts.width, parts.style, parts.color].filter(Boolean).join(' '), before) }
    },
    remove: (declarations) => without(declarations, ['border', 'border-width', 'border-style', 'border-color']),
  }
}
