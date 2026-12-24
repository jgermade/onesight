import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { replaceValue } from '../src/content.js'

const SOURCE = `# Hero
title: Hola   # visible
single: 'a: b'
double: "x\\ty"
number: 20
list:
- label: Uno
  value: '4'
-   label: Dos
literal: |
  one
  two
folded: >-
  one
  two
shared: &name Ada
again: *name
flow: { a: x, b: y }
last: fin`

const lines = (text: string): string[] => text.split('\n')

describe('replaceValue', () => {
  it.each([
    ['title', 'Adiós', 'title: Adiós   # visible'],
    ['title', 'a: b # c', "title: 'a: b # c'   # visible"],
    ['title', "it's: 1", "title: 'it''s: 1'   # visible"],
    ['title', '', "title: ''   # visible"],
    ['title', 'no', "title: 'no'   # visible"],
    ['title', '20', "title: '20'   # visible"],
    ['title', '2026-01-01', "title: '2026-01-01'   # visible"],
    ['title', '- x', "title: '- x'   # visible"],
    ['title', 'a <em>b</em> & «c»', 'title: a <em>b</em> & «c»   # visible'],
    ['title', 'a\nb', 'title: "a\\nb"   # visible'],
    ['single', 'c', "single: 'c'"],
    ['double', 'say "hi"', 'double: "say \\"hi\\""'],
    ['number', 21, 'number: 21'],
    ['list.0.value', '5', "  value: '5'"],
    ['list.1.label', 'Tres', '-   label: Tres'],
    ['literal', 'one\nthree\n', '  three'],
    ['flow.a', 'p, q', "flow: { a: 'p, q', b: y }"],
    ['last', 'end', 'last: end'],
  ])('changes only the line of %s to %j', (key, value, line) => {
    const result = replaceValue(SOURCE, key.split('.'), value)
    const [before, after] = [lines(SOURCE), lines(result)]
    expect(after).toHaveLength(before.length)
    expect(after.filter((text, index) => text !== before[index])).toEqual([line])
  })

  it('writes a folded text in one line, and keeps the rest', () => {
    expect(replaceValue(SOURCE, ['folded'], 'three')).toBe(SOURCE.replace('>-\n  one\n  two', '"three"'))
  })

  it('refuses what would change something else', () => {
    expect(() => replaceValue(SOURCE, ['shared'], 'Eva')).toThrow('something else')
    expect(() => replaceValue(SOURCE, ['again'], 'Eva')).toThrow('not one value')
    expect(() => replaceValue(SOURCE, ['list'], 'Eva')).toThrow('not one value')
  })

  it('keeps Windows line ends', () => {
    const result = replaceValue('a: 1\r\nb: x\r\nc: y\r\n', ['b'], 'z')
    expect(result).toBe('a: 1\r\nb: z\r\nc: y\r\n')
    expect(parse(result)).toEqual({ a: 1, b: 'z', c: 'y' })
  })
})
