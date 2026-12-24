import { readFile, readdir } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { DataPath, ProjectContent } from '@onesight/core'
import { isScalar, parse, parseDocument } from 'yaml'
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
