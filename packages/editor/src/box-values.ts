/** Values of a box that can be pulled in the canvas, or changed in its drawing. */
export type Kind = 'radius' | 'padding' | 'margin' | 'gap' | 'width' | 'max-width' | 'height' | 'min-height' | 'font-size' | 'line-height'

/** Keys that change what a handle does while they are held. */
export interface Held {
  readonly shift: boolean
  /** Ctrl, or Cmd on a Mac. */
  readonly ctrl: boolean
  readonly alt: boolean
}

interface Family {
  readonly shorthand: string
  /** In the order of the shorthand. */
  readonly parts: readonly string[]
  /** Other shorthands, with the parts they set. */
  readonly pairs: Readonly<Record<string, readonly [number, number]>>
  /** Whether a handle changes all parts, or only its own. Shift does the other thing. */
  readonly isLinked: boolean
}

const single = (property: string): Family => ({ shorthand: property, parts: [property], pairs: {}, isLinked: true })

export const FAMILIES: Readonly<Record<Kind, Family>> = {
  radius: {
    shorthand: 'border-radius', pairs: {}, isLinked: true,
    parts: ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
  },
  padding: {
    shorthand: 'padding', pairs: { 'padding-block': [0, 2], 'padding-inline': [3, 1] }, isLinked: false,
    parts: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  },
  margin: {
    shorthand: 'margin', pairs: { 'margin-block': [0, 2], 'margin-inline': [3, 1] }, isLinked: false,
    parts: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  },
  gap: { shorthand: 'gap', pairs: {}, isLinked: true, parts: ['row-gap', 'column-gap'] },
  width: single('width'), 'max-width': single('max-width'), height: single('height'), 'min-height': single('min-height'),
  'font-size': single('font-size'), 'line-height': single('line-height'),
}

type Declarations = ReadonlyMap<string, string>
const IMPORTANT = /\s*!important$/

/** The parts that a handle changes. */
export function partsFor(kind: Kind, part: number, { shift, ctrl }: Pick<Held, 'shift' | 'ctrl'>): number[] {
  const { parts, isLinked } = FAMILIES[kind]
  if (parts.length === 1) return [0]
  if (isLinked !== shift) return parts.map((_, index) => index)
  return ctrl ? [part, (part + parts.length / 2) % parts.length] : [part]
}

