import type { AppAct, CompiledProject, ComponentModel, ElementNode, Flow, FlowStep, ModelNode, NodePath, Operation, Type } from '@onesight/core'
import { getAttribute } from '@onesight/core'
import { type ExamplesOf, actOf, appOf, connect, describeAct, doesOf, exampleData, exampleFor, firstOf, flowOf, isEnd, isState, keepsOf, keyOf, labelOf, settingsOf, statesOf, waysOf } from './apps.js'
import { readMember, VALUE } from './type-text.js'

export { parseType, printType } from './type-text.js'
export { isRequired } from './apps.js'

/** What comes with an event, as it is written. */
export const EVENT_VALUE = VALUE
/** Whether the markup says the name of a prop, besides its declaration. */
export const usesProp = (html: string, name: string): boolean => new RegExp(`(?:[{("!]| of )${name}(?![\\w-])`).test(html.replace(/ (?:props|remembers)="[^"]*"/g, ''))
/** How many times the markup says the name of a prop, or a path in it. */
export const countUses = (html: string, name: string): number =>
  [...html.replace(/ (?:props|remembers)="[^"]*"/g, '').matchAll(new RegExp(`(?:[{("!]| of )${name.replaceAll('.', '\\.')}(?![\\w-])`, 'g'))].length

/** What someone types for a prop, as a value of its type. `undefined` if it is not one. */
export function valueOf(type: Type, typed: string): string | number | boolean | undefined {
  if (type.kind === 'number') return typed.trim() === '' || Number.isNaN(Number(typed)) ? undefined : Number(typed)
  if (type.kind === 'boolean') return typed === 'true' ? true : typed === 'false' ? false : undefined
  if (type.kind === 'union') return type.values.includes(typed) ? typed : undefined
  return type.kind === 'string' ? typed : undefined
}

/** A value to begin with, if the type has a plain one. */
export const firstValue = (type: Type): string | number | boolean | undefined =>
  (type.kind === 'string' ? '' : type.kind === 'number' ? 0 : type.kind === 'boolean' ? false : type.kind === 'union' ? type.values[0] : undefined)

/** The two ways of closing what is open without its button. */
const AWAY = ['on-escape', 'on-outside'] as const

/** The prop that opens the element, and its value when it is closed: from the condition around it, or from its attributes. */
export function openedBy(project: CompiledProject, component: string, node: ElementNode, conditions: readonly string[]): { prop: string; closed: boolean } | undefined {
  const model = project.components.get(component)
  const isFlag = (name: string): boolean => [...model?.props ?? [], ...model?.remembers ?? []].some((prop) => prop.name === name && prop.type.kind === 'boolean')
  const hides = (name: string): boolean => /^(hidden|aria-hidden|data-(is-)?(closed|hidden))$/.test(name)
  const attributes = node.attributes.flatMap(({ name, value }) =>
    (value.kind === 'expression' && (hides(name) || /^data-(is-)?(open|shown|visible|expanded)$/.test(name)) ? [{ prop: value.condition.path.join('.'), closed: value.condition.negated !== hides(name) }] : []))
  const around = conditions.map((text) => ({ prop: text.replace(/^!/, '').trim(), closed: text.startsWith('!') }))
  return [...around, ...attributes].find(({ prop }) => isFlag(prop))
}

/** How many elements emit an event. */
function emittersOf(node: ModelNode, event: string): number {
  const own = 'handlers' in node ? node.handlers.filter(({ emit }) => emit === event).length : 0
  const inside = 'children' in node ? node.children : node.kind === 'instance' ? node.fills.flatMap(({ children }) => children) : []
  return inside.reduce((count, child) => count + emittersOf(child, event), own)
}

export const closesAway = (node: ElementNode): boolean => AWAY.every((name) => getAttribute(node, name) !== undefined)

/** Closes the element with Escape and with a click out of it, or stops doing it. */
export function closeAway(project: CompiledProject, component: string, node: ElementNode, path: NodePath, opened: { prop: string; closed: boolean }, isOn: boolean): Operation[] {
  const model = project.components.get(component)
  const now = AWAY.flatMap((name) => {
    const value = getAttribute(node, name)?.value
    return value?.kind === 'static' ? [value.value] : []
  })
  const set = (value: string | null): Operation[] => AWAY.map((name) => ({ op: 'setAttr', node: path, name, value }))
  if (!isOn) {
    const names = [...new Set(now.map((value) => value.split('(')[0]!.trim()))]
    // What another element emits too goes on doing the same.
    const others = names.filter((name) => (model ? emittersOf(model.root, name) : 0) > now.filter((value) => value.split('(')[0]!.trim() === name).length)
    const on = (isState(component) && settingsOf(project, component).on) || {}
    const left = Object.fromEntries(Object.entries(on).filter(([name]) => !names.includes(name) || others.includes(name)))
    return [...set(null), ...(Object.keys(left).length < Object.keys(on).length ? [{ op: 'setState', settings: { on: left } } as const] : [])]
  }
  if (now[0] !== undefined) return set(now[0])
  if (model?.remembers.some(({ name }) => name === opened.prop)) return set(`${opened.prop} = ${opened.closed}`)
  const what = opened.prop.replace(/^is(?=[A-Z])/, '').replace(/(Open|Shown|Visible)$/, '')
  const event = freeName(`close${what.charAt(0).toUpperCase()}${what.slice(1)}`, [...model?.events.keys() ?? []])
  return [...set(`${event}()`), ...(model?.isView ? [connect(project, component, event, { keep: { [opened.prop]: opened.closed } })] : [])]
}

/** What a click can change of what the component remembers, as it is written. */
export const changesOf = ({ remembers }: ComponentModel): { value: string; label: string }[] => remembers.flatMap(({ name, type }) => {
  if (type.kind === 'union') return type.values.map((value) => ({ value: `${name} = '${value}'`, label: `${name}: ${value}` }))
  if (type.kind !== 'boolean') return []
  return [{ value: `${name} = !${name}`, label: `${name}: the opposite` }, { value: `${name} = true`, label: `${name}: yes` }, { value: `${name} = false`, label: `${name}: no` }]
})

/** What a handler changes, and the event that it tells after that. */
export function partsOf(handler: string): { changes: string; event: string } {
  const event = /(?:^|;)\s*([A-Za-z]\w*\([^()]*\))\s*$/.exec(handler)
  return { changes: (event ? handler.slice(0, event.index) : handler).trim(), event: event?.[1] ?? '' }
}

/* The map. */

export const CARD = { width: 220, head: 172, row: 28, foot: 10 } as const
const GAP = { x: 130, y: 36, margin: 32 } as const
/** A column can always have this. */
const TALL = 800

export interface MapRow {
  readonly key: string
  readonly label: string
  readonly event?: string
  /** What it does, to tell it. */
  readonly does: string
  readonly to?: string
  /** An app that is inside of the state, with its own map. */
  readonly app?: string
  /** It has the ones that change only what the state shows, behind it or after it. */
  readonly isFold?: boolean
}
export interface MapCard {
  /** The state. */
  readonly view: string
  readonly address: string
  readonly rows: readonly MapRow[]
  readonly isReached: boolean
  readonly isStart: boolean
  readonly x: number
  readonly y: number
  readonly height: number
}
/** What almost every state links to, told once: the header, the footer. */
export interface SharedLinks {
  readonly component: string
  readonly to: readonly string[]
  /** How many states have it. */
  readonly count: number
}
export interface MapShared { readonly groups: readonly SharedLinks[]; readonly x: number; readonly y: number; readonly height: number }

/** Two in each line, under the name of their component. */
export const SHARED = { head: 40, name: 26, line: 30, foot: 12 } as const

/** The links of the components that are in most of the states. */
export function sharedLinks(flow: readonly Flow[], app: string): SharedLinks[] {
  const found = new Map<string, { views: Set<string>; to: Map<string, number> }>()
  for (const { view, to } of flow) {
    for (const { view: target, linkIn } of to) {
      if (linkIn === undefined || linkIn === keyOf(app, view)) continue
      const one = found.get(linkIn) ?? { views: new Set(), to: new Map() }
      if (!found.has(linkIn)) found.set(linkIn, one)
      if (!one.views.has(`${view} ${target}`)) one.to.set(target, (one.to.get(target) ?? 0) + 1)
      one.views.add(`${view} ${target}`)
    }
  }
  const isMost = (count: number): boolean => count >= 3 && count > flow.length / 2
  return [...found].flatMap(([component, { to }]) => {
    const most = [...to].filter(([, count]) => isMost(count))
    return most.length === 0 ? [] : [{ component, to: most.map(([target]) => target), count: Math.max(...most.map(([, count]) => count)) }]
  })
}

/**
 * Each state in the column of how far it is from the first one, by its own links. The ones that only what is shared takes to go
 * together after them, and what nothing takes to goes at the end.
 */
export function mapOf(project: CompiledProject, app: string, opened: readonly string[] = []): { cards: MapCard[]; shared: MapShared | undefined; width: number; height: number } {
  const flow = flowOf(project, app)
  const names = flow.map(({ view }) => view).sort()
  const start = firstOf(project, app)
  const byName = new Map(flow.map((item) => [item.view, item]))
  const groups = sharedLinks(flow, app)
  const isShared = ({ view, linkIn }: FlowStep): boolean => groups.some(({ component, to }) => component === linkIn && to.includes(view))
  const ownOf = (name: string): FlowStep[] => byName.get(name)!.to.filter((step) => step.view !== name && !isShared(step))
  const heights = new Map(flow.map((item) => {
    const rows = rowsOf(project, keyOf(app, item.view), ownOf(item.view), opened.includes(item.view))
    return [item.view, { rows, height: CARD.head + rows.length * CARD.row + CARD.foot }]
  }))
  const sharedHeight = SHARED.head + SHARED.foot + groups.reduce((sum, { to }) => sum + SHARED.name + Math.ceil(to.length / 2) * SHARED.line, 0)

  const columns: string[][] = []
  const seen = new Set<string>()
  let next = start === undefined || !byName.has(start) ? [] : [start]
  while (next.length > 0) {
    next.forEach((name) => seen.add(name))
    columns.push(next)
    next = [...new Set(next.flatMap((name) => ownOf(name).map(({ view }) => view)))].filter((name) => byName.has(name) && !seen.has(name))
  }
  const heightOf = (column: readonly string[]): number => column.reduce((sum, name) => sum + heights.get(name)!.height + GAP.y, 0)
  // No taller than what is there.
  const room = Math.max(TALL, ...columns.map(heightOf))
  for (const isReached of [true, false]) {
    let column: string[] = []
    for (const name of names.filter((name) => !seen.has(name) && byName.get(name)!.isReached === isReached)) {
      if (column.length > 0 && heightOf([...column, name]) > room) column = []
      if (column.length === 0) columns.push(column)
      column.push(name)
    }
  }

  const cards = columns.flatMap((column, index) => {
    let y: number = GAP.margin
    return column.map((view): MapCard => {
      const { address, isReached } = byName.get(view)!
      const card = { view, address, isReached, isStart: view === start, x: GAP.margin + index * (CARD.width + GAP.x), y, ...heights.get(view)! }
      y += card.height + GAP.y
      return card
    })
  })
  const first = cards.filter(({ x }) => x === GAP.margin)
  const shared = groups.length === 0 ? undefined : { groups, x: GAP.margin, y: Math.max(GAP.margin, ...first.map(({ y, height }) => y + height + GAP.y)), height: sharedHeight }
  return {
    cards, shared,
    width: Math.max(0, ...cards.map(({ x }) => x + CARD.width)) + GAP.margin,
    height: Math.max(0, ...cards.map(({ y, height }) => y + height), shared ? shared.y + shared.height : 0) + GAP.margin,
  }
}

/** Its events, a row for each state that its own links take to, and the apps that it has inside. */
function rowsOf(project: CompiledProject, key: string, to: readonly FlowStep[], isOpen: boolean): MapRow[] {
  const settings = settingsOf(project, key)
  const events = waysOf(project, key).map((way): MapRow => {
    const act = actOf(settings, way)
    const label = way === 'ask:done' ? `${settings.ask}, done` : isEnd(way) ? `${settings.ask}, failed` : way
    return { key: `event ${way}`, label, event: way, does: describeAct(act), ...(act?.go !== undefined && { to: act.go }) }
  })
  const links = new Map<string, string[]>()
  for (const { view: target, linkIn } of to) {
    if (linkIn === undefined) continue
    const label = linkIn === key ? 'link' : linkIn
    const labels = links.get(target) ?? []
    if (!labels.includes(label)) links.set(target, [...labels, label])
  }
  // They do not take anywhere, and the ones that do nothing yet can be connected.
  const inside = events.filter(({ event, to }) => to === undefined && actOf(settings, event!)?.tell === undefined && actOf(settings, event!) !== undefined)
  const hidden = inside.length > 1 ? inside : []
  const apps = [...new Set((project.places ?? []).filter((place) => keyOf(place.in, place.state) === key).map(({ app }) => app))]
  return [
    ...apps.map((app): MapRow => ({ key: `app ${app}`, label: app, does: '', app })),
    ...events.filter((row) => !hidden.includes(row)),
    ...[...links].map(([target, labels]): MapRow => ({ key: `link ${target}`, label: labels.join(', '), does: `→ ${target}`, to: target })),
    ...(hidden.length > 0 ? [{ key: 'fold', label: `${hidden.length} changes in the state`, does: '', isFold: true }] : []),
    ...(isOpen ? hidden : []),
  ]
}

export interface Point { readonly x: number; readonly y: number }

/** Where an arrow leaves from: the side of its row that looks to where it goes. */
export const rowPoint = (card: MapCard, index: number, isBack: boolean): Point =>
  ({ x: card.x + (isBack ? 0 : CARD.width), y: card.y + CARD.head + (index + 0.5) * CARD.row })

const curve = (from: Point, to: Point, out: number, into: number): string =>
  `M${from.x} ${from.y}C${from.x + out} ${from.y} ${to.x + into} ${to.y} ${to.x} ${to.y}`

/** From a point to where the pointer is. */
export const looseArrow = (from: Point, to: Point): string => {
  const reach = Math.max(30, Math.abs(to.x - from.x) / 2)
  return curve(from, to, reach, -reach)
}

export interface MapArrow {
  readonly key: string
  readonly from: string
  readonly to: string
  readonly path: string
  /** To a state that is before. */
  readonly isBack: boolean
}

/** One from each state to each other, from the first row that takes there. */
export function arrowsOf(cards: readonly MapCard[]): MapArrow[] {
  const byName = new Map(cards.map((card) => [card.view, card]))
  return cards.flatMap((card) => card.rows.flatMap((row, index) => {
    const target = row.to === undefined ? undefined : byName.get(row.to)
    if (!target || target === card || card.rows.findIndex(({ to }) => to === row.to) < index) return []
    const base = { key: `${card.view} ${target.view}`, from: card.view, to: target.view, isBack: target.x < card.x }
    if (target.x > card.x) {
      const [from, to] = [rowPoint(card, index, false), { x: target.x, y: target.y + 20 }]
      const reach = (to.x - from.x) / 2
      return [{ ...base, path: curve(from, to, reach, -reach) }]
    }
    if (target.x < card.x) {
      const [from, to] = [rowPoint(card, index, true), { x: target.x + CARD.width, y: target.y + 44 }]
      const reach = (from.x - to.x) / 2
      return [{ ...base, path: curve(from, to, -reach, reach) }]
    }
    // One over the other: around the side.
    return [{ ...base, path: curve(rowPoint(card, index, false), { x: target.x + CARD.width, y: target.y + 44 }, 60, 60) }]
  }))
}

/* Going through the app, without the code of the user. */

export interface Visit {
  /** The state. */
  readonly view: string
  readonly params: Readonly<Record<string, unknown>>
  /** What the state keeps, which starts again each time. */
  readonly state: Readonly<Record<string, unknown>>
}
/** An app that is being used: where somebody is, and what it has. The ones inside of it have their own. */
export interface Run {
  readonly app: string
  readonly visits: readonly Visit[]
  /** What the app keeps, which lasts as long as it does. */
  readonly data: Readonly<Record<string, unknown>>
}
export interface Next {
  readonly run: Run
  /** What to say of what happened. */
  readonly note: string
  /** What who uses the app hears. */
  readonly told?: { readonly event: string; readonly value: unknown }
}

const visit = (project: CompiledProject, app: string, view: string, params: Visit['params'] = {}): Visit =>
  ({ view, params, state: settingsOf(project, keyOf(app, view)).keeps ?? {} })

/** The app from its first state, or from another one. `undefined` if it has none. */
export function startRun(project: CompiledProject, app: string, state = firstOf(project, app)): Run | undefined {
  if (state === undefined || !statesOf(project, app).includes(state)) return undefined
  const data = Object.fromEntries(keepsOf(project, app).flatMap(({ name, default: start }) => (start === undefined ? [] : [[name, start]])))
  return { app, visits: [visit(project, app, state)], data }
}
export const nowIn = ({ app, visits }: Run): string => keyOf(app, visits.at(-1)!.view)

/** What a state shows: its example, with what the app already has. `given` is what who uses the app gives. */
export function shownIn(run: Run, example: Readonly<Record<string, unknown>>, given: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const { params, state } = run.visits.at(-1)!
  const known = Object.entries({ ...given, ...run.data, ...state, ...params }).filter(([, value]) => value !== undefined)
  return { ...example, ...Object.fromEntries(known) }
}

const printed = (value: unknown): string => {
  const text = value === undefined ? '' : JSON.stringify(value) ?? ''
  return text.length > 60 ? `${text.slice(0, 59)}…` : text
}
/** `{card.name}` of what there is, or what is written. */
function resolve(value: unknown, argument: unknown, scope: Readonly<Record<string, unknown>>): unknown {
  if (value === VALUE) return argument
  const path = typeof value === 'string' ? /^\{([\w$.]+)\}$/.exec(value)?.[1]?.split('.') : undefined
  return path ? path.reduce<unknown>((inside, name) => (inside as Record<string, unknown> | null | undefined)?.[name], scope) : value
}

/** What follows an event, or one of the ends of what the state asks for. `scope` is what the state has. */
export function afterEvent(project: CompiledProject, run: Run, way: string, argument: unknown, scope: Readonly<Record<string, unknown>>): Next {
  const now = run.visits.at(-1)!
  const settings = settingsOf(project, nowIn(run))
  const act: AppAct | undefined = actOf(settings, way)
  if (!act) return { run, note: `${labelOf(way)}(${printed(argument)}) is for your code.` }
  const all = (values: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> =>
    Object.fromEntries(Object.entries(values ?? {}).map(([name, value]) => [name, resolve(value, argument, scope)]))
  const isOwn = (name: string): boolean => Object.hasOwn(settings.keeps ?? {}, name)
  const before = act.toggle === undefined ? undefined : isOwn(act.toggle) ? now.state[act.toggle] : run.data[act.toggle]
  const changed = Object.entries({ ...all(act.keep), ...(act.toggle !== undefined && { [act.toggle]: before !== true }) })
  const state = { ...now.state, ...Object.fromEntries(changed.filter(([name]) => isOwn(name))) }
  const data = { ...run.data, ...Object.fromEntries(changed.filter(([name]) => !isOwn(name))) }
  const visits = [...run.visits.slice(0, -1), { ...now, state }]
  if (act.go !== undefined) return { run: { ...run, data, visits: [...visits, visit(project, run.app, act.go, all(act.with))] }, note: '' }
  if (act.tell === undefined) return { run: { ...run, data, visits }, note: '' }
  const value = resolve(act.value, argument, scope)
  return { run: { ...run, data, visits }, note: `${run.app} tells ${act.tell}(${printed(value)}).`, told: { event: act.tell, value } }
}

export const afterLink = (project: CompiledProject, run: Run, state: string, params: Visit['params']): Next =>
  ({ run: { ...run, visits: [...run.visits, visit(project, run.app, state, params)] }, note: '' })

/** What is asked for gives something when it is done: what the app shows that it keeps of it, or an example of its type. */
export function answerTo(project: CompiledProject, key: string, examplesOf: ExamplesOf): unknown {
  const { ask, done } = settingsOf(project, key)
  const gives = ask === undefined ? undefined : doesOf(project, appOf(key)).asks?.[ask]?.gives
  if (gives === undefined) return undefined
  const kept = Object.entries(done?.keep ?? {}).find(([, value]) => value === VALUE)?.[0]
  const known = kept === undefined ? undefined : exampleData(project, appOf(key), examplesOf)[kept]
  return known ?? exampleFor(project, readMember(kept ?? ask!, gives), examplesOf)
}

/** A name that is not taken: `users`, `users2`. */
export function freeName(name: string, taken: readonly string[]): string {
  let result = name
  for (let count = 2; taken.includes(result); count++) result = `${name}${count}`
  return result
}
