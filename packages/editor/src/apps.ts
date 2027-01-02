import type { App, AppAct, AppState, CompiledProject, Fixture, Flow, Member, Operation, Prop, ProjectSource, Type } from '@onesight/core'
import { isAssignable, readFixtures, walkModel } from '@onesight/core'
import { membersOf } from './data.js'
import { parseType, printType, readMember, readMembers, VALUE } from './type-text.js'

/*
 * The apps of a project, as the editor needs them. A state is a component that is called `checkout/cart`, and here that is its key.
 */

export const isState = (name: string): boolean => name.includes('/')
export const appOf = (key: string): string => key.split('/')[0]!
export const stateOf = (key: string): string => key.split('/').at(-1)!
export const keyOf = (app: string, state: string): string => `${app}/${state}`

export const appNames = (source: ProjectSource | undefined): string[] => Object.keys(source?.apps ?? {}).sort()
export const doesOf = (project: CompiledProject, app: string): App => project.apps?.[app]?.does ?? {}
/** What a state does. */
export const settingsOf = (project: CompiledProject, key: string): AppState => doesOf(project, appOf(key)).states?.[stateOf(key)] ?? {}
export const flowOf = (project: CompiledProject, app: string): readonly Flow[] => project.apps?.[app]?.flow ?? []
export const statesOf = (project: CompiledProject, app: string): string[] => flowOf(project, app).map(({ view }) => view).sort()
/** The first one that is shown. */
export const firstOf = (project: CompiledProject, app: string): string | undefined => doesOf(project, app).start ?? statesOf(project, app)[0]

export const needsOf = (project: CompiledProject, app: string): Prop[] => readMembers(doesOf(project, app).needs)
export const keepsOf = (project: CompiledProject, app: string): Prop[] => readMembers(doesOf(project, app).keeps)
/** What the app has in all of its states. */
export const dataOf = (project: CompiledProject, app: string): Prop[] => [...needsOf(project, app), ...keepsOf(project, app)]

/* Which app is inside of which. */

export interface AppNode {
  readonly app: string
  /** The state of the app above where it is. Without one, it is in none. */
  readonly state?: string
  /** Of this place: an app can be in several. */
  readonly key: string
  /** The states that it is inside of, from the outside. */
  readonly path: readonly string[]
  readonly inside: readonly AppNode[]
}

/** An app and the ones inside it, in each place where they are. */
function nodeOf(project: CompiledProject, app: string, state: string | undefined, above = '', path: readonly string[] = []): AppNode {
  const key = `${above}${state === undefined ? '' : `/${state}`}/${app}`
  const places = (project.places ?? []).filter((place) => place.in === app)
  const inside = places.filter((place, index) => places.findIndex((other) => other.app === place.app && other.state === place.state) === index)
  return { app, ...(state !== undefined && { state }), key, path, inside: inside.map((place) => nodeOf(project, place.app, place.state, key, [...path, keyOf(app, place.state)])) }
}

/** The apps in no other, with what they have inside. What is not published either is apart. */
export function hierarchyOf(project: CompiledProject, names: readonly string[], published: string | undefined): { trees: AppNode[]; apart: AppNode[] } {
  const roots = names.filter((name) => !project.places?.some(({ app }) => app === name)).map((name) => nodeOf(project, name, undefined))
  const isMain = ({ app }: AppNode): boolean => published === undefined || app === published
  return { trees: roots.filter(isMain), apart: roots.filter((root) => !isMain(root)) }
}

/** Each line of some trees, with how deep it is. */
export const linesOf = (nodes: readonly AppNode[], depth = 0): { node: AppNode; depth: number }[] =>
  nodes.flatMap((node) => [{ node, depth }, ...linesOf(node.inside, depth + 1)])

/** The apps that cannot go in one: itself, and the ones that have it inside. */
export function above(project: CompiledProject, app: string): Set<string> {
  const found = new Set([app])
  for (const name of found) for (const place of project.places ?? []) if (place.app === name) found.add(place.in)
  return found
}

