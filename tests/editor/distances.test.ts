import { describe, expect, it } from 'vitest'
import { distancesBetween } from '../../packages/editor/src/distances.js'

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height })
const lines = (...boxes: Parameters<typeof distancesBetween>): number[] => distancesBetween(...boxes).map(({ pixels }) => pixels)

describe('distances', () => {
  it('measures the space between two boxes', () => {
    expect(distancesBetween(box(0, 0, 10, 10), box(30, 4, 10, 10))).toEqual([{ left: 10, top: 7, width: 20, height: 0, pixels: 20 }])
    expect(lines(box(30, 40, 10, 10), box(0, 0, 10, 10))).toEqual([20, 30])
  })
  it('measures the four sides of a box inside another, in any order', () => {
    expect(lines(box(10, 20, 10, 10), box(0, 0, 50, 60))).toEqual([10, 30, 20, 30])
    expect(lines(box(0, 0, 50, 60), box(10, 20, 10, 10))).toEqual([10, 30, 20, 30])
    expect(lines(box(0, 0, 50, 60), box(0, 0, 50, 50))).toEqual([10])
  })
  it('has nothing for boxes that overlap', () => expect(lines(box(0, 0, 10, 10), box(5, 5, 10, 10))).toEqual([]))
})
