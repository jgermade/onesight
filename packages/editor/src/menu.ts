import type { ValueKind } from './design'
import { offeredFor, shortLength } from './design'
import { splitArguments } from './fluid'
import type { Pseudo } from './rules'
import type { Setting } from './settings'
import { aroundImage, background, backgroundImage, border, imageShade, single, space } from './settings'
import { placeInside } from './decor'
import { shadowsOf } from './styles'

export interface Option {
  readonly value: string
  readonly label: string
  /** How the button shows it. */
  readonly look: Readonly<Record<string, string>>
  /** How the browser tells it, if it is not as it is written. */
  readonly computed?: string
  /** Instead of a drawing. */
  readonly text?: string
}
export interface Field {
  readonly name: string
  readonly kind: 'color' | 'image' | 'shade' | 'options' | 'range' | 'decoration'
  readonly setting: Setting
  /** Where the browser tells the value. */
  readonly shown: string
  readonly options?: readonly Option[]
  readonly min?: number
  readonly max?: number
}
export interface Item {
  readonly name: string
  readonly fields: readonly Field[]
}

/** The box that the menu is for. */
export interface Subject {
  readonly element: Element
  /** The look of the box: the element, or one that its styles add to it. */
  readonly style: CSSStyleDeclaration
  readonly tokens: string
  readonly pseudo: Pseudo | undefined
  /** The boxes that the element has. */
  readonly boxes: readonly Pseudo[]
  /** The side or the corner that is changed, or all of them. */
  readonly side: number | undefined
}

/** `var(--name)` without the function. */
export const nameOf = (reference: string): string => reference.slice(4, -1)

export const SIDES = ['top', 'right', 'bottom', 'left'] as const
const CORNERS = ['top left', 'top right', 'bottom right', 'bottom left'] as const
export const PARTED: Readonly<Record<string, { readonly name: string; readonly parts: readonly string[] }>> = {
  Border: { name: 'Side', parts: SIDES }, Corners: { name: 'Corner', parts: CORNERS },
}

const options = (values: readonly (string | readonly [string, string])[], look: (value: string) => Record<string, string>): Option[] =>
  values.map((value) => (typeof value === 'string' ? [value, value] as const : value)).map(([value, label]) => ({ value, label, look: look(value) }))

const PLACES = ['left', 'center', 'right'].flatMap((x, column) => ['top', 'center', 'bottom'].map((y, row) => ({ x, y, column, row })))
  .sort((a, b) => a.row - b.row)