/** Splits by spaces, but not inside parentheses. */
export function splitValue(value: string): string[] {
  return value.match(/(?:[^\s(]+(?:\((?:[^()]|\([^()]*\))*\))?|\((?:[^()]|\([^()]*\))*\))+/g) ?? []
}

/** What a rule sets for each part. */
export function valuesIn(kind: Kind, declarations: Declarations): (string | undefined)[] {
  const { shorthand, parts, pairs } = FAMILIES[kind]
  const values: (string | undefined)[] = parts.map(() => undefined)
  for (const [property, text] of declarations) {
    const written = splitValue(text.replace(IMPORTANT, ''))
    const pair = pairs[property]
    if (property === shorthand) {
      const [a, b = a, c = a, d = b] = written
      ;[a, b, c, d].slice(0, parts.length).forEach((value, index) => { values[index] = value })
    } else if (pair) {
      values[pair[0]] = written[0]
      values[pair[1]] = written[1] ?? written[0]
    } else if (parts.includes(property)) {
      values[parts.indexOf(property)] = written[0]
    }
  }
  return values
}

function join(values: readonly string[]): string {
  const [a, b, c, d] = values
  if (values.length === 1) return a!
  if (values.length === 2) return a === b ? a! : `${a} ${b}`
  if (b !== d) return values.join(' ')
  return a !== c ? `${a} ${b} ${c}` : a !== b ? `${a} ${b}` : a!
}

/**
 * The declarations that give a value to some parts of a rule: the shorthand if the rule
 * then sets all of them, and only the parts that changed if other rules set the rest.
 */
export function changeOf(kind: Kind, declarations: Declarations, changed: readonly number[], value: string): Record<string, string | null> {
  const { shorthand, parts, pairs } = FAMILIES[kind]
  const values = valuesIn(kind, declarations).map((current, index) => (changed.includes(index) ? value : current))
  const own = [shorthand, ...Object.keys(pairs), ...parts].filter((property) => declarations.has(property))
  const suffix = own.some((property) => IMPORTANT.test(declarations.get(property)!)) ? ' !important' : ''
  const result: Record<string, string | null> = {}
  const isWhole = (all: typeof values): all is string[] => all.every((item) => item !== undefined)
  if (isWhole(values)) {
    result[shorthand] = join(values) + suffix
    for (const property of own) if (property !== shorthand) result[property] = null
    return result
  }
  for (const index of changed) result[parts[index]!] = value + suffix
  for (const [property, pair] of Object.entries(pairs)) {
    if (!declarations.has(property) || !pair.some((index) => changed.includes(index))) continue
    for (const index of pair) result[parts[index]!] = values[index]! + suffix
    result[property] = null
  }
  return result
}

/** The declarations that take some parts out of a rule, and leave the others as they are. */
export function removalOf(kind: Kind, declarations: Declarations, removed: readonly number[]): Record<string, string | null> {
  const { shorthand, parts, pairs } = FAMILIES[kind]
  const values = valuesIn(kind, declarations)
  if (removed.every((index) => values[index] === undefined)) return {}
  const own = [shorthand, ...Object.keys(pairs), ...parts].filter((property) => declarations.has(property))
  const suffix = own.some((property) => IMPORTANT.test(declarations.get(property)!)) ? ' !important' : ''
  const rest = values.flatMap((value, index) => (value === undefined || removed.includes(index) ? [] : [[parts[index]!, value + suffix] as const]))
  return { ...Object.fromEntries(own.map((property) => [property, null])), ...Object.fromEntries(rest) }
}

/** Font sizes that relative units refer to, in pixels. */
export interface FontSizes {
  readonly root: number
  readonly own: number
}

const LENGTH = /^(-?\d*\.?\d+)(px|rem|em)?$/

export function pixelsOf(value: string, { root, own }: FontSizes): number | undefined {
  const match = LENGTH.exec(value.trim())
  if (!match || (!match[2] && Number(match[1]) !== 0)) return undefined
  return Number(match[1]) * (match[2] === 'rem' ? root : match[2] === 'em' ? own : 1)
}

/** Whole pixels, in the unit of the value that was there. */
export function lengthOf(pixels: number, before: string | undefined, { root, own }: FontSizes): string {
  const unit = LENGTH.exec(before?.trim() ?? '')?.[2]
  const whole = Math.round(pixels)
  if (whole === 0) return '0'
  if (unit !== 'rem' && unit !== 'em') return `${whole}px`
  return `${Number((whole / (unit === 'rem' ? root : own)).toFixed(4))}${unit}`
}

/** What a value of one kind can be relative to, in pixels. */
export interface Bases extends FontSizes {
  /** The width of the container. */
  readonly around: number
}

/** As `lengthOf`, but a line height keeps being a number, and a width a percentage. */
export function valueOf(kind: Kind, pixels: number, before: string | undefined, bases: Bases): string {
  const rounded = (value: number): string => String(Number(value.toFixed(2)))
  if (kind === 'line-height' && !/[a-z%]$/.test(before?.replace('normal', '') ?? '')) return rounded(pixels / bases.own)
  if ((kind === 'width' || kind === 'max-width') && /^[\d.]+%$/.test(before ?? '') && bases.around > 0) return `${rounded((pixels / bases.around) * 100)}%`
  return lengthOf(pixels, before, bases)
}

export interface Token {
  /** As a value: `var(--radius)`. */
  readonly reference: string
  readonly pixels: number
}

const NAMES: Readonly<Record<Kind, RegExp>> = {
  radius: /radius|round|corner/, padding: /spac|gap|gutter|pad/, margin: /spac|gap|gutter|margin/, gap: /spac|gap|gutter|pad/,
  width: /width|container|measure/, 'max-width': /width|container|measure/, height: /height/, 'min-height': /height/,
  'font-size': /font|text|size|fs/, 'line-height': /line|leading/,
}

/** Custom properties with a length whose name says that they are for this. */
export function tokensFor(kind: Kind, css: string, sizes: FontSizes): Token[] {
  const tokens = new Map<string, Token>()
  for (const [, name, value] of css.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
    const pixels = pixelsOf(value!, sizes)
    if (pixels === undefined || !NAMES[kind].test(name!) || tokens.has(name!)) continue
    tokens.set(name!, { reference: `var(${name})`, pixels })
  }
  return [...tokens.values()]
}

const REACH = 3

/** The closest token, if it is close enough. */
export function snapTo(pixels: number, tokens: readonly Token[]): Token | undefined {
  const distance = (token: Token): number => Math.abs(token.pixels - pixels)
  return tokens.filter((token) => distance(token) <= REACH).sort((a, b) => distance(a) - distance(b))[0]
}
