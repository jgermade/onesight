import { splitValue } from './box-values.js'
import { splitArguments } from './fluid.js'

export interface Stop {
  readonly color: string
  /** Percentage, if it is written. */
  readonly at: number | undefined
}
export interface Gradient {
  readonly kind: 'linear' | 'radial'
  /** The direction or the shape, as it is written. */
  readonly shape: string | undefined
  readonly stops: readonly Stop[]
}

const DIRECTION = /^(?:to\s|-?[\d.]+(?:deg|turn|rad|grad)$)/
const SHAPE = /^(?:circle|ellipse|closest-|farthest-|at\s|-?[\d.]+(?:px|rem|em|%))/

/** A gradient whose stops can be pulled, or `undefined`. */
export function parseGradient(value: string): Gradient | undefined {
  const [, kind, inside] = /^(linear|radial)-gradient\((.*)\)$/s.exec(value.trim()) ?? []
  const list = inside === undefined ? undefined : splitArguments(inside)
  if (!list) return undefined
  const shape = (kind === 'linear' ? DIRECTION : SHAPE).test(list[0]!) ? list.shift() : undefined
  const stops: Stop[] = []
  for (const text of list) {
    const [color, position, ...rest] = splitValue(text)
    if (color === undefined || /^[\d.-]/.test(color) || rest.length > 0) return undefined
    if (position !== undefined && !/^-?[\d.]+%$|^0$/.test(position)) return undefined
    stops.push({ color, at: position === undefined ? undefined : Number.parseFloat(position) })
  }
  return stops.length < 2 ? undefined : { kind: kind as Gradient['kind'], shape, stops }
}

export function writeGradient({ kind, shape, stops }: Gradient): string {
  const list = stops.map(({ color, at }) => (at === undefined ? color : `${color} ${at}%`))
  return `${kind}-gradient(${[...(shape ? [shape] : []), ...list].join(', ')})`
}

/** Where each stop is: the ones without a position are spread between the others. */
export function positionsOf(stops: readonly Stop[]): number[] {
  const known = stops.map(({ at }, index) => at ?? (index === 0 ? 0 : index === stops.length - 1 ? 100 : undefined))
  let largest = -Infinity
  // One that is before the previous one is shown at the same place.
  const fixed = known.map((at) => (at === undefined ? undefined : (largest = Math.max(largest, at))))
  return fixed.map((at, index) => {
    if (at !== undefined) return at
    const from = fixed.findLastIndex((other, place) => place < index && other !== undefined)
    const to = fixed.findIndex((other, place) => place > index && other !== undefined)
    return fixed[from]! + ((fixed[to]! - fixed[from]!) * (index - from)) / (to - from)
  })
}

/** Writes the positions between the ends, so that a change does not move the others. */
const settled = (stops: readonly Stop[]): Stop[] => {
  const positions = positionsOf(stops)
  return stops.map((stop, index) => (index === 0 || index === stops.length - 1 ? stop : { ...stop, at: Math.round(positions[index]!) }))
}

/** A stop cannot go past the ones next to it. */
export function moveStop(gradient: Gradient, index: number, to: number): Gradient {
  const stops = settled(gradient.stops)
  const positions = positionsOf(stops)
  const at = Math.round(Math.min(positions[index + 1] ?? 100, Math.max(positions[index - 1] ?? 0, to)))
  return { ...gradient, stops: stops.with(index, { ...stops[index]!, at }) }
}

export function addStop(gradient: Gradient, at: number, color: string): { gradient: Gradient; index: number } {
  const stops = settled(gradient.stops)
  const found = positionsOf(stops).findIndex((position) => position > at)
  const index = found < 0 ? stops.length : found
  // An end that is not an end anymore needs its position.
  const [first, last] = [stops[0]!, stops.at(-1)!]
  if (index === 0) stops[0] = { ...first, at: first.at ?? 0 }
  if (index === stops.length) stops[stops.length - 1] = { ...last, at: last.at ?? 100 }
  return { gradient: { ...gradient, stops: stops.toSpliced(index, 0, { color, at: Math.round(at) }) }, index }
}

export const removeStop = (gradient: Gradient, index: number): Gradient =>
  (gradient.stops.length < 3 ? gradient : { ...gradient, stops: settled(gradient.stops).toSpliced(index, 1) })

const SIDES: Readonly<Record<string, number>> = {
  'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270,
  'to top right': 45, 'to right top': 45, 'to bottom right': 135, 'to right bottom': 135,
  'to bottom left': 225, 'to left bottom': 225, 'to top left': 315, 'to left top': 315,
}
const UNITS: Readonly<Record<string, number>> = { deg: 1, turn: 360, rad: 180 / Math.PI, grad: 0.9 }

/** Degrees of a linear gradient. The ones to a corner depend on the box, so they are close. */
export function angleOf({ shape }: Gradient): number {
  if (shape === undefined) return 180
  const side = SIDES[shape.replace(/\s+/g, ' ')]
  if (side !== undefined) return side
  const [, amount, unit] = /^(-?[\d.]+)([a-z]+)$/.exec(shape) ?? []
  const degrees = Number(amount ?? 180) * (UNITS[unit ?? 'deg'] ?? 1)
  return Math.round(((degrees % 360) + 360) % 360)
}
