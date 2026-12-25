import { describe, expect, it } from 'vitest'
import type { Page } from '../../packages/editor/src/settings.js'
import { backgroundImage, imageShade } from '../../packages/editor/src/settings.js'
import { lightOf, parseShade, splitShade, writeShade } from '../../packages/editor/src/shade.js'

const page: Page = { isColor: (value) => value === 'red', isBorderless: false, isSized: false, photo: undefined }
const SHADE = writeShade({ color: 'var(--ink)', strength: 60, side: undefined })
const OTHER = writeShade({ color: '#000', strength: 40, side: 'to right' })
const image = (text: string): Map<string, string> => new Map([['background-image', text]])
const whole = (text: string): Map<string, string> => new Map([['background', text]])

describe('the shade of a photo', () => {
  it('is read as it was written', () => {
    for (const shade of [{ color: 'var(--ink)', strength: 60, side: undefined }, { color: 'rgb(1 2 3)', strength: 5, side: 'to top' }]) {
      expect(parseShade(writeShade(shade))).toEqual(shade)
    }
    expect(parseShade('linear-gradient(rgb(0 0 0 / 0.55), rgb(0 0 0 / 0.55))')).toEqual({ color: 'rgb(0 0 0)', strength: 55, side: undefined })
    expect(parseShade('linear-gradient(to left, rgb(0 0 0 / 30%), transparent)')).toEqual({ color: 'rgb(0 0 0)', strength: 30, side: 'to left' })
    for (const other of ['linear-gradient(red, blue)', 'radial-gradient(red, red)', 'linear-gradient(red, red)']) expect(parseShade(other)).toBeUndefined()
  })

  it('is only over a photo', () => {
    expect(splitShade(`${SHADE}, url("a, b.png") center`)).toEqual({ shade: SHADE, rest: 'url("a, b.png") center' })
    expect(splitShade(`${SHADE}, linear-gradient(red, blue)`).shade).toBeUndefined()
    expect(splitShade(`${SHADE}, url(a.png), url(b.png)`).shade).toBeUndefined()
  })

  it('goes over the photo, changes and goes away', () => {
    expect(imageShade.write(SHADE, image('url(a.png)'), page)).toEqual({ 'background-image': `${SHADE}, url(a.png)` })
    expect(imageShade.write(OTHER, image(`${SHADE}, url(a.png)`), page)).toEqual({ 'background-image': `${OTHER}, url(a.png)` })
    expect(imageShade.write(SHADE, whole('url(a.png) center / cover red !important'), page)).toEqual({ background: `${SHADE}, url(a.png) center / cover red !important` })
    expect(imageShade.remove(whole(`${SHADE}, url(a.png) red`), page)).toEqual({ background: 'url(a.png) red' })
    expect(imageShade.remove(image('url(a.png)'), page)).toEqual({})
    // The rule for narrow screens does not have the photo.
    expect(imageShade.write(SHADE, new Map(), { ...page, photo: 'url(a.png)' })).toEqual({ 'background-image': `${SHADE}, url(a.png)` })
  })

  it('stays with another photo, and not with a gradient', () => {
    const now = new Map([...image(`${SHADE}, url(a.png)`), ['background-size', 'cover']])
    expect(backgroundImage.read(now, page)).toBe('url(a.png)')
    expect(backgroundImage.write('url(b.png)', now, page)).toEqual({ 'background-image': `${SHADE}, url(b.png)` })
    expect(backgroundImage.write('linear-gradient(red, blue)', now, page)).toEqual({ 'background-image': 'linear-gradient(red, blue)', 'background-size': null })
    expect(backgroundImage.write('url(b.png)', whole(`${SHADE}, url(a.png) center red`), page)).toEqual({ background: `${SHADE}, url(b.png) center red` })
    expect(backgroundImage.remove(whole(`${SHADE}, url(a.png) center red`), page)).toEqual({ background: 'red' })
  })

  it('knows the light of a color', () => {
    expect(lightOf('rgb(0, 0, 0)')).toBe(0)
    expect(lightOf('rgb(255, 255, 255)')).toBeCloseTo(1)
    expect([lightOf('rgba(0, 0, 0, 0)'), lightOf('nope')]).toEqual([undefined, undefined])
  })
})