/** What is used in a component or a state, without what is inside that. */
const usedIn = (project: CompiledProject, name: string): Set<string> => {
  const model = project.components.get(name)
  return new Set(model ? [...walkModel([model.root])].flatMap((node) => (node.kind === 'instance' ? [node.component] : [])) : [])
}
const users = new WeakMap<CompiledProject, Map<string, string[]>>()
/** The components and the states that use each component, and each app. */
export function usersOf(project: CompiledProject, name: string): readonly string[] {
  let known = users.get(project)
  if (!known) {
    known = new Map()
    for (const [user, model] of project.components) {
      // An app is seen as its first state, which is counted by itself.
      if (model.isApp) continue
      for (const used of usedIn(project, user)) known.set(used, [...known.get(used) ?? [], user])
    }
    users.set(project, known)
  }
  return known.get(name) ?? []
}

/** The apps that have a component at any depth, whose states its links can go to. */
export function appsWith(project: CompiledProject, component: string): string[] {
  const seen = new Set([component])
  for (const name of seen) if (!isState(name)) for (const user of usersOf(project, name)) seen.add(user)
  return [...new Set([...seen].filter(isState).map(appOf))]
}
/** Where a link of a component can go: the states that every app with it has. In none yet, the ones of the only app. */
export function goalsOf(project: CompiledProject, component: string): { app: string; states: string[] } | undefined {
  const all = Object.keys(project.apps ?? {})
  const apps = isState(component) ? [appOf(component)] : appsWith(project, component)
  const [first, ...others] = apps.length > 0 ? apps : all.length === 1 ? all : []
  return first === undefined ? undefined : { app: first, states: statesOf(project, first).filter((state) => others.every((app) => statesOf(project, app).includes(state))) }
}

/* What happens in a state. */

/** The two ways out of what a state asks for, among its events. No event has these names. */
export const DONE = 'ask:done'
export const FAILED = 'ask:failed'
export const isEnd = (way: string): boolean => way === DONE || way === FAILED
export const labelOf = (way: string): string => (isEnd(way) ? way.slice(4) : way)

export const actOf = (settings: AppState, way: string): AppAct | undefined => (way === DONE ? settings.done : way === FAILED ? settings.failed : settings.on?.[way])
export const waysOf = (project: CompiledProject, key: string): string[] =>
  [...project.components.get(key)?.events.keys() ?? [], ...(settingsOf(project, key).ask === undefined ? [] : [DONE, FAILED])]
/** What comes with one. `ask` is for what is being chosen and the state does not say yet. */
export function argumentOf(project: CompiledProject, key: string, way: string, ask = settingsOf(project, key).ask): Member | undefined {
  if (!isEnd(way)) return project.components.get(key)?.events.get(way)
  const gives = way === DONE && ask !== undefined ? doesOf(project, appOf(key)).asks?.[ask]?.gives : undefined
  return gives === undefined ? undefined : { type: readMember('value', gives).type, optional: false }
}

export const isRequired = (prop: Prop): boolean => !prop.optional && prop.default === undefined
/** The props that who goes to a state gives. */
export function paramsOf(project: CompiledProject, key: string): Prop[] {
  const names = settingsOf(project, key).params ?? []
  return project.components.get(key)?.props.filter(({ name }) => names.includes(name)) ?? []
}
/** What can be given to a prop from what comes with an event. */
export const takesValue = (prop: Prop, argument: Member | undefined): boolean =>
  argument !== undefined && isAssignable(argument.type, prop.type) && !(argument.optional && isRequired(prop))

/** What a state has for its events: the data of the app, and its own props. */
export function scopeOf(project: CompiledProject, key: string): Prop[] {
  const data = dataOf(project, appOf(key))
  return [...data, ...(project.components.get(key)?.props ?? []).filter(({ name }) => !data.some((one) => one.name === name))]
}
/** What of that can be a value: `{card}`, or `{card.name}`. */
export function pathsFor(project: CompiledProject, key: string, wanted: Prop): string[] {
  const types = membersOf(project.types)
  return scopeOf(project, key).flatMap(({ name, type }) => {
    if (isAssignable(type, wanted.type)) return [`{${name}}`]
    const members = type.kind === 'named' ? types.get(type.name) : undefined
    return Object.entries(members ?? {}).flatMap(([member, text]) => (member.endsWith('?') || !isAssignable(parseType(text), wanted.type) ? [] : [`{${name}.${member}}`]))
  })
}