const PHOTO: readonly Field[] = [
  { name: 'Shade', kind: 'shade', setting: imageShade, shown: 'background-image' },
  {
    name: 'Fit', kind: 'options', setting: aroundImage('background-size'), shown: 'background-size',
    options: options([['cover', 'Fill'], ['contain', 'Fit'], ['auto', 'Repeat']], (value) => (
      value === 'cover' ? { inset: '0' } : value === 'contain' ? { inset: '0 28%' } : { inset: '0', background: 'repeating-conic-gradient(currentColor 0 25%, transparent 0 50%) 0 0 / 8px 8px' })),
  },
  {
    name: 'Position', kind: 'options', setting: aroundImage('background-position'), shown: 'background-position',
    options: PLACES.map(({ x, y, column, row }) => ({
      value: x === y ? 'center' : `${x} ${y}`, label: x === y ? 'Center' : `${y} ${x}`.replace(/^./, (letter) => letter.toUpperCase()), look: {}, computed: `${column * 50}% ${row * 50}%`,
    })),
  },
]
/** Whether the browser has one image, maybe with a shade over it. */
function isPhoto(style: CSSStyleDeclaration): boolean {
  const layers = splitArguments(style.backgroundImage) ?? []
  return layers.at(-1)!.startsWith('url(') && (layers.length === 1 || (layers.length === 2 && layers[0]!.startsWith('linear-gradient(')))
}
const backgroundOf = (style: CSSStyleDeclaration): Item => ({
  name: 'Background',
  fields: [
    { name: 'Background', kind: 'color', setting: background, shown: 'background-color' },
    { name: 'Image', kind: 'image', setting: backgroundImage, shown: 'background-image' },
    ...isPhoto(style) ? PHOTO : [],
  ],
})
const COLOR: Item = { name: 'Color', fields: [{ name: 'Text color', kind: 'color', setting: single('color'), shown: 'color' }] }
const WEIGHT: Field = {
  name: 'Weight', kind: 'options', setting: single('font-weight'), shown: 'font-weight',
  options: options([['400', 'Regular'], ['500', 'Medium'], ['600', 'Semibold'], ['700', 'Bold']], (value) => ({ 'font-weight': value })),
}
/** The values of the design system for a field or, if there are none, some usual ones. */
function scaleOf({ tokens, style }: Subject, kind: ValueKind, usual: readonly (readonly [string, string])[], look: (length: string) => Record<string, string>, first: readonly (readonly [string, string])[] = [], last: readonly (readonly [string, string])[] = []): Option[] {
  const own = offeredFor(kind, tokens, style)
  const option = ([value, label]: readonly [string, string], length = value): Option => ({ value, label, look: look(length), text: shortLength(length) })
  return [...first.map((item) => option(item)), ...own.length > 0 ? own.map(({ name, reference, resolved }) => option([reference, name], resolved)) : usual.map((item) => option(item)), ...last.map((item) => option(item))]
}
const pixels = (...values: number[]): (readonly [string, string])[] => values.map((value) => [`${value}px`, `${value} pixels`])
const typeOf = (subject: Subject): Item => ({
  name: 'Type',
  fields: [
    ...offeredFor('size', subject.tokens, subject.style).length > 0
      ? [{ name: 'Sizes', kind: 'options' as const, setting: single('font-size'), shown: 'font-size', options: scaleOf(subject, 'size', [], () => ({})) }] : [],
    { name: 'Size', kind: 'range', setting: single('font-size'), shown: 'font-size', min: 8, max: 96 },
    WEIGHT,
    {
      name: 'Align', kind: 'options', setting: single('text-align'), shown: 'text-align',
      options: options([['start', 'Start'], ['center', 'Center'], ['end', 'End']], (value) => ({ 'justify-items': value })),
    },
  ],
})
function cornersOf(subject: Subject): Item {
  const { side } = subject
  const setting = side === undefined ? single('border-radius') : space('radius', [side])
  const seen = `border-${CORNERS[side ?? 0]!.replace(' ', '-')}-radius`
  return {
    name: 'Corners',
    fields: [
      {
        name: 'Shape', kind: 'options', setting, shown: seen,
        options: scaleOf(subject, 'radius', [['4px', 'Small'], ['8px', 'Medium'], ['16px', 'Large']], (value) => ({ 'border-top-left-radius': value }), [['0px', 'Square']], [['999px', 'Round']]),
      },
      { name: 'Radius', kind: 'range', setting, shown: seen, min: 0, max: 64 },
    ],
  }
}
function spacesOf(subject: Subject): Item {
  const { element, style } = subject
  const row = (name: string, setting: Setting, shown: string): Field =>
    ({ name, kind: 'options', setting, shown, options: scaleOf(subject, 'space', pixels(4, 8, 16, 24, 32, 48), () => ({}), [['0px', 'None']]) })
  return {
    name: 'Space',
    fields: [
      row('Inside, at the sides', space('padding', [3, 1]), 'padding-left'),
      row('Inside, above and below', space('padding', [0, 2]), 'padding-top'),
      ...element.childElementCount > 1 && /flex|grid/.test(style.display) ? [row('Between', single('gap'), 'column-gap')] : [],
      row('Outside, above and below', space('margin', [0, 2]), 'margin-top'),
    ],
  }
}
const OPACITY: Item = { name: 'Opacity', fields: [{ name: 'Opacity', kind: 'range', setting: single('opacity'), shown: 'opacity', min: 0, max: 100 }] }
const borderOf = ({ side }: Subject): Item => {
  const chosen = side === undefined ? undefined : SIDES[side]
  const seen = `border-${chosen ?? 'top'}`
  return {
    name: 'Border',
    fields: [
      { name: 'Border color', kind: 'color', setting: border('color', chosen), shown: `${seen}-color` },
      {
        name: 'Width', kind: 'options', setting: border('width', chosen), shown: `${seen}-width`,
        options: options(['1px', '2px', '4px', '8px'], (value) => ({ 'border-top': `${value} solid` })),
      },
      {
        name: 'Line', kind: 'options', setting: border('style', chosen), shown: `${seen}-style`,
        options: options([['none', 'None'], ['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']], (value): Record<string, string> => (value === 'none' ? {} : { 'border-top': `3px ${value}` })),
      },
    ],
  }
}
const SHADOWS = [
  ['0 1px 2px rgb(0 0 0 / 0.2)', 'Small'], ['0 4px 12px rgb(0 0 0 / 0.2)', 'Medium'], ['0 16px 40px rgb(0 0 0 / 0.25)', 'Large'],
] as const
function shadowOf({ tokens, style }: Subject): Item {
  const own = shadowsOf(tokens, style)
  return {
    name: 'Shadow',
    fields: [
      {
        name: 'Shadow', kind: 'options', setting: single('box-shadow'), shown: 'box-shadow',
        options: [
          { value: 'none', label: 'No shadow', look: {} },
          ...own.length > 0
            ? own.map(({ reference, value }) => ({ value: reference, label: nameOf(reference), look: { 'box-shadow': value } }))
            : SHADOWS.map(([value, label]) => ({ value, label, look: { 'box-shadow': value } })),
        ],
      },
    ],
  }
}
/** How the children are placed. */
function layoutOf(style: CSSStyleDeclaration): Item {
  const direction = style.flexDirection
  const pick = (name: string, property: string, choices: readonly (readonly [string, string])[], look: (value: string) => Record<string, string>): Field =>
    ({ name, kind: 'options', setting: single(property), shown: property, options: options(choices, look) })
  const sides = (name: string, property: string, values: readonly string[]): Field => pick(
    name, property, values.map((value) => [value, `${name} ${value.replace('-', ' ')}`] as const),
    (value) => ({ display: 'flex', 'flex-direction': direction, [property]: value }),
  )
  const isFlex = style.display.includes('flex')
  const isGrid = style.display.includes('grid')
  return {
    name: 'Layout',
    fields: [
      pick('Display', 'display', [['block', 'Block'], ['flex', 'Flex'], ['grid', 'Grid']], (value) =>
        value === 'flex' ? { display: 'flex' } : { display: 'grid', 'grid-template-columns': value === 'grid' ? '1fr 1fr' : '1fr' }),
      ...isFlex ? [
        pick('Direction', 'flex-direction', [['row', 'Row'], ['column', 'Column']], (value) => ({ display: 'flex', 'flex-direction': value })),
        sides('Justify', 'justify-content', ['start', 'center', 'end', 'space-between']),
      ] : [],
      ...isGrid ? [
        pick('Columns', 'grid-template-columns', [1, 2, 3, 4].map((count) => [columns(count), `${count} column${count > 1 ? 's' : ''}`] as const),
          (value) => ({ display: 'grid', 'grid-template-columns': value })),
      ] : [],
      ...isFlex || isGrid ? [sides('Items', 'align-items', ['stretch', 'start', 'center', 'end'])] : [],
    ],
  }
}
export const columns = (count: number): string => (count === 1 ? 'minmax(0, 1fr)' : `repeat(${count}, minmax(0, 1fr))`)

