import { describe, expect, it } from 'vitest'
import { parseProps, parseTypes, printType } from '../src/index.js'

describe('parseProps', () => {
  it('reads names, types, defaults and optional marks', () => {
    const props = parseProps("a: string; b?: User[]; c: 'x;y' | 'z' = 'x;y'; d: number = -1.5; e: boolean = false;")
    expect(props.map(({ name, type, optional, default: value }) => [name, printType(type), optional, value])).toEqual([
      ['a', 'string', false, undefined],
      ['b', 'User[]', true, undefined],
      ['c', "'x;y' | 'z'", false, 'x;y'],
      ['d', 'number', false, -1.5],
      ['e', 'boolean', false, false],
    ])
  })

  it('accepts no props', () => expect(parseProps(' ')).toEqual([]))

  it.each([
    'a', 'a:', 'a: string b: string', 'a: string; a: number', 'user-name: string', 'Name: string',
    "a: 'x' = 'y'", 'a: number = true', 'a?: string = \'x\'', 'a: User = 1', 'a: string[] = 1', "a: 'x' | number",
    "a: 'x' | 'x'", 'a: Map<string>',
  ])('rejects %s', (source) => {
    expect(() => parseProps(source)).toThrow()
  })
})

describe('parseTypes', () => {
  it('reads interfaces in the usual TypeScript styles', () => {
    const types = parseTypes(`
      // People
      export interface User { id: string; tags?: string[], team: Team }
      /* Teams */
      export interface Team {
        name: string
        size: "s" | 'm'
        lead?: User
      }`)
    expect([...types.keys()]).toEqual(['User', 'Team'])
    expect(types.get('User')!.get('tags')!.optional).toBe(true)
    expect(printType(types.get('Team')!.get('size')!.type)).toBe("'s' | 'm'")
  })

  it.each([
    'interface A { a: string }', 'export type A = string', 'export interface A extends B { a: string }',
    'export interface A { a: string b: string }', 'export interface A { a: B }', 'export interface A { a(): string }',
    'export interface A { a: string', 'export interface A {} export interface A {}', 'export interface string {}',
  ])('rejects %s', (source) => {
    expect(() => parseTypes(source)).toThrow()
  })
})