/** What gives a value to a prop without asking: what comes with the event, or what the state has with the same name. */
function givenTo(project: CompiledProject, key: string, prop: Prop, argument: Member | undefined, isFree: boolean): unknown {
  if (isFree && takesValue(prop, argument)) return VALUE
  return pathsFor(project, key, prop).find((path) => path === `{${prop.name}}`)
}

/** Going to another state of the same app. */
export function goTo(project: CompiledProject, key: string, state: string, argument: Member | undefined): AppAct {
  let isFree = true
  const given = paramsOf(project, keyOf(appOf(key), state)).filter(isRequired).flatMap((param) => {
    const value = givenTo(project, key, param, argument, isFree)
    // With more than one, only one can be what comes with the event.
    if (value === VALUE) isFree = false
    return value === undefined ? [] : [[param.name, value] as const]
  })
  return { go: state, ...(given.length > 0 && { with: Object.fromEntries(given) }) }
}
export function tellIt(project: CompiledProject, key: string, event: string, argument: Member | undefined): AppAct {
  const type = doesOf(project, appOf(key)).tells?.[event]
  const value = type ? givenTo(project, key, readMember(event, type), argument, true) : undefined
  return { tell: event, ...(value !== undefined && { value }) }
}

/** Something that an act gives a value to. */
export interface ActField {
  readonly place: 'with' | 'value' | 'keep'
  readonly prop: Prop
  /** `undefined` if nobody has chosen it yet. */
  readonly now: unknown
}
/** What the events of a state can change: what it keeps, what the app keeps, and the ones that are yes or no and are data until an event changes them. */
export function changeable(project: CompiledProject, key: string): Prop[] {
  const { keeps = {}, params = [] } = settingsOf(project, key)
  const data = dataOf(project, appOf(key))
  const own = (project.components.get(key)?.props ?? []).filter(({ name, type }) =>
    Object.hasOwn(keeps, name) || (type.kind === 'boolean' && !params.includes(name) && !data.some((one) => one.name === name)))
  return [...own, ...keepsOf(project, appOf(key))]
}
export function fieldsOf(project: CompiledProject, key: string, act: AppAct): ActField[] {
  const type = act.tell === undefined ? undefined : doesOf(project, appOf(key)).tells?.[act.tell]
  return [
    ...(act.go === undefined ? [] : paramsOf(project, keyOf(appOf(key), act.go)).map((prop): ActField => ({ place: 'with', prop, now: act.with?.[prop.name] }))),
    ...(type ? [{ place: 'value', prop: readMember(act.tell!, type), now: act.value } as const] : []),
    ...changeable(project, key).filter(({ name }) => Object.hasOwn(act.keep ?? {}, name)).map((prop): ActField => ({ place: 'keep', prop, now: act.keep![prop.name] })),
  ]
}
export const missingIn = (project: CompiledProject, key: string, act: AppAct): Prop[] =>
  fieldsOf(project, key, act).filter(({ place, prop, now }) => now === undefined && (place !== 'with' || isRequired(prop))).map(({ prop }) => prop)

/** With a value for something, or without it. */
export function withField(act: AppAct, { place, prop }: ActField, value: unknown): AppAct {
  if (place === 'value') return { ...act, value }
  const { [prop.name]: _, ...others } = act[place] ?? {}
  return { ...act, [place]: place === 'keep' || value !== undefined ? { ...others, [prop.name]: value } : others }
}

/** An act as it is written: without what is empty. */
export function tidy({ go, with: given, tell, value, keep, toggle }: AppAct): AppAct {
  const hasAny = (values: Readonly<Record<string, unknown>> | undefined): boolean => Object.keys(values ?? {}).length > 0
  return {
    ...(go !== undefined && { go }), ...(hasAny(given) && { with: given! }), ...(tell !== undefined && { tell }), ...(value !== undefined && { value }),
    ...(hasAny(keep) && { keep: keep! }), ...(toggle !== undefined && { toggle }),
  }
}

