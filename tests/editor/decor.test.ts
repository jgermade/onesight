import { expect, it } from 'vitest'
import { decorations, holderFor, placeInside } from '../../packages/editor/src/decor.js'
import type { Page } from '../../packages/editor/src/settings.js'

const page: Page = { isColor: () => false, isBorderless: false, isSized: false, photo: undefined }
const rule = (css: string): Map<string, string> => new Map(css.split(';').filter(Boolean).map((line) => line.split(':').map((text) => text.trim()) as [string, string]))

it.each([
  ['inset: 0', 'all'], ['top: 0; right: 0; bottom: 0; left: 0', 'all'], ['top: 0; bottom: 0; left: 0', 'left'], ['inset: auto 0 0', 'bottom'],
  ['inset-inline: 0; top: 0px', 'top'], ['right: 0; bottom: 0', 'bottom right'], ['top: 0; right: 4px', undefined], ['left: 0', undefined], ['top: 50%', undefined],
])('reads where { %s } is', (css, place) => {
  expect(placeInside.read(rule(css), page)).toBe(place)
})

it('moves a box, with the size that it needs', () => {
  expect(placeInside.write('bottom', rule('top: 0; bottom: 0; left: 0; width: 4px'), page)).toEqual({ top: null, bottom: '0', left: '0', right: '0', width: null, height: '8px' })
  expect(placeInside.write('all', rule('bottom: 0; left: 0; width: 4px; height: 2px'), page)).toEqual({ bottom: null, left: null, inset: '0', width: null, height: null })
  expect(placeInside.write('top right', rule('inset: 0; width: 4px'), page)).toEqual({ inset: null, top: '0', right: '0', height: '8px' })
})

it('asks the element to hold it only if it does not yet', () => {
  const [bar, , layer, dot] = decorations('red')
  expect(holderFor(bar!, { position: 'static', isolation: 'auto', zIndex: 'auto' })).toEqual({ position: 'relative' })
  expect(holderFor(bar!, { position: 'absolute', isolation: 'auto', zIndex: 'auto' })).toEqual({})
  expect(holderFor(layer!, { position: 'relative', isolation: 'auto', zIndex: 'auto' })).toEqual({ isolation: 'isolate' })
  expect(holderFor(dot!, { position: 'static', isolation: 'auto', zIndex: 'auto' })).toEqual({})
})
