import type { DataPath, Fixture, Node, ProjectContent, ValueSource } from '@onesight/core'
import { readContent, sourceOf } from '@onesight/core'
import type { Items } from '@onesight/render'
import { placeIn } from '@onesight/render'

/** A value of the example that a node shows, and where to change it. */
export interface ShownValue {
  readonly label: string
  readonly value: string | number
  readonly source: ValueSource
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
): ShownValue[] {
  const values = new Map<string, ShownValue>()
  for (const path of pathsOf(node)) {
    const place = placeIn(path, items)
    const source = sourceOf(fixture.props, place)
    if (!source) continue
    const value = source.kind === 'fixture' ? memberAt(fixture.props, place) : tryRead(source, content, language)
    if (typeof value !== 'string' && typeof value !== 'number') continue
    // People count from one.
    const label = place.map((name) => (/^\d+$/.test(name) ? String(Number(name) + 1) : name)).join(' ')
    values.set(label, { label, value, source })
  }
  return [...values.values()]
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

/** The fixture with another value at a path of its props. */
export function withFixtureValue(fixture: Fixture, path: DataPath, value: string | number): { props: Record<string, unknown>; slots?: Record<string, string> } {
  const props = structuredClone(fixture.props) as Record<string, unknown>
  const parent = memberAt(props, path.slice(0, -1)) as Record<string, unknown>
  parent[path.at(-1)!] = value
  return { props, ...(fixture.slots && { slots: { ...fixture.slots } }) }
}
