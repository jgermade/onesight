import { describe, expect, it } from 'vitest'
import { changeOf, lengthOf, partsFor, pixelsOf, snapTo, splitValue, tokensFor, valueOf, valuesIn } from '../../packages/editor/src/box-values.js'

const rule = (css: string): Map<string, string> =>
  new Map(css.split(';').filter(Boolean).map((line) => line.split(':').map((text) => text.trim()) as [string, string]))
const none = { shift: false, ctrl: false }

describe('the values of a box', () => {
  it('chooses the parts by the keys', () => {
    expect(partsFor('radius', 1, none)).toEqual([0, 1, 2, 3])
    expect(partsFor('radius', 1, { shift: true, ctrl: false })).toEqual([1])
    expect(partsFor('radius', 1, { shift: true, ctrl: true })).toEqual([1, 3])
    expect(partsFor('padding', 0, none)).toEqual([0])
    expect(partsFor('padding', 0, { shift: false, ctrl: true })).toEqual([0, 2])
    expect(partsFor('padding', 0, { shift: true, ctrl: false })).toEqual([0, 1, 2, 3])
    expect(partsFor('gap', 1, none)).toEqual([0, 1])
    expect(partsFor('gap', 1, { shift: true, ctrl: false })).toEqual([1])
  })

  it('keeps numbers and percentages', () => {
    const bases = { root: 16, own: 20, around: 400 }
    expect(partsFor('width', 0, { shift: false, ctrl: true })).toEqual([0])
    expect(changeOf('width', rule('width: 50%'), [0], '25%')).toEqual({ width: '25%' })
    expect(valueOf('width', 100, '50%', bases)).toBe('25%')
    expect(valueOf('width', 100, 'min(100%, 9px)', bases)).toBe('100px')
    expect(valueOf('height', 100, '50%', bases)).toBe('100px')
    expect(valueOf('line-height', 25, undefined, bases)).toBe('1.25')
    expect(valueOf('line-height', 25, 'normal', bases)).toBe('1.25')
    expect(valueOf('line-height', 25, '20px', bases)).toBe('25px')
    expect(valueOf('font-size', 24, '1rem', bases)).toBe('1.5rem')
  })

  it('reads shorthands, pairs and parts in order', () => {
    expect(splitValue('calc(1px + (2px * 3)) var(--a, 4px) 0')).toEqual(['calc(1px + (2px * 3))', 'var(--a, 4px)', '0'])
    expect(valuesIn('padding', rule('padding: 1px 2px; padding-left: 3px'))).toEqual(['1px', '2px', '1px', '3px'])
    expect(valuesIn('padding', rule('padding-inline: 1px 2px'))).toEqual([undefined, '2px', undefined, '1px'])
    expect(valuesIn('gap', rule('gap: 1px 2px'))).toEqual(['1px', '2px'])
  })

  it.each([
    ['padding', 'padding: 8px 16px', [0], { padding: '4px 16px 8px' }],
    ['padding', 'padding: 8px 16px', [0, 2], { padding: '4px 16px' }],
    ['padding', 'padding: 8px 16px !important', [0, 1, 2, 3], { padding: '4px !important' }],
    ['padding', 'padding: 8px; padding-left: 0', [1], { padding: '8px 4px 8px 0', 'padding-left': null }],
    ['padding', 'color: red', [3], { 'padding-left': '4px' }],
    ['padding', 'padding-inline: 8px', [3], { 'padding-left': '4px', 'padding-right': '8px', 'padding-inline': null }],
    ['padding', 'padding-inline: 8px', [0], { 'padding-top': '4px' }],
    ['radius', '', [0, 1, 2, 3], { 'border-radius': '4px' }],
    ['radius', 'border-radius: 8px', [1], { 'border-radius': '8px 4px 8px 8px' }],
    ['gap', 'gap: 8px', [1], { gap: '8px 4px' }],
    ['gap', 'row-gap: 8px', [0, 1], { gap: '4px', 'row-gap': null }],
  ] as const)('changes %s of { %s } in %j', (kind, css, parts, expected) => {
    expect(changeOf(kind, rule(css), parts, '4px')).toEqual(expected)
  })

  it('keeps the unit, and finds the tokens for each thing', () => {
    const sizes = { root: 16, own: 20 }
    expect(lengthOf(12.4, '1rem', sizes)).toBe('0.75rem')
    expect(lengthOf(10, '2em', sizes)).toBe('0.5em')
    expect(lengthOf(10, 'var(--x)', sizes)).toBe('10px')
    expect(lengthOf(0.2, '1rem', sizes)).toBe('0')
    expect([pixelsOf('0', sizes), pixelsOf('1.5rem', sizes), pixelsOf('50%', sizes)]).toEqual([0, 24, undefined])
    const css = ':root { --radius: 10px; --radius-sm: 6px; --space-1: 0.25rem; --max-width: 12px; --c-rose: red }'
    expect(tokensFor('radius', css, sizes)).toEqual([{ reference: 'var(--radius)', pixels: 10 }, { reference: 'var(--radius-sm)', pixels: 6 }])
    expect(tokensFor('padding', css, sizes)).toEqual([{ reference: 'var(--space-1)', pixels: 4 }])
    expect(snapTo(8.5, tokensFor('radius', css, sizes))?.pixels).toBe(10)
    expect(snapTo(20, tokensFor('radius', css, sizes))).toBeUndefined()
  })
})
