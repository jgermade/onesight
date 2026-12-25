import { expect, it } from 'vitest'
import { componentName, startOf } from '../../packages/editor/src/names.js'

it.each([['Hero', 'site-hero'], ['Our team', 'our-team'], ['price-card', 'price-card'], ['PriceCard', 'price-card'], ['  Menú 2 ', 'menu-2'], ['3 tips', 'site-tips'], ['¡!', '']])('names "%s"', (typed, name) => {
  expect(componentName(typed)).toBe(name)
})

it('starts from the element that the name tells', () => {
  expect(startOf('site-header')).toBe('<header class="header"></header>')
  expect(startOf('home-page')).toBe('<main class="page"></main>')
  expect(startOf('price-tag')).toBe('<div class="tag"></div>')
})
