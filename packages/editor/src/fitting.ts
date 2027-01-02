import type { Fitting, ProjectSource, Taker } from '@onesight/core'
import { fittings, takers } from '@onesight/core'
import { type Members, type Place, type Source, broughtTo, kindOfType, membersOf } from './data.js'

/* The components of the project that can show some data. The core knows which. */

export type { Fitting }

export interface Fittings {
  /** What can show a data. */
  readonly whole: (source: Source) => readonly Fitting[]
  /** What shows something that is inside a data: all of it, or as others of the project already do. */
  readonly part: (source: Source, type: string, isRepeated: boolean) => Fitting | undefined
}

/** For each version of the project, by the component that they would go in. */
const known = new WeakMap<ProjectSource, Map<string, readonly Taker[]>>()
function takersFor({ source, project, component }: Place): readonly Taker[] {
  const found = known.get(source) ?? new Map<string, readonly Taker[]>()
  known.set(source, found)
  if (!found.has(component)) {
    found.set(component, takers(Object.fromEntries([...project.components].flatMap(([name, { props, isView, isApp }]) => (isView || isApp ? [] : [[name, { html: source.components[name]!.html, props }]]))), component))
  }
  return found.get(component)!
}

/** A type and the ones that are inside it, which are declared in `types`. */
function typesInside(types: ReadonlyMap<string, Members>, type: string, found = new Set<string>()): Set<string> {
  const kind = kindOfType(type)
  if (found.has(type) || (kind !== 'list' && kind !== 'object')) return found
  found.add(type)
  if (kind === 'list') return typesInside(types, type.slice(0, -2), found)
  for (const inside of Object.values(types.get(type) ?? {})) typesInside(types, inside, found)
  return found
}
const printTypes = (types: ReadonlyMap<string, Members>, names: Iterable<string>): string => [...names].filter((name) => types.has(name))
  .map((name) => `export interface ${name} {\n${Object.entries(types.get(name)!).map(([member, type]) => `${member}: ${type}`).join('\n')}\n}`).join('\n')

/** For each data of a place. It is asked again for each search, and for the ones that are seen. */
export function fittingsAt(place: Place): Fittings {
  const found = new Map<string, ReadonlyMap<string, readonly Fitting[]>>()
  const keyOf = (type: string, isRepeated: boolean): string => `${type} ${isRepeated}`
  /** All that a data has inside is asked at once: each call to the core sends the components. */
  const of = (data: Source): ReadonlyMap<string, readonly Fitting[]> => {
    if (!found.has(data.key)) {
      const { found: brought } = broughtTo(place, data)
      if (typeof brought === 'string') return new Map()
      const types = membersOf(place.project.types)
      for (const operation of brought.ops) if (operation.op === 'setType' && operation.members) types.set(operation.name, operation.members)
      const inside = typesInside(types, brought.type)
      const asked = [...inside].flatMap((type) => [[type, false], [type, true]] as const)
      const answers = fittings(takersFor(place), printTypes(types, inside), asked)
      found.set(data.key, new Map(asked.map(([type, isRepeated], index) => [keyOf(type, isRepeated), answers[index]!])))
    }
    return found.get(data.key)!
  }
  return {
    whole: (data) => {
      if (data.kind !== 'object' && data.kind !== 'list') return []
      const { found: brought } = broughtTo(place, data)
      return typeof brought === 'string' ? [] : of(data).get(keyOf(brought.type, false))!.slice(0, MOST)
    },
    // Next to an item there is no place for the rest.
    part: (data, type, isRepeated) => of(data).get(keyOf(type, isRepeated))
      ?.find(({ isEach, isUsed, isPiece, without }) => (without.length === 0 ? isEach || !isPiece : isUsed && !isPiece)),
  }
}
const MOST = 3

/** `<section-head title="{hero.title}">`, for the data that is in `path`. */
export function drawFit(place: Pick<Place, 'component'>, { component, given, ids }: Pick<Fitting, 'component' | 'given' | 'ids'>, path: string, events: string): string {
  const own = `${place.component}-${path}`.replace(/([a-z\d])([A-Z])/g, '$1-$2').replace(/[^A-Za-z\d]+/g, '-').toLowerCase()
  const attributes = [
    ...[...given].map(([prop, member]) => ` ${prop}="{${member === '' ? path : `${path}.${member}`}}"`),
    ...ids.map((prop, index) => ` ${prop}="${own}${index === 0 ? '' : `-${index + 1}`}"`),
  ]
  return `<${component}${attributes.join('')}${events}></${component}>`
}
