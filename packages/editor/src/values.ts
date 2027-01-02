import type { DataPath, Fixture, ListChange, Node, ProjectContent, ValueSource } from '@onesight/core'
import { changedList, readContent, sourceOf } from '@onesight/core'
import type { Items } from '@onesight/render'
import { placeIn } from '@onesight/render'

/** A value of the example that a node shows, and where to change it. */
export interface ShownValue {
  readonly label: string
  readonly value: string | number
  readonly source: ValueSource
  /** It can be left out, and then its text is empty. */
  readonly isOptional?: boolean
}

function pathsOf(node: Node): DataPath[] {
  if (node.type === 'expression') return [node.condition.path]
  if (node.type !== 'element' || node.name === 'template') return []
  const attributes = node.attributes.flatMap(({ name, value }) =>
    // The value of a variant is not content.
    (value.kind === 'expression' && !value.condition.negated && !name.startsWith('data-') ? [value.condition.path] : []))
  return [...node.children.flatMap((child) => (child.type === 'expression' ? pathsOf(child) : [])), ...attributes]
}

/** The texts and numbers that a node takes from the example. */
export function valuesOf(
  node: Node, items: Items, fixture: Fixture, content: ProjectContent | undefined, language: string | undefined,
  canBeLeftOut: (place: DataPath) => boolean,
): ShownValue[] {
  const values = new Map<string, ShownValue>()
  for (const path of pathsOf(node)) {
    const place = placeIn(path, items)
    const value = valueAt(place, fixture, content, language) ?? missingAt(place, fixture)
    const isOptional = value?.source.kind === 'fixture' && canBeLeftOut(place)
    if (value && (value.value !== '' || isOptional || hasValue(fixture, place))) values.set(value.label, { ...value, isOptional })
  }
  return [...values.values()]
}

/** The text or number at a place of the props of an example. */
export function valueAt(
  place: DataPath, fixture: Fixture, content: ProjectContent | undefined, language: string | undefined,
): ShownValue | undefined {
  const source = sourceOf(fixture.props, place)
  if (!source) return undefined
  const value = source.kind === 'fixture' ? memberAt(fixture.props, place) : tryRead(source, content, language)
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  return { label: labelOf(place), value, source }
}

/** What the example could have there, in something that it has. */
function missingAt(place: DataPath, { props }: Fixture): ShownValue | undefined {
  const holder = memberAt(props, place.slice(0, -1))
  if (holder === null || typeof holder !== 'object' || Array.isArray(holder) || Object.hasOwn(holder, place.at(-1)!)) return undefined
  const source = sourceOf(props, place)
  return source?.kind === 'content' ? undefined : { label: labelOf(place), value: '', source: { kind: 'fixture', path: place } }
}
const hasValue = ({ props }: Fixture, place: DataPath): boolean => memberAt(props, place) !== undefined

/** People count from one. */
const labelOf = (place: DataPath): string => place.map((name) => (/^\d+$/.test(name) ? String(Number(name) + 1) : name)).join(' ')

/** The list that an item is in, and how long it is. */
export function listAt(
  place: DataPath, fixture: Fixture, content: ProjectContent | undefined, language: string | undefined,
): { readonly source: ValueSource; readonly count: number } | undefined {
  const source = sourceOf(fixture.props, place)
  const list = source?.kind === 'fixture' ? memberAt(fixture.props, place) : source && tryRead(source, content, language)
  return source && Array.isArray(list) ? { source, count: list.length } : undefined
}

/** The fixture with a list of its props changed. */
export function withFixtureList(fixture: Fixture, path: DataPath, change: ListChange): ReturnType<typeof withFixtureValue> {
  return withFixtureValue(fixture, path, changedList(memberAt(fixture.props, path) as unknown[], change))
}

/** A text of the site in a language, if it has it. */
export function readText(source: Extract<ValueSource, { kind: 'content' }>, content: ProjectContent | undefined, language: string): string | undefined {
  const text = tryRead(source, content, language)
  return typeof text === 'string' ? text : undefined
}

function tryRead(source: Extract<ValueSource, { kind: 'content' }>, content: ProjectContent | undefined, language: string | undefined): unknown {
  try {
    return readContent(source, content, language)
  } catch {
    // An optional member that is not there.
    return undefined
  }
}

const memberAt = (data: unknown, path: DataPath): unknown =>
  path.reduce<unknown>((value, name) => (value as Record<string, unknown> | undefined)?.[name], data)

/** The fixture with another value at a path of its props. `undefined` takes it away. */
export function withFixtureValue(fixture: Fixture, path: DataPath, value: unknown): Fixture {
  const props = structuredClone(fixture.props) as Record<string, unknown>
  const parent = memberAt(props, path.slice(0, -1)) as Record<string, unknown>
  if (value === undefined) delete parent[path.at(-1)!]
  else parent[path.at(-1)!] = value
  return { ...fixture, props }
}
