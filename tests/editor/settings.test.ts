import { describe, expect, it } from 'vitest'
import type { Page } from '../../packages/editor/src/settings.js'
import { aroundImage, background, backgroundImage, border, single, splitBorder } from '../../packages/editor/src/settings.js'

const rule = (css: string): Map<string, string> =>
  new Map(css.split(';').filter(Boolean).map((line) => line.split(':').map((text) => text.trim()) as [string, string]))
const isColor = (value: string): boolean => /^(#|rgb\(|red$|blue$|var\(--c)/.test(value)
const page: Page = { isColor, isBorderless: false, isSized: false, photo: undefined }
const bare: Page = { isColor, isBorderless: true, isSized: false, photo: undefined }

describe('the settings of the quick menu', () => {
  it('reads a border in any order', () => {
    expect(splitBorder('var(--c-line) solid var(--w)', isColor)).toEqual({ width: 'var(--w)', style: 'solid', color: 'var(--c-line)' })
    expect(splitBorder('0', isColor)).toEqual({ width: '0' })
    expect(border('color').read(rule('border: 1px solid rgb(1 2 3 / 0.4)'), page)).toBe('rgb(1 2 3 / 0.4)')
  })

  it.each([
    ['color', 'border: 1px solid red', 'blue', page, { border: '1px solid blue' }],
    ['width', 'border: 1px dashed red !important', '4px', page, { border: '4px dashed red !important' }],
    ['style', 'border: 1px solid red', 'none', page, { border: 'none' }],
    // One that is not seen gets what it needs to be seen.
    ['color', 'border: 0', 'blue', bare, { border: '1px solid blue' }],
    ['width', 'border: none', '2px', bare, { border: '2px solid' }],
    ['color', '', 'blue', bare, { border: '1px solid blue' }],
    ['color', 'border-style: none; border-color: red', 'blue', bare, { 'border-color': 'blue', 'border-style': 'solid' }],
    // The sides that have none stay without it.
    ['color', 'border-top: 1px solid red', 'blue', page, { 'border-color': 'blue' }],
    ['color', 'border: 1px solid red; border-color: red', 'blue', page, { 'border-color': 'blue' }],
  ] as const)('changes the %s of { %s } to %s', (part, css, value, on, expected) => {
    expect(border(part).write(value, rule(css), on)).toEqual(expected)
  })

  it.each([
    // Only this side leaves the others as they are.
    ['color', 'border: 2px solid red', 'blue', page, { 'border-bottom': '2px solid blue' }],
    ['style', 'border: 2px solid red', 'none', page, { 'border-bottom': 'none' }],
    ['width', 'border: 2px solid red; border-bottom: 0', '4px', bare, { 'border-bottom': '4px solid' }],
    ['color', '', 'blue', bare, { 'border-bottom': '1px solid blue' }],
    ['color', 'border-style: none; border-color: red', 'blue', bare, { 'border-bottom-color': 'blue', 'border-bottom-style': 'solid' }],
  ] as const)('changes the %s of { %s } to %s only below', (part, css, value, on, expected) => {
    expect(border(part, 'bottom').write(value, rule(css), on)).toEqual(expected)
  })

  it('reads and removes one side', () => {
    expect(border('width', 'top').read(rule('border: 1px solid red; border-top-width: 3px'), page)).toBe('3px')
    expect(border('width', 'top').read(rule('border-top: 3px solid red; border: 1px solid red'), page)).toBe('1px')
    expect(border('width', 'top').remove(rule('border: 1px solid red; border-top: 0'), page)).toEqual({ 'border-top': null })
  })

  it('finds a border, but not a radius', () => {
    expect(['border: 0', 'border-top: 0', 'border-left-color: red', 'border-width: 0'].every((css) => border('color').gives(rule(css)))).toBe(true)
    expect(['border-radius: 0', 'border-top-left-radius: 0', 'border-collapse: collapse'].some((css) => border('color').gives(rule(css)))).toBe(false)
  })

  it('keeps the image of a background', () => {
    expect(background.write('red', rule('background: url(a.png)'), page)).toEqual({ 'background-color': 'red' })
    expect(background.write('red', rule('background: blue'), page)).toEqual({ background: 'red' })
    expect(background.write('red', rule('background-color: blue !important'), page)).toEqual({ 'background-color': 'red !important' })
    expect(background.write('linear-gradient(red, blue)', rule('background-color: blue'), page)).toEqual({ background: 'linear-gradient(red, blue)' })
    expect(background.remove(rule('background: url(a.png); background-color: red'), page)).toEqual({ 'background-color': null })
    expect(single('color').remove(rule('width: 0'), page)).toEqual({})
  })

  const GRADIENT = 'linear-gradient(red, blue)'
  const PLACED = { 'background-size': 'cover', 'background-position': 'center' }
  it.each([
    ['', 'url("/b.png")', { 'background-image': 'url("/b.png")', ...PLACED }],
    ['background: red', 'url("/b.png")', { 'background-image': 'url("/b.png")', ...PLACED }],
    ['background: red', GRADIENT, { 'background-image': GRADIENT }],
    ['background: none', GRADIENT, { 'background-image': GRADIENT }],
    // Another photo goes in the same place.
    ['background: url("a (1).png") center / cover no-repeat red !important', 'url("/b.png")', { background: 'url("/b.png") center / cover no-repeat red !important' }],
    ['background-image: url(a.png); background-size: contain', 'url("/b.png")', { 'background-image': 'url("/b.png")' }],
    // A gradient does not need one.
    ['background-image: url(a.png); background-size: contain', GRADIENT, { 'background-image': GRADIENT, 'background-size': null }],
    ['background: radial-gradient(red, blue)', GRADIENT, { background: GRADIENT }],
    ['background: radial-gradient(red, blue)', 'url("/b.png")', { background: 'url("/b.png")', ...PLACED }],
  ])('puts in { %s } the image %s', (css, value, expected) => {
    expect(backgroundImage.write(value, rule(css), page)).toEqual(expected)
  })

  it('does not cut a gradient in tiles', () => {
    const sized = { ...page, isSized: true }
    expect(backgroundImage.write(GRADIENT, rule('color: red'), sized)).toEqual({ 'background-image': GRADIENT, 'background-size': 'auto' })
    expect(backgroundImage.write(GRADIENT, rule('background-image: url(a.png); background-size: cover; background-position: center'), sized))
      .toEqual({ 'background-image': GRADIENT, 'background-size': 'auto', 'background-position': null })
    // One that is already a pattern stays so.
    expect(backgroundImage.write(GRADIENT, rule('background-image: linear-gradient(red, red); background-size: 9px'), sized)).toEqual({ 'background-image': GRADIENT })
  })

  it('reads and removes the image of a background', () => {
    expect(backgroundImage.read(rule('background: url(a.png) center / cover red'), page)).toBe('url(a.png)')
    expect(backgroundImage.read(rule('background: red'), page)).toBeUndefined()
    const layers = 'linear-gradient(red, blue), url(a.png)'
    expect(backgroundImage.read(rule(`background: ${layers}`), page)).toBe(layers)
    expect(backgroundImage.remove(rule('background: url(a.png) center / cover red; background-repeat: no-repeat'), page)).toEqual({ background: 'red', 'background-repeat': null })
    expect(backgroundImage.remove(rule('background: red'), page)).toEqual({})
    expect(aroundImage('background-size').write('auto', rule('background: url(a.png)'), page)).toEqual({ 'background-size': 'auto', 'background-repeat': 'repeat' })
  })
})
