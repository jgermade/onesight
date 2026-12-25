import type { Setting } from './settings.js'
import { splitValue } from './box-values.js'

type Declarations = ReadonlyMap<string, string>

/** A box that the styles add to an element, to start from. */
export interface Decoration {
  readonly name: string
  readonly declarations: Readonly<Record<string, string>>
  /** Whether it is placed over or under the element, which then has to hold it. */
  readonly isPlaced: boolean
}

/** `color` is a value of the design, or any other. */
export const decorations = (color: string): readonly Decoration[] => [
  { name: 'Bar at the left', isPlaced: true, declarations: { content: '""', position: 'absolute', top: '0', bottom: '0', left: '0', width: '4px', background: color } },
  { name: 'Bar below', isPlaced: true, declarations: { content: '""', position: 'absolute', right: '0', bottom: '0', left: '0', height: '4px', background: color } },
  { name: 'Layer behind', isPlaced: true, declarations: { content: '""', position: 'absolute', inset: '0', 'z-index': '-1', background: color, opacity: '0.15' } },
  { name: 'Dot before the text', isPlaced: false, declarations: { content: '""', display: 'inline-block', width: '0.5em', height: '0.5em', 'margin-right': '0.5em', 'border-radius': '50%', background: color } },
  { name: 'Line before the text', isPlaced: false, declarations: { content: '""', display: 'inline-block', width: '2em', height: '2px', 'margin-right': '0.75em', 'vertical-align': 'middle', background: color } },
]

/** What the element needs, so that the box is placed in it and a layer behind is not under the page. */
export function holderFor({ declarations, isPlaced }: Decoration, { position, isolation, zIndex }: Pick<CSSStyleDeclaration, 'position' | 'isolation' | 'zIndex'>): Record<string, string> {
  if (!isPlaced) return {}
  return {
    ...(position === 'static' && { position: 'relative' }),
    ...('z-index' in declarations && isolation !== 'isolate' && zIndex === 'auto' && { isolation: 'isolate' }),
  }
}

const SIDES = ['top', 'right', 'bottom', 'left'] as const
const AROUND = ['inset', 'inset-block', 'inset-inline', ...SIDES]
const isZero = (value: string | undefined): boolean => value !== undefined && /^0[a-z%]*$/.test(value)

/** The sides that a rule gives, with `inset`. */
function sidesIn(declarations: Declarations): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [property, text] of declarations) {
    if (!AROUND.includes(property)) continue
    const values = splitValue(text.replace(/\s*!important$/, ''))
    const at = (index: number): string => values[index] ?? values[index - 2] ?? values[0]!
    if (property === 'inset') SIDES.forEach((side, index) => { found[side] = at(index) })
    else if (property === 'inset-block') Object.assign(found, { top: at(0), bottom: values[1] ?? at(0) })
    else if (property === 'inset-inline') Object.assign(found, { left: at(0), right: values[1] ?? at(0) })
    else found[property] = text
  }
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== 'auto'))
}

/** Where a placed box is in its element: a corner, a side or all of it. It goes with `top left`, `bottom` or `all`. */
export const placeInside: Setting = {
  // Its values are names, and not CSS.
  property: '--place',
  gives: (declarations) => AROUND.some((property) => declarations.has(property)),
  read(declarations) {
    const sides = sidesIn(declarations)
    const zero = SIDES.filter((side) => isZero(sides[side]))
    if (zero.length !== Object.keys(sides).length || zero.length < 2) return undefined
    if (zero.length === 4) return 'all'
    // A side has the two around it too.
    if (zero.length === 3) return SIDES.find((side, index) => zero.includes(side) && !zero.includes(SIDES[(index + 2) % 4]!))
    return ['top', 'bottom'].flatMap((y) => ['left', 'right'].map((x) => `${y} ${x}`)).find((place) => place.split(' ').every((side) => isZero(sides[side])))
  },
  write(value, declarations) {
    const parts = value.split(' ')
    const opposite = parts.length === 1 && value !== 'all' ? SIDES[(SIDES.indexOf(value as 'top') + 2) % 4] : undefined
    const wanted: readonly string[] = value === 'all' ? ['inset'] : parts.length === 2 ? parts : SIDES.filter((side) => side !== opposite)
    return {
      ...Object.fromEntries(AROUND.filter((property) => declarations.has(property)).map((property) => [property, null])),
      ...Object.fromEntries(wanted.map((side) => [side, '0'])),
      // A size would win over the side that has to be reached.
      ...(value === 'all' || value === 'top' || value === 'bottom' ? clear(declarations, 'width') : {}),
      ...(value === 'all' || value === 'left' || value === 'right' ? clear(declarations, 'height') : {}),
      ...(needs(value, 'height') && !declarations.has('height') && { height: '8px' }),
      ...(needs(value, 'width') && !declarations.has('width') && { width: '8px' }),
    }
  },
  remove: () => ({}),
}
const clear = (declarations: Declarations, property: string): Record<string, null> => (declarations.has(property) ? { [property]: null } : {})
/** An empty box needs the sizes that its sides do not give. */
const needs = (place: string, size: 'width' | 'height'): boolean =>
  place.includes(' ') || (size === 'height' ? place === 'top' || place === 'bottom' : place === 'left' || place === 'right')
