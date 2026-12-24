export type Path = readonly [string, ...string[]]

export interface Condition {
  readonly negated: boolean
  readonly path: Path
}

export type EventArgument =
  | { readonly kind: 'path'; readonly path: Path }
  | { readonly kind: 'value' }
  | { readonly kind: 'checked' }

export interface Handler {
  readonly event: string
  readonly argument?: EventArgument
}

export interface Loop {
  readonly variable: string
  readonly path: Path
}

const PATH = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/
const CAMEL_CASE = /^[a-z][A-Za-z0-9]*$/

export function isCamelCase(name: string): boolean {
  return CAMEL_CASE.test(name)
}

export function parsePath(source: string): Path | undefined {
  const text = source.trim()
  return PATH.test(text) ? (text.split('.') as unknown as Path) : undefined
}

export function parseCondition(source: string): Condition | undefined {
  const text = source.trim()
  const negated = text.startsWith('!')
  const path = parsePath(negated ? text.slice(1) : text)
  return path && { negated, path }
}

export function parseLoop(source: string): Loop | undefined {
  const match = /^\s*(\S+)\s+of\s+(\S+)\s*$/.exec(source)
  const path = match && parsePath(match[2]!)
  return path && isCamelCase(match[1]!) ? { variable: match[1]!, path } : undefined
}

export function parseHandler(source: string): Handler | undefined {
  const match = /^\s*([A-Za-z0-9]+)\(([^()]*)\)\s*$/.exec(source)
  if (!match || !isCamelCase(match[1]!)) return undefined
  const event = match[1]!
  const argument = match[2]!.trim()
  if (argument === '') return { event }
  if (argument === '$value') return { event, argument: { kind: 'value' } }
  if (argument === '$checked') return { event, argument: { kind: 'checked' } }
  const path = parsePath(argument)
  return path && { event, argument: { kind: 'path', path } }
}

export function printPath(path: Path): string {
  return path.join('.')
}

export function printCondition(condition: Condition): string {
  return (condition.negated ? '!' : '') + printPath(condition.path)
}
