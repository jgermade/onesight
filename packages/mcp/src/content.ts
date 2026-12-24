import { readFile, readdir } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { DataPath, ListChange, ProjectContent } from '@onesight/core'
import { changedList } from '@onesight/core'
import { isNode, isScalar, isSeq, parse, parseDocument } from 'yaml'
import { loadSettings, within } from './settings.js'

export type Scalar = string | number | boolean

/** The texts of the site, which its own code also reads. */
export interface Content {
  /** `undefined` if the settings do not say where they are. */
  readonly data: ProjectContent | undefined
  /** Text and real path of each file, by language and path. */
  readonly files: Readonly<Record<string, ReadonlyMap<string, { readonly path: string; readonly text: string }>>>
  readonly problems: readonly string[]
  /** Directories with these files. */
  readonly watched: readonly string[]
}

/** The files are read on every call, and parsed only when they change. */
const parsed = new Map<string, { readonly text: string; readonly data: unknown }>()

export async function loadContent(directory: string): Promise<Content> {
  const { settings, root, locate } = await loadSettings(directory)
  if (!settings.content) return { data: undefined, files: {}, problems: [], watched: [] }
  const { path, languages } = settings.content
  const problems: string[] = []
  const watched = new Set<string>()
  const files: Record<string, Map<string, { path: string; text: string }>> = {}
  const data: Record<string, Record<string, unknown>> = {}
  for (const language of new Set(languages)) {
    const texts = (files[language] = new Map())
    const values: Record<string, unknown> = (data[language] = {})
    const base = await locate(path.replace('{language}', language))
    if ('problem' in base) {
      problems.push(base.problem)
      continue
    }
    watched.add(base.path)
    for (const entry of await readdir(base.path, { recursive: true, withFileTypes: true }).catch(() => [])) {
      const file = relative(base.path, join(entry.parentPath, entry.name)).split(sep).join('/')
      if (/(?:^|\/)(?:\.|node_modules\/)/.test(file) || !['.yml', '.yaml'].includes(extname(file))) continue
      const found = await within(root, join(base.path, file))
      const text = found === undefined ? undefined : await readFile(found, 'utf8').catch(() => undefined)
      if (found === undefined || text === undefined) continue
      watched.add(entry.parentPath)
      texts.set(file, { path: found, text })
      try {
        const known = parsed.get(found)
        const value = known?.text === text ? known.data : read(text)
        parsed.set(found, { text, data: value })
        values[file] = value
      } catch (error) {
        problems.push(`${relative(root, found).split(sep).join('/')}: ${(error as Error).message.split('\n')[0]}`)
      }
    }
  }
  return { data: { languages: Object.keys(files), files: data }, files, problems, watched: [...watched] }
}

const read = (text: string): unknown => parse(text, { merge: true, logLevel: 'error' })

/** Why a text cannot be changed. */
export class TextError extends Error {}

/**
 * Replaces one value of a YAML file and nothing else: printing the whole file again would
 * also change quotes, indentation and line breaks that somebody chose.
 */
export function replaceValue(source: string, key: DataPath, value: Scalar): string {
  const node = parseDocument(source, { merge: true, logLevel: 'error' }).getIn(key, true)
  if (!isScalar(node) || !node.range) throw new TextError(`"${key.join('.')}" is not one value written in this file.`)
  const [start, end] = node.range
  const expected = withValue(read(source), key, value)
  for (const text of candidates(value, node.type, source.slice(start, end))) {
    const result = source.slice(0, start) + text + source.slice(end)
    try {
      // Also with YAML 1.1, which other tools use, and where "no" and "12:30" are not texts.
      if (isDeepStrictEqual(read(result), expected) && (text !== value || parse(text, { version: '1.1' }) === value)) return result
    } catch {
      // It needs another way to write it.
    }
  }
  throw new TextError(`"${key.join('.')}" cannot be changed without changing something else in this file.`)
}

/** Changes one item of a list of a YAML file, with its lines as they are written. */
export function replaceItem(source: string, key: DataPath, change: ListChange): string {
  const name = key.join('.')
  const node = parseDocument(source, { merge: true, logLevel: 'error' }).getIn(key, true)
  if (!isSeq(node) || node.flow) throw new TextError(`"${name}" is not a list with one item per line in this file.`)
  if (change.kind === 'remove' && node.items.length === 1) throw new TextError(`"${name}" cannot be left without items.`)
  const data = read(source)
  const list = key.reduce<unknown>((value, step) => (value as Record<string, unknown>)[step], data) as unknown[]
  const changed = changedList(list, change)
  const isWritten = (item: unknown): boolean => isNode(item) && item.range != null
  if (!node.items.every(isWritten)) throw new TextError(`"${name}" cannot be changed here.`)
  const ranges = node.items.map((item) => (isNode(item) ? item.range! : [0, 0]))
  const starts = ranges.map(([start]) => source.lastIndexOf('\n', source.lastIndexOf('-', start! - 1)) + 1)
  const last = ranges.at(-1)![1]!
  // The range of a block of text includes the end of its last line.
  const lineEnd = source[last - 1] === '\n' ? last : source.indexOf('\n', last) + 1 || source.length
  const isOpen = source[lineEnd - 1] !== '\n'
  const items = starts.map((start, index) => source.slice(start, starts[index + 1] ?? lineEnd) + (isOpen && index === starts.length - 1 ? '\n' : ''))
  const [item] = items.splice(change.index, 1)
  if (change.kind === 'move') items.splice(change.to, 0, item!)
  else if (change.kind === 'duplicate') items.splice(change.index, 0, item!, item!)
  let result = source.slice(0, starts[0]) + (isOpen ? items.join('').slice(0, -1) : items.join('')) + source.slice(lineEnd)
  const expected = withValue(data, key, changed)
  try {
    if (change.kind === 'duplicate') {
      const [before, copy] = [list[change.index], changed[change.index + 1]] as Record<string, Scalar>[]
      if (before !== copy) result = replaceValue(result, [...key, String(change.index + 1), 'id'], copy!['id']!)
    }
    if (isDeepStrictEqual(read(result), expected)) return result
  } catch {
    // It is written in a way that is not known here.
  }
  throw new TextError(`"${name}" cannot be changed without changing something else in this file.`)
}

/** Ways to write a value, starting with the one that it had. */
function candidates(value: Scalar, type: string | null | undefined, before: string): string[] {
  if (typeof value !== 'string') return [String(value)]
  const single = `'${value.replaceAll("'", "''")}'`
  const double = JSON.stringify(value)
  if (type === 'BLOCK_LITERAL') {
    const indent = /\n( +)\S/.exec(before)?.[1] ?? '  '
    const lines = value.replace(/\n$/, '').split('\n').map((line) => (line === '' ? '' : indent + line)).join('\n')
    return [`|${value.endsWith('\n') ? '' : '-'}\n${lines}${before.endsWith('\n') ? '\n' : ''}`, double]
  }
  // The range of a block includes the end of its last line.
  if (type === 'BLOCK_FOLDED') return [double + (before.endsWith('\n') ? '\n' : '')]
  if (type === 'QUOTE_DOUBLE') return [double]
  return type === 'QUOTE_SINGLE' ? [single, double] : [value, single, double]
}

/** A copy with another value at a path that exists. */
export function withValue(data: unknown, [name, ...rest]: DataPath, value: unknown): unknown {
  if (name === undefined) return value
  const copy = (Array.isArray(data) ? [...data] : { ...(data as object) }) as Record<string, unknown>
  copy[name] = withValue(copy[name], rest, value)
  return copy
}
