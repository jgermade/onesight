import { isRecord } from './types.js'
import type { ProjectSource } from './validate.js'

/** Texts that live outside the components, as data: this package cannot read their files. */
export interface ProjectContent {
  /** The first one is shown when none is asked for. */
  readonly languages: readonly string[]
  /** By language and by path of the file, which is the same in every language. */
  readonly files: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/** A value in a content file: `{ "$content": "components/Hero.yml#buttons.contact" }`. */
export interface ContentReference {
  readonly file: string
  readonly key: readonly string[]
}

/** Where a value inside the props of a fixture comes from. */
export type ValueSource =
  | ({ readonly kind: 'content' } & ContentReference)
  | { readonly kind: 'fixture'; readonly path: DataPath }

/** Names of members and indexes of lists, from the outside in. */
export type DataPath = readonly string[]

export class ContentError extends Error {
  override readonly name = 'ContentError'
}

const REFERENCE = '$content'

function referenceOf(value: unknown): ContentReference | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, REFERENCE)) return undefined
  const address = value[REFERENCE]
  if (typeof address !== 'string' || Object.keys(value).length > 1) {
    throw new ContentError(`"${REFERENCE}" is the only member and has a text like "file.yml#some.key".`)
  }
  const [file, key] = address.split(/#(.*)/s)
  return { file: file!, key: key ? key.split('.') : [] }
}

/** Whether a value has references, however deep. */
export function hasContent(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasContent)
  return isRecord(value) && (Object.hasOwn(value, REFERENCE) || Object.values(value).some(hasContent))
}

/** The value with each reference replaced by what it refers to. Throws `ContentError`. */
export function resolveContent(value: unknown, content: ProjectContent | undefined, language: string | undefined): unknown {
  const reference = referenceOf(value)
  if (reference) return readContent(reference, content, language)
  if (Array.isArray(value)) return value.map((item) => resolveContent(item, content, language))
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, resolveContent(item, content, language)]))
}

export function readContent({ file, key }: ContentReference, content: ProjectContent | undefined, language: string | undefined): unknown {
  if (!content || language === undefined) throw new ContentError('The project has no "content" in onesight.json.')
  const files = content.files[language] ?? {}
  if (!Object.hasOwn(files, file)) throw new ContentError(`There is no content file "${file}", or it cannot be read.`)
  const found = memberAt(files[file], key)
  if (found === undefined || found === null) throw new ContentError(`There is no "${key.join('.')}" in "${file}".`)
  return found
}

function memberAt(value: unknown, path: DataPath): unknown {
  return path.reduce<unknown>((current, name) =>
    typeof current === 'object' && current !== null && Object.hasOwn(current, name) && !(Array.isArray(current) && name === 'length')
      ? (current as Record<string, unknown>)[name] : undefined, value)
}

/** Where to change the value at a path of some props, as written in the fixtures. */
export function sourceOf(props: unknown, path: DataPath): ValueSource | undefined {
  for (let depth = 0; depth <= path.length; depth++) {
    const reference = referenceOf(memberAt(props, path.slice(0, depth)))
    if (reference) return { kind: 'content', file: reference.file, key: [...reference.key, ...path.slice(depth)] }
  }
  return memberAt(props, path) === undefined ? undefined : { kind: 'fixture', path }
}

/** A change of one item of a list. */
export type ListChange =
  | { readonly kind: 'duplicate' | 'remove'; readonly index: number }
  | { readonly kind: 'move'; readonly index: number; readonly to: number }

/** A copy of a list with a change. The copy of an item with an `id` gets another one. */
export function changedList(list: readonly unknown[], change: ListChange): unknown[] {
  const result = [...list]
  const [item] = result.splice(change.index, 1)
  if (change.kind === 'move') result.splice(change.to, 0, item)
  else if (change.kind === 'duplicate') result.splice(change.index, 0, item, withOwnId(item, list))
  return result
}

function withOwnId(item: unknown, list: readonly unknown[]): unknown {
  if (!isRecord(item) || typeof item['id'] !== 'string') return item
  const taken = new Set(list.map((other) => (isRecord(other) ? other['id'] : undefined)))
  const base = item['id'].replace(/-\d+$/, '')
  let count = 2
  while (taken.has(`${base}-${count}`)) count++
  return { ...item, id: `${base}-${count}` }
}

export interface Fixture {
  readonly props: Readonly<Record<string, unknown>>
  readonly slots?: Readonly<Record<string, string>>
}

/** The cases of a component as written, with references. The project has to be valid. */
export function readFixtures(project: ProjectSource, component: string): Record<string, Fixture> {
  return JSON.parse(project.components[component]!.fixtures) as Record<string, Fixture>
}

/** A case ready to render, in a language. The project has to be valid. */
export function resolveFixture(project: ProjectSource, fixture: Fixture, language = project.content?.languages[0]): Fixture {
  return { ...fixture, props: resolveContent(fixture.props, project.content, language) as Fixture['props'] }
}
