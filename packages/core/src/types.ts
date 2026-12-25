import type { Span } from './ast.js'
import { FormatError } from './diagnostics.js'
import type { Path } from './expression.js'
import { isCamelCase } from './expression.js'
import type { RichKind } from './rich-text.js'
import { richTextProblem } from './rich-text.js'

export type Type =
  | { readonly kind: 'string' }
  | { readonly kind: 'number' }
  | { readonly kind: 'boolean' }
  /** A string with limited markup: inside a line, or with blocks. */
  | { readonly kind: 'rich'; readonly holds: RichKind }
  | { readonly kind: 'union'; readonly values: readonly string[] }
  | { readonly kind: 'named'; readonly name: string }
  | { readonly kind: 'array'; readonly of: Type }

export type Literal = string | number | boolean

export interface Member {
  readonly type: Type
  readonly optional: boolean
}

export interface Prop extends Member {
  readonly name: string
  readonly default?: Literal
}

export type Members = ReadonlyMap<string, Member>
export type TypeTable = ReadonlyMap<string, Members>

/** Names of the types of strings with markup. */
export const RICH_TYPES: Readonly<Record<RichKind, string>> = { rich: 'RichText', blocks: 'RichBlocks' }
export const STRING: Type = { kind: 'string' }
export const NUMBER: Type = { kind: 'number' }
export const BOOLEAN: Type = { kind: 'boolean' }

/** Parses the value of a `props` attribute. Throws `FormatError`. */
export function parseProps(source: string): readonly Prop[] {
  const scanner = new Scanner(source, 'invalid-props')
  const props: Prop[] = []
  while (!scanner.done()) {
    const name = scanner.identifier('a prop name')
    if (!isCamelCase(name)) scanner.fail(`Prop "${name}" must be camelCase.`)
    if (props.some((prop) => prop.name === name)) scanner.fail(`Prop "${name}" is repeated.`)
    const optional = scanner.take('?')
    scanner.expect(':')
    const type = scanner.type()
    if (scanner.take('=')) {
      if (optional) scanner.fail(`Prop "${name}" has a default, so it must not be marked "?".`)
      const value = scanner.literal()
      if (type.kind === 'named' || type.kind === 'array' || !matchesType(value, type, new Map())) {
        scanner.fail(`The default of "${name}" is not a ${printType(type)}.`)
      }
      props.push({ name, type, optional, default: value })
    } else {
      props.push({ name, type, optional })
    }
    if (!scanner.take(';') && !scanner.done()) scanner.fail('Expected ";" between props.')
  }
  return props
}

/** Parses `types.ts`: exported interfaces only. Throws `FormatError`. */
export function parseTypes(source: string): TypeTable {
  const { table } = scanInterfaces(source)
  for (const [name, members] of table) {
    for (const [member, { type }] of members) {
      const unknown = unknownType(type, table)
      if (unknown) throw new FormatError('unknown-type', `${name}.${member} uses "${unknown}", which is not declared.`)
    }
  }
  return table
}

/** Where each interface of `types.ts` is. Throws `FormatError`. */
export function interfaceSpans(source: string): ReadonlyMap<string, Span> {
  return scanInterfaces(source).spans
}

function scanInterfaces(source: string): { table: Map<string, Members>; spans: Map<string, Span> } {
  const scanner = new Scanner(source, 'invalid-types')
  const table = new Map<string, Members>()
  const spans = new Map<string, Span>()
  while (!scanner.done()) {
    if (scanner.take(';')) continue
    const start = scanner.offset()
    if (scanner.identifier('"export interface"') !== 'export' || scanner.identifier('"interface"') !== 'interface') {
      scanner.fail('Only "export interface" declarations are allowed.')
    }
    const name = scanner.identifier('an interface name')
    if (table.has(name)) scanner.fail(`Interface "${name}" is repeated.`)
    if (PRIMITIVES.has(name)) scanner.fail(`"${name}" is a built-in type.`)
    scanner.expect('{')
    const members = new Map<string, Member>()
    while (!scanner.take('}')) {
      const member = scanner.identifier('a member name')
      if (members.has(member)) scanner.fail(`Member "${member}" is repeated.`)
      const optional = scanner.take('?')
      scanner.expect(':')
      members.set(member, { type: scanner.type(), optional })
      if (!scanner.take(';') && !scanner.take(',') && !scanner.sawLineBreak() && !scanner.peek('}')) {
        scanner.fail('Expected ";" or a line break between members.')
      }
    }
    table.set(name, members)
    spans.set(name, { start, end: scanner.offset() })
  }
  return { table, spans }
}

/** The name of a type that is referenced but not declared, if any. */
export function unknownType(type: Type, types: TypeTable): string | undefined {
  if (type.kind === 'array') return unknownType(type.of, types)
  return type.kind === 'named' && !types.has(type.name) ? type.name : undefined
}

/** Type of a path. `optional` is true when any step of it may be missing. */
export function resolvePath(path: Path, scope: Members, types: TypeTable): Member | undefined {
  let current = scope.get(path[0])
  for (const name of path.slice(1)) {
    if (!current) return undefined
    const next = memberOf(current.type, name, types)
    current = next && { type: next.type, optional: next.optional || current.optional }
  }
  return current
}