/** The operation that says what an event does. `undefined` leaves it for the code of the user. */
export function connect(project: CompiledProject, key: string, way: string, act: AppAct | undefined): Operation {
  const { on, keeps = {} } = settingsOf(project, key)
  const next = act && tidy(act)
  const ofApp = keepsOf(project, appOf(key)).map(({ name }) => name)
  // What an event changes is kept: it was data until now.
  const isNew = (name: string): boolean => !Object.hasOwn(keeps, name) && !ofApp.includes(name)
  const added = [...Object.keys(next?.keep ?? {}), ...(next?.toggle === undefined ? [] : [next.toggle])].filter(isNew)
  const own = added.length > 0 && { keeps: { ...keeps, ...Object.fromEntries(added.map((name) => [name, false])) } }
  if (isEnd(way)) return { op: 'setState', settings: { [labelOf(way)]: next ?? null, ...own } }
  const { [way]: _, ...others } = on ?? {}
  return { op: 'setState', settings: { on: { ...others, ...(next && { [way]: next }) }, ...own } }
}

export function describeAct(act: AppAct | undefined): string {
  if (!act) return 'your code'
  if (act.go !== undefined) return `→ ${act.go}`
  if (act.tell !== undefined) return `tells ${act.tell}`
  return act.toggle !== undefined ? `changes ${act.toggle}` : `keeps ${Object.keys(act.keep ?? {}).join(', ')}`
}

/* Examples, which are in the states. */

export type ExamplesOf = (component: string) => Readonly<Record<string, Fixture>>

/** What the app has, as the examples of its states show it. */
export function exampleData(project: CompiledProject, app: string, examplesOf: ExamplesOf): Record<string, unknown> {
  const names = dataOf(project, app).map(({ name }) => name)
  const found: Record<string, unknown> = {}
  const first = firstOf(project, app)
  for (const state of [...(first === undefined ? [] : [first]), ...statesOf(project, app)]) {
    const props = examplesOf(keyOf(app, state)).default?.props ?? {}
    for (const name of names) if (props[name] !== undefined) found[name] ??= props[name]
  }
  return found
}

/** A value of a type: one that some example has, or one that is made for it. */
export function exampleFor(project: CompiledProject, { name, type }: Pick<Prop, 'name' | 'type'>, examplesOf: ExamplesOf): unknown {
  const text = printType(type)
  const plain = ['string', 'number', 'boolean'].includes(text)
  for (const [component, model] of project.components) {
    if (model.isApp) continue
    for (const prop of model.props) {
      if (printType(prop.type) !== text || (plain && prop.name !== name)) continue
      const value = examplesOf(component).default?.props[prop.name]
      if (value !== undefined) return value
    }
  }
  return madeFor(type, name, membersOf(project.types))
}
function madeFor(type: Type, name: string, types: ReadonlyMap<string, Readonly<Record<string, string>>>, depth = 0): unknown {
  const words = name.replace(/([A-Z])/g, ' $1').toLowerCase()
  switch (type.kind) {
    case 'number': return 1
    case 'boolean': return false
    case 'union': return type.values[0]
    case 'array': return depth > 3 ? [] : [madeFor(type.of, name, types, depth + 1)]
    case 'named': return Object.fromEntries(Object.entries(types.get(type.name) ?? {}).filter(([member]) => !member.endsWith('?'))
      .map(([member, text]) => [member, depth > 3 ? undefined : madeFor(parseType(text), member, types, depth + 1)]))
    case 'rich': return type.holds === 'blocks' ? `<p>${words}</p>` : words
    case 'string': return words.charAt(0).toUpperCase() + words.slice(1)
  }
}

/** The examples of a component as they are written. The one of an app is what its states show of what it needs. */
export function fixturesOf(source: ProjectSource, project: CompiledProject, name: string): Record<string, Fixture> {
  if (source.components[name]) return readFixtures(source, name)
  if (!project.components.get(name)?.isApp) return {}
  const examples = exampleData(project, name, (key) => (source.components[key] ? readFixtures(source, key) : {}))
  return { default: { props: Object.fromEntries(needsOf(project, name).filter((need) => examples[need.name] !== undefined).map((need) => [need.name, examples[need.name]])) } }
}
