import { expect, it } from 'vitest'
import { extendToRichText, scopeCss } from '../src/index.js'

it.each([
  ['.a .b', '.a .b[data-c-x-y]'],
  ['.a:hover::before', '.a[data-c-x-y]:hover::before'],
  [':not(.a, .b)', '[data-c-x-y]:not(.a, .b)'],
  // With the space before the mark, it would be of what is inside `.a`.
  ['.a , .b', '.a[data-c-x-y] , .b[data-c-x-y]'],
])('marks the last part of %s', (selector, expected) => {
  expect(scopeCss(`${selector} { top: 0 }`, 'x-y')).toBe(`${expected} { top: 0 }`)
})

it('reaches the tags of a rich text, also with a space before the comma', () => {
  expect(scopeCss('p , b { top: 0 }', 'x-y', ['blocks'])).toBe(`p:is([data-c-x-y], [data-c-x-y='blocks'] *) , b[data-c-x-y] { top: 0 }`)
  expect(extendToRichText('p , b { top: 0 }', 'x-y', ['blocks'], (selector) => `:deep(${selector})`)).toBe(`p , b, :deep(p:is([data-c-x-y='blocks'] *)) { top: 0 }`)
})
