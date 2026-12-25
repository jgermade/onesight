import { describe, expect, it } from 'vitest'
import { addStop, angleOf, moveStop, parseGradient, positionsOf, removeStop, writeGradient } from '../../packages/editor/src/gradient.js'

const read = (value: string) => parseGradient(value)!

describe('gradients', () => {
  it.each([
    'linear-gradient(red, blue)', 'linear-gradient(to right, var(--a) 10%, rgb(1 2 3 / 0.4), #fff 90%)',
    'radial-gradient(closest-side, rgb(2 132 199 / 0.35), transparent 70%)', 'radial-gradient(circle at 20% 30%, red, blue)',
  ])('are written as they were: %s', (value) => {
    expect(writeGradient(read(value))).toBe(value)
  })

  it('are left alone when they have more than colors in places', () => {
    for (const value of [
      'red', 'linear-gradient(red 1px, blue 1px)', 'linear-gradient(red, 30%, blue)', 'linear-gradient(red 0% 50%, blue)',
      'linear-gradient(red)', 'conic-gradient(red, blue)', 'linear-gradient(red, blue), url(a.png)', 'linear-gradient(in oklch, red, blue)',
    ]) expect(parseGradient(value), value).toBeUndefined()
  })

  it('spread the colors without a place', () => {
    expect(positionsOf(read('linear-gradient(a, b, c 40%, d, e)').stops)).toEqual([0, 20, 40, 70, 100])
    expect(positionsOf(read('linear-gradient(a 50%, b 20%, c)').stops)).toEqual([50, 50, 100])
  })

  it('change one color, and the others stay', () => {
    const gradient = read('linear-gradient(red, lime, blue)')
    expect(writeGradient(moveStop(gradient, 0, 20))).toBe('linear-gradient(red 20%, lime 50%, blue)')
    expect(writeGradient(moveStop(gradient, 1, 130))).toBe('linear-gradient(red, lime 100%, blue)')
    expect(writeGradient(addStop(gradient, 25.4, 'gold').gradient)).toBe('linear-gradient(red, gold 25%, lime 50%, blue)')
    const ends = read('linear-gradient(red 20%, blue 70%)')
    expect(writeGradient(addStop(ends, 5, 'gold').gradient)).toBe('linear-gradient(gold 5%, red 20%, blue 70%)')
    expect(addStop(ends, 90, 'gold')).toMatchObject({ index: 2 })
    expect(writeGradient(removeStop(gradient, 0))).toBe('linear-gradient(lime 50%, blue)')
    expect(removeStop(ends, 0)).toBe(ends)
  })

  it('have an angle', () => {
    expect(['red', 'to left, red', '0.25turn, red', '-90deg, red', 'to top right, red'].map((start) => angleOf(read(`linear-gradient(${start}, blue)`))))
      .toEqual([180, 270, 90, 270, 45])
  })
})
