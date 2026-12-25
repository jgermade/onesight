const LENGTH = /^-?\d*\.?\d+(?:px|rem|em)$/
const VIEWPORT = /^(-?\d*\.?\d+)((?:[sld]?v(?:w|h|i|b|min|max))|cq(?:w|h|i|b|min|max))$/

/** What it needs to know of the element that has the value. */
export interface Fluid {
  /** Pixels that a value would give there. */
  readonly measure: (value: string) => number
  /** Some pixels in the unit of another value. */
  readonly write: (pixels: number, before: string) => string
}

/** The arguments of `clamp()`, `min()` or `max()`, if that is the whole value. */
export function argumentsOf(value: string): { readonly name: string; readonly list: readonly string[] } | undefined {
  const [, name, inside] = /^(clamp|min|max)\((.*)\)$/s.exec(value.trim()) ?? []
  if (name === undefined || inside === undefined) return undefined
  const list = splitArguments(inside)
  return list && { name, list }
}

/** Splits by commas, but not inside parentheses or quotes. `undefined` if they are not closed. */
export function splitArguments(inside: string): string[] | undefined {
  const list = ['']
  let quote = ''
  let depth = 0
  for (const letter of inside) {
    if (quote !== '' || letter === '"' || letter === "'") {
      if (quote === '') quote = letter
      else if (letter === quote) quote = ''
      list[list.length - 1] += letter
      continue
    }
    if (letter === '(') depth++
    if (letter === ')') depth--
    if (depth < 0) return undefined
    if (letter === ',' && depth === 0) list.push('')
    else list[list.length - 1] += letter
  }
  return depth === 0 && quote === '' ? list.map((text) => text.trim()) : undefined
}

/**
 * Changes a value that depends on the screen so that here it gives some pixels, and it still
 * depends on it. `undefined` if it is not one of those, or it cannot be known what to change.
 */
export function fluidTo(value: string, pixels: number, { measure, write }: Fluid): string | undefined {
  const found = argumentsOf(value)
  if (!found) return undefined
  const { name, list } = found
  if (name !== 'clamp') {
    // `min(100%, 540px)`: the length is the part that is chosen by hand.
    const index = list.findIndex((text) => LENGTH.test(text))
    return index < 0 ? undefined : `${name}(${list.with(index, write(pixels, list[index]!)).join(', ')})`
  }
  if (list.length !== 3) return undefined
  let [low, middle, high] = list as [string, string, string]
  const [least, wanted, most] = [measure(low), measure(middle), measure(high)]
  if (![least, wanted, most].every(Number.isFinite)) return undefined
  if (wanted > least && wanted < most) {
    const scaled = scaledTo(middle, wanted, pixels, write)
    if (scaled === undefined) return undefined
    middle = scaled
    if (pixels < least) low = write(pixels, low)
    if (pixels > most) high = write(pixels, high)
  } else if (wanted >= most) {
    // It is at its largest here.
    high = write(pixels, high)
    if (pixels < least) low = write(pixels, low)
    if (pixels > wanted) middle = scaledTo(middle, wanted, pixels, write) ?? middle
  } else {
    low = write(pixels, low)
    if (pixels > most) high = write(pixels, high)
    if (pixels < wanted) middle = scaledTo(middle, wanted, pixels, write) ?? middle
  }
  return `clamp(${low}, ${middle}, ${high})`
}

function scaledTo(value: string, now: number, pixels: number, write: Fluid['write']): string | undefined {
  const [, amount, unit] = VIEWPORT.exec(value) ?? []
  if (amount !== undefined) return now === 0 ? undefined : `${Number(((Number(amount) * pixels) / now).toFixed(2))}${unit}`
  if (LENGTH.test(value)) return write(pixels, value)
  // `1rem + 2vw`: only the fixed part moves.
  const terms = value.split(/\s+\+\s+/)
  const index = terms.findIndex((text) => LENGTH.test(text))
  if (index < 0 || terms.length < 2 || /[*/(]|\s-\s/.test(value)) return undefined
  const [, before, of] = /^(-?[\d.]+)(\w+)$/.exec(terms[index]!)!
  return terms.with(index, `${Number((Number(before) + (pixels - now) / pixelsPer(of!, write)).toFixed(4))}${of}`).join(' + ')
}

const pixelsPer = (unit: string, write: Fluid['write']): number => 1000 / Number.parseFloat(write(1000, `1${unit}`))

/** Pixels that a value gives to a property of an element. */
export function measureOn(element: Element, property: string): Fluid['measure'] {
  const known = new Map<string, number>()
  return (value) => {
    const before = known.get(value)
    if (before !== undefined) return before
    const { style } = element as HTMLElement
    const written = element.getAttribute('style')
    style.setProperty('transition', 'none', 'important')
    style.setProperty(property, value, 'important')
    const pixels = Number.parseFloat(element.ownerDocument.defaultView!.getComputedStyle(element).getPropertyValue(property))
    if (written === null) element.removeAttribute('style')
    else element.setAttribute('style', written)
    known.set(value, pixels)
    return pixels
  }
}
