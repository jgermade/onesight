import { splitArguments } from './fluid.js'
import { parseGradient } from './gradient.js'

/** A layer of one color over a photo, so that a text can be read on it. */
export interface Shade {
  readonly color: string
  /** Percentage. */
  readonly strength: number
  /** Where it fades to, such as `to right`, or `undefined` if it is even. */
  readonly side: string | undefined
}

export function writeShade({ color, strength, side }: Shade): string {
  const mixed = `color-mix(in srgb, ${color} ${strength}%, transparent)`
  return side === undefined ? `linear-gradient(${mixed}, ${mixed})` : `linear-gradient(${side}, ${mixed}, transparent)`
}

export function parseShade(value: string): Shade | undefined {
  const { kind, shape, stops } = parseGradient(value) ?? {}
  const [first, last, ...rest] = stops ?? []
  if (kind !== 'linear' || !first || !last || rest.length > 0 || first.at !== undefined || last.at !== undefined) return undefined
  if (last.color !== (shape === undefined ? first.color : 'transparent')) return undefined
  const [, color, strength] = /^color-mix\(in srgb, (.+) ([\d.]+)%, transparent\)$/.exec(first.color) ?? []
  if (color !== undefined) return { color, strength: Number(strength), side: shape }
  // As people write it.
  const [, parts, alpha, unit] = /^rgb\(\s*([\d.]+\s+[\d.]+\s+[\d.]+)\s*\/\s*([\d.]+)(%?)\s*\)$/.exec(first.color) ?? []
  return parts === undefined ? undefined : { color: `rgb(${parts})`, strength: Math.round(Number(alpha) * (unit ? 1 : 100)), side: shape }
}

/** Takes the shade out of a `background`, if it is a photo with one. */
export function splitShade(text: string): { readonly shade: string | undefined; readonly rest: string } {
  const [first, photo, ...more] = splitArguments(text) ?? []
  const isShaded = first !== undefined && photo !== undefined && more.length === 0 && /(?:^|\s)url\(/.test(photo) && parseShade(first) !== undefined
  return isShaded ? { shade: first, rest: photo } : { shade: undefined, rest: text }
}

/** From 0, black, to 1. For a color as the browser computes it: `undefined` if it is not solid. */
export function lightOf(color: string): number | undefined {
  const [r, g, b, alpha = 1] = (/^rgba?\(/.test(color) ? color.match(/[\d.]+/g) ?? [] : []).map(Number)
  return r === undefined || alpha < 1 ? undefined : (0.2126 * r + 0.7152 * g! + 0.0722 * b!) / 255
}
