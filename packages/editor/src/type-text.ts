import type { Literal, Prop, Type } from '@onesight/core'

/* Types as they are written, in `props` and in the file of an app. */

/** What comes with an event, or with what was asked for when it is done. */
export const VALUE = '$value'

export function printType(type: Type): string {
  if (type.kind === 'array') return `${printType(type.of)}[]`
  if (type.kind === 'union') return type.values.map((value) => `'${value}'`).join(' | ')
  return type.kind === 'named' ? type.name : type.kind === 'rich' ? (type.holds === 'blocks' ? 'RichBlocks' : 'RichText') : type.kind
}

/** The inverse of `printType`. */
export function parseType(text: string): Type {
  const type = text.trim()
  if (type.endsWith('[]')) return { kind: 'array', of: parseType(type.slice(0, -2)) }
  if (type.startsWith("'")) return { kind: 'union', values: [...type.matchAll(/'([^']*)'/g)].map(([, value]) => value!) }
  if (type === 'string' || type === 'number' || type === 'boolean') return { kind: type }
  if (type === 'RichText' || type === 'RichBlocks') return { kind: 'rich', holds: type === 'RichBlocks' ? 'blocks' : 'rich' }
  return { kind: 'named', name: type }
}

/** One entry of `needs` or of `keeps`, as `card?` and `Card`, or `count` and `number = 0`. */
export function readMember(name: string, text: string): Prop {
  const [, type, start] = /^(.*?)(?:\s*=\s*('[^']*'|-?\d[\d.]*|true|false))?\s*$/.exec(text)!
  const first: Literal | undefined = start === undefined ? undefined : start.startsWith("'") ? start.slice(1, -1) : start === 'true' ? true : start === 'false' ? false : Number(start)
  return { name: name.replace(/\?$/, ''), type: parseType(type!), optional: name.endsWith('?'), ...(first !== undefined && { default: first }) }
}
export const readMembers = (written: Readonly<Record<string, string>> | undefined): Prop[] => Object.entries(written ?? {}).map(([name, text]) => readMember(name, text))

/** The type with the value that it starts with, if it has one. */
export const printStart = (type: Type, start: Literal | undefined): string =>
  `${printType(type)}${start === undefined ? '' : ` = ${typeof start === 'string' ? `'${start.replaceAll("'", '’')}'` : String(start)}`}`