/** A box that the styles add has no text to give it a size. */
const sizeOfBox = (style: CSSStyleDeclaration): Item => ({
  name: 'Size',
  fields: [
    ...['absolute', 'fixed'].includes(style.position) ? [{
      name: 'Place', kind: 'options' as const, setting: placeInside, shown: 'content',
      options: options([['top left', 'Top left'], ['top', 'Top'], ['top right', 'Top right'], ['left', 'Left'], ['all', 'All of it'], ['right', 'Right'], ['bottom left', 'Bottom left'], ['bottom', 'Bottom'], ['bottom right', 'Bottom right']], (value): Record<string, string> => ({
        ...Object.fromEntries((value === 'all' ? ['top', 'right', 'bottom', 'left'] : value.split(' ')).map((side) => [side, '0'])),
        ...(value === 'top' || value === 'bottom' ? { left: '0', right: '0', width: 'auto' } : value === 'left' || value === 'right' ? { top: '0', bottom: '0', height: 'auto' } : value === 'all' ? { width: 'auto', height: 'auto' } : {}),
      })),
    }] : [],
    { name: 'Width', kind: 'range', setting: single('width'), shown: 'width', min: 0, max: 200 },
    { name: 'Height', kind: 'range', setting: single('height'), shown: 'height', min: 0, max: 200 },
  ],
})
const DECORATION: Item = { name: 'Decoration', fields: [{ name: 'Add', kind: 'decoration', setting: single('content'), shown: 'content' }] }

/** What the menu has for a box. */
export function itemsFor(subject: Subject): Item[] {
  const { element, style, pseudo, boxes } = subject
  if (pseudo) {
    const text = style.content === '""' ? [] : [COLOR, { name: 'Type', fields: [WEIGHT] }]
    return [backgroundOf(style), ...text, sizeOfBox(style), borderOf(subject), cornersOf(subject), shadowOf(subject), OPACITY]
  }
  const hasText = !['IMG', 'VIDEO', 'IFRAME', 'HR'].includes(element.tagName)
  return [backgroundOf(style), ...hasText ? [COLOR, typeOf(subject)] : [], spacesOf(subject), borderOf(subject), cornersOf(subject), shadowOf(subject), OPACITY, ...element.childElementCount > 0 ? [layoutOf(style)] : [], ...hasText && boxes.length < 2 ? [DECORATION] : []]
}
