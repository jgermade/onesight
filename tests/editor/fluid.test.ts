import { describe, expect, it } from 'vitest'
import { lengthOf } from '../../packages/editor/src/box-values.js'
import { argumentsOf, fluidTo } from '../../packages/editor/src/fluid.js'

const sizes = { root: 16, own: 16 }
/** In a screen of 1000 pixels. */
const fluid = {
  measure: (value: string): number => value.split(' + ').reduce((sum, term) =>
    sum + Number.parseFloat(term) * (term.endsWith('vw') ? 10 : term.endsWith('rem') ? 16 : 1), 0),
  write: (pixels: number, before: string): string => lengthOf(pixels, before, sizes),
}

describe('values that follow the screen', () => {
  it('splits the arguments', () => {
    expect(argumentsOf('min(100%, calc(1px + max(2px, 3px)))')).toEqual({ name: 'min', list: ['100%', 'calc(1px + max(2px, 3px))'] })
    expect(argumentsOf('min(1px, 2px) + max(3px, 4px)')).toBeUndefined()
    expect(argumentsOf('12px')).toBeUndefined()
  })

  it.each([
    // In the middle, the part of the screen changes, and a limit only if it is passed.
    ['clamp(1rem, 4vw, 4rem)', 50, 'clamp(1rem, 5vw, 4rem)'],
    ['clamp(1rem, 4vw, 4rem)', 80, 'clamp(1rem, 8vw, 5rem)'],
    ['clamp(1rem, 4vw, 4rem)', 8, 'clamp(0.5rem, 0.8vw, 4rem)'],
    ['clamp(1rem, 1rem + 2vw, 4rem)', 44, 'clamp(1rem, 1.5rem + 2vw, 4rem)'],
    // At a limit, that limit.
    ['clamp(1rem, 9vw, 4rem)', 48, 'clamp(1rem, 9vw, 3rem)'],
    ['clamp(1rem, 9vw, 4rem)', 100, 'clamp(1rem, 10vw, 6.25rem)'],
    ['clamp(2rem, 1vw, 4rem)', 48, 'clamp(3rem, 1vw, 4rem)'],
    ['clamp(2rem, 2vw, 4rem)', 16, 'clamp(1rem, 1.6vw, 4rem)'],
    ['min(100%, 540px)', 400, 'min(100%, 400px)'],
  ])('%s to %s', (value, pixels, expected) => {
    expect(fluidTo(value, pixels, fluid)).toBe(expected)
  })

  it('leaves the rest to others', () => {
    for (const value of ['12px', 'min(10vw, 50%)', 'clamp(1rem, calc(2vw * 2), 4rem)']) expect(fluidTo(value, 30, fluid)).toBeUndefined()
  })
})
