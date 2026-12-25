import type { Kind } from './box-values.js'
import { FAMILIES, changeOf, removalOf, splitValue, valuesIn } from './box-values.js'
import { splitArguments } from './fluid.js'
import { splitShade } from './shade.js'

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
  readonly remove: (declarations: Declarations, page: Page) => Change
  /** To check what is typed. */
  readonly property: string
}

/** What has to be asked to the browser. */
export interface Page {
  /** Whether a value is a color, also through a custom property. */
  readonly isColor: (value: string) => boolean
  /** Whether the element has no border now. */
  readonly isBorderless: boolean
  /** Whether some rule gives a size to its background. */
  readonly isSized: boolean
  /** The photo of its background, as it is written in any of its rules. */
  readonly photo: string | undefined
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

/** The same space in some sides of a box. */
export function space(kind: Kind, parts: readonly number[]): Setting {
  const read = (declarations: Declarations): string | undefined => {
    const values = parts.map((part) => valuesIn(kind, declarations)[part])
    return values.every((value) => value === values[0]) ? values[0] : undefined
  }
  return {
    property: FAMILIES[kind].parts[parts[0]!]!,
    gives: (declarations) => parts.some((part) => valuesIn(kind, declarations)[part] !== undefined),
    read,
    write: (value, declarations) => changeOf(kind, declarations, parts, value),
    remove: (declarations) => removalOf(kind, declarations, parts),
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

const IMAGE = /^(?:url|image-set|(?:repeating-)?(?:linear|radial|conic)-gradient)\(/
const IMAGES = ['background', 'background-image']
/** What places an image. */
const AROUND_IMAGE = ['background-size', 'background-position', 'background-repeat']

/** `url("a b.png")` is one part. */
const partsOf = (text: string): string[] => {
  const kept: string[] = []
  const safe = text.replace(/"[^"]*"|'[^']*'/g, (quoted) => `§${kept.push(quoted) - 1}§`)
  return splitValue(safe).map((part) => part.replace(/§(\d+)§/g, (_, index: string) => kept[Number(index)]!))
}
const layersOf = (text: string): number => splitArguments(text)?.length ?? 1

/** The image or gradient of a `background`, without its shade. With several, all of them. */
function imageIn(setter: string | undefined, whole: string | undefined): string | undefined {
  if (whole === undefined || whole === 'none') return undefined
  const text = splitShade(whole).rest
  if (setter === 'background-image' || layersOf(text) > 1) return text
  return partsOf(text).find((part) => IMAGE.test(part))
}

export const backgroundImage: Setting = {
  property: 'background-image',
  gives: (declarations) => setterOf(declarations, IMAGES) !== undefined,
  read(declarations) {
    const setter = setterOf(declarations, IMAGES)
    return imageIn(setter, plain(declarations.get(setter ?? '')))
  },
  write(value, declarations, { isSized }) {
    const setter = setterOf(declarations, IMAGES)
    const before = declarations.get(setter ?? '')
    const { shade, rest: text } = splitShade(plain(before) ?? '')
    const image = text === '' ? undefined : imageIn(setter, text)
    const isPlaced = AROUND_IMAGE.some((property) => declarations.has(property))
    const isPhoto = /^url\(/.test(value)
    const wasPhoto = image !== undefined && /^url\(/.test(image)
    const shaded = (layer: string): string => like(shade !== undefined && isPhoto ? `${shade}, ${layer}` : layer, before)
    const change: Change = {}
    // The other parts of a `background` stay, except the place of a photo that is not there.
    const isInside = setter === 'background' && image !== undefined && image !== text && isPhoto === wasPhoto
    if (isInside) change['background'] = shaded(partsOf(text).map((part) => (part === image ? value : part)).join(' '))
    else if (setter === 'background' && image !== undefined) change['background'] = shaded(value)
    else change['background-image'] = shaded(value)
    if (!isPhoto) {
      // The size for a photo, or for a pattern of another rule, would cut it in tiles.
      if (image !== undefined && !wasPhoto) return change
      return { ...change, ...without(declarations, AROUND_IMAGE), ...(isSized && { 'background-size': like('auto', before) }) }
    }
    if (isInside || (wasPhoto && isPlaced)) return change
    return { ...change, 'background-size': like('cover', before), 'background-position': like('center', before) }
  },
  remove(declarations, { isColor }) {
    const setter = setterOf(declarations, IMAGES)
    const before = declarations.get(setter ?? '')
    const text = splitShade(plain(before) ?? '').rest
    if (text === '' || imageIn(setter, text) === undefined) return {}
    const color = setter === 'background' && layersOf(text) === 1 ? partsOf(text).find((part) => !IMAGE.test(part) && isColor(part)) : undefined
    return { [setter!]: color === undefined ? null : like(color, before), ...without(declarations, AROUND_IMAGE) }
  },
}

/** The layer over a photo. */
export const imageShade: Setting = {
  property: 'background-image',
  gives: backgroundImage.gives,
  read: (declarations) => splitShade(plain(declarations.get(setterOf(declarations, IMAGES) ?? '')) ?? '').shade,
  write(value, declarations, page) {
    const setter = setterOf(declarations, IMAGES)
    const before = declarations.get(setter ?? '')
    const { rest } = splitShade(plain(before) ?? '')
    if (setter !== undefined && backgroundImage.read(declarations, page) !== undefined) return { [setter]: like(`${value}, ${rest}`, before) }
    return page.photo === undefined ? {} : { 'background-image': like(`${value}, ${page.photo}`, before) }
  },
  remove(declarations) {
    const setter = setterOf(declarations, IMAGES)
    const before = declarations.get(setter ?? '')
    const { shade, rest } = splitShade(plain(before) ?? '')
    return shade === undefined ? {} : { [setter!]: like(rest, before) }
  },
}

/** How an image fills its element: next to the image, which can reset it. */
export function aroundImage(property: 'background-size' | 'background-position'): Setting {
  const own = single(property)
  return {
    ...own,
    gives: (declarations) => declarations.has(property) || backgroundImage.gives(declarations),
    write(value, declarations) {
      const before = declarations.get(property) ?? declarations.get(setterOf(declarations, IMAGES) ?? '')
      const change = { [property]: like(value, before) }
      if (property === 'background-position') return change
      // A pattern repeats. An image that fits does not.
      return { ...change, 'background-repeat': like(value === 'auto' ? 'repeat' : 'no-repeat', before) }
    },
  }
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

export type Side = 'top' | 'right' | 'bottom' | 'left'

/** A part of the border, in the four sides or in one. */
export function border(part: BorderPart, side?: Side): Setting {
  const base = side ? `border-${side}` : 'border'
  const property = `${base}-${part}`
  const setter = (declarations: Declarations): string | undefined => setterOf(declarations, ['border', `border-${part}`, base, property])
  return {
    property,
    // Also when it is only for some sides.
    gives: (declarations) => [...declarations.keys()].some((name) => /^border(?:-(?:top|right|bottom|left|block|inline).*|-width|-style|-color)?$/.test(name) && !name.endsWith('-radius')),
    read(declarations, { isColor }) {
      const found = setter(declarations)
      const text = plain(declarations.get(found ?? ''))
      return text === undefined || (found !== 'border' && found !== base) ? text : splitBorder(text, isColor)[part]
    },
    write(value, declarations, { isColor, isBorderless }) {
      const found = setter(declarations)
      const before = declarations.get(found ?? '')
      if (found === property || found === `border-${part}` || (!found && !isBorderless)) {
        const isHidden = isBorderless && part !== 'style'
        return { [property]: like(value, before), ...(isHidden && { [`${base}-style`]: like('solid', before) }) }
      }
      if (value === 'none') return { [base]: like('none', before) }
      const now = splitBorder(plain(before) ?? '', isColor)
      const isNone = now.style === undefined || now.style === 'none' || now.style === 'hidden' || now.width === '0'
      const parts = { width: '1px', ...now, ...(isNone && { width: '1px', style: 'solid' }), [part]: value }
      return { [base]: like([parts.width, parts.style, parts.color].filter(Boolean).join(' '), before) }
    },
    remove: (declarations) => without(declarations, [base, `${base}-width`, `${base}-style`, `${base}-color`]),
  }
}