function memberOf(type: Type, name: string, types: TypeTable): Member | undefined {
  if (type.kind === 'named') return types.get(type.name)?.get(name)
  const hasLength = type.kind === 'array' || type.kind === 'string' || type.kind === 'union'
  return name === 'length' && hasLength ? { type: NUMBER, optional: false } : undefined
}

export function isAssignable(from: Type, to: Type): boolean {
  if (from.kind === 'union') {
    return to.kind === 'string' || (to.kind === 'union' && from.values.every((value) => to.values.includes(value)))
  }
  if (from.kind === 'array') return to.kind === 'array' && isAssignable(from.of, to.of)
  if (from.kind === 'named') return to.kind === 'named' && from.name === to.name
  if (from.kind === 'rich') return to.kind === 'rich' && from.holds === to.holds
  return from.kind === to.kind
}

/** Whether a JSON value satisfies a type exactly: no missing and no unknown members. */
export function matchesType(value: unknown, type: Type, types: TypeTable): boolean {
  switch (type.kind) {
    case 'union':
      return typeof value === 'string' && type.values.includes(value)
    case 'array':
      return Array.isArray(value) && value.every((item) => matchesType(item, type.of, types))
    case 'named': {
      const members = types.get(type.name)
      if (!members || !isRecord(value)) return false
      return (
        Object.keys(value).every((key) => members.has(key)) &&
        [...members].every(([key, member]) =>
          Object.hasOwn(value, key) ? matchesType(value[key], member.type, types) : member.optional,
        )
      )
    }
    case 'rich':
      return typeof value === 'string' && richTextProblem(value, type.holds) === undefined
    default:
      return typeof value === type.kind
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function printType(type: Type): string {
  switch (type.kind) {
    case 'union':
      return type.values.map(printString).join(' | ')
    case 'named':
      return type.name
    case 'array':
      return `${printType(type.of)}[]`
    case 'rich':
      return RICH_TYPES[type.holds]
    default:
      return type.kind
  }
}

/** A prop as it is written in `props`. */
export function printProp({ name, type, optional, default: value }: Prop): string {
  const suffix = value === undefined ? '' : ` = ${typeof value === 'string' ? printString(value) : value}`
  return `${name}${optional ? '?' : ''}: ${printType(type)}${suffix}`
}

function printString(value: string): string {
  return value.includes("'") ? `"${value}"` : `'${value}'`
}

const PRIMITIVES: ReadonlyMap<string, Type> = new Map<string, Type>([
  ['string', STRING], ['number', NUMBER], ['boolean', BOOLEAN], 
  [RICH_TYPES.rich, { kind: 'rich', holds: 'rich' }], [RICH_TYPES.blocks, { kind: 'rich', holds: 'blocks' }],
])

/** Scanner shared by `props` and `types.ts`, which use the same type syntax. */
class Scanner {
  private position = 0
  private lineBreak = false

  constructor(private readonly source: string, private readonly code: string) {}

  fail(message: string): never {
    throw new FormatError(this.code, message, { start: this.position, end: this.position })
  }

  /** Position after the last token taken, or of the next one after `done`. */
  offset(): number {
    return this.position
  }

  done(): boolean {
    this.skip()
    return this.position >= this.source.length
  }

  /** Whether a line break came before the next token. */
  sawLineBreak(): boolean {
    this.skip()
    return this.lineBreak
  }

  peek(token: string): boolean {
    this.skip()
    return this.source.startsWith(token, this.position)
  }

  take(token: string): boolean {
    if (!this.peek(token)) return false
    this.advance(token.length)
    return true
  }

  expect(token: string): void {
    if (!this.take(token)) this.fail(`Expected "${token}".`)
  }

  identifier(expected: string): string {
    return this.match(/[A-Za-z_][A-Za-z0-9_]*/y) ?? this.fail(`Expected ${expected}.`)
  }

  type(): Type {
    this.take('|')
    const first = this.string()
    if (first !== undefined) {
      const values = [first]
      while (this.take('|')) values.push(this.string() ?? this.fail('A union only holds strings.'))
      if (new Set(values).size !== values.length) this.fail('A union value is repeated.')
      return { kind: 'union', values }
    }
    const name = this.identifier('a type')
    let type: Type = PRIMITIVES.get(name) ?? { kind: 'named', name }
    while (this.take('[')) {
      this.expect(']')
      type = { kind: 'array', of: type }
    }
    return type
  }

  literal(): Literal {
    const text = this.string()
    if (text !== undefined) return text
    const number = this.match(/-?[0-9]+(?:\.[0-9]+)?/y)
    if (number !== undefined) return Number(number)
    const word = this.match(/(?:true|false)\b/y)
    return word === undefined ? this.fail('Expected a string, a number, true or false.') : word === 'true'
  }

  private string(): string | undefined {
    return this.match(/'[^'\\\r\n]*'|"[^"\\\r\n]*"/y)?.slice(1, -1)
  }

  private match(pattern: RegExp): string | undefined {
    this.skip()
    pattern.lastIndex = this.position
    const text = pattern.exec(this.source)?.[0]
    if (text !== undefined) this.advance(text.length)
    return text
  }

  private advance(length: number): void {
    this.position += length
    this.lineBreak = false
  }

  private skip(): void {
    const space = /(?:\s|\/\/[^\r\n]*|\/\*[^]*?\*\/)+/y
    space.lastIndex = this.position
    const text = space.exec(this.source)?.[0]
    if (text === undefined) return
    this.position += text.length
    this.lineBreak ||= /[\r\n]/.test(text)
  }
}
