import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { replaceItem, replaceValue } from '../src/content.js'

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

describe('replaceItem', () => {
  const LIST = "# Who\nlist:\n  # first\n  - id: a\n    text: >-\n      long\n      text\n  - id: b # note\n    text: 'x'\n\n  - id: c\n    text: y\nother: 1\n"

  it('copies the lines of an item, with its own id', () => {
    expect(replaceItem(LIST, ['list'], { kind: 'duplicate', index: 1 }))
      .toBe(LIST.replace("  - id: c", "  - id: b-2 # note\n    text: 'x'\n\n  - id: c"))
  })
  it('moves and removes items, and keeps the rest', () => {
    const moved = replaceItem(LIST, ['list'], { kind: 'move', index: 2, to: 0 })
    expect(moved).toContain("  # first\n  - id: c\n    text: y\n  - id: a\n")
    expect(moved.endsWith("other: 1\n")).toBe(true)
    expect(replaceItem(LIST, ['list'], { kind: 'remove', index: 2 })).toBe(LIST.replace('  - id: c\n    text: y\n', ''))
  })
  it.each([['a:\n- x\n- y'], ['a:\n- x\n- y\n'], ['a:\r\n  - x\r\n  - y\r\n'], ['b: 1\na:\n- |\n  x\n- |\n  y\nc: 2\n']])('works with %j', (source) => {
    const once = replaceItem(source, ['a'], { kind: 'move', index: 0, to: 1 })
    expect(replaceItem(once, ['a'], { kind: 'move', index: 1, to: 0 })).toBe(source)
  })
  it('refuses what it cannot write', () => {
    expect(() => replaceItem('a: [x, y]\n', ['a'], { kind: 'remove', index: 0 })).toThrow('one item per line')
    expect(() => replaceItem('a:\n- x\n', ['a'], { kind: 'remove', index: 0 })).toThrow('without items')
    expect(() => replaceItem('a:\n- &one\n  b: 1\n- *one\n', ['a'], { kind: 'move', index: 1, to: 0 })).toThrow('something else')
  })
})
