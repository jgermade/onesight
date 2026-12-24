/** Values of a box that can be pulled in the canvas. */
export type Kind = 'radius' | 'padding' | 'gap'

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

export const FAMILIES: Readonly<Record<Kind, Family>> = {
  radius: {
    shorthand: 'border-radius', pairs: {}, isLinked: true,
    parts: ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
  },
  padding: {
    shorthand: 'padding', pairs: { 'padding-block': [0, 2], 'padding-inline': [3, 1] }, isLinked: false,
    parts: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  },
  gap: { shorthand: 'gap', pairs: {}, isLinked: true, parts: ['row-gap', 'column-gap'] },
}

type Declarations = ReadonlyMap<string, string>
const IMPORTANT = /\s*!important$/

/** The parts that a handle changes. */
export function partsFor(kind: Kind, part: number, { shift, ctrl }: Pick<Held, 'shift' | 'ctrl'>): number[] {
  const { parts, isLinked } = FAMILIES[kind]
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

export interface Token {
  /** As a value: `var(--radius)`. */
  readonly reference: string
  readonly pixels: number
}

const NAMES: Readonly<Record<Kind, RegExp>> = {
  radius: /radius|round|corner/, padding: /spac|gap|gutter|pad/, gap: /spac|gap|gutter|pad/,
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
