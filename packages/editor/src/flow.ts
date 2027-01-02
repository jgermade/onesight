import type { CompiledProject, ComponentModel, ElementNode, NodePath, Fixture, Flow, FlowStep, Member, ModelNode, Operation, Prop, Type, ViewAction, ViewSettings } from '@onesight/core'
import { getAttribute, isAssignable } from '@onesight/core'

/** The argument of an event, as `views.json` writes it. */
export const EVENT_VALUE = '$value'

export const settingsOf = (project: CompiledProject, view: string): ViewSettings => project.views.views[view] ?? {}
/** Whether the markup says the name of a prop, besides its declaration. */
export const usesProp = (html: string, name: string): boolean => new RegExp(`(?:[{("!]| of )${name}(?![\\w-])`).test(html.replace(/ (?:props|remembers)="[^"]*"/g, ''))
/** How many times the markup says the name of a prop, or a path in it. */
export const countUses = (html: string, name: string): number =>
  [...html.replace(/ (?:props|remembers)="[^"]*"/g, '').matchAll(new RegExp(`(?:[{("!]| of )${name.replaceAll('.', '\\.')}(?![\\w-])`, 'g'))].length

export const isRequired = (prop: Prop): boolean => !prop.optional && prop.default === undefined

export function printType(type: Type): string {
  if (type.kind === 'array') return `${printType(type.of)}[]`
  if (type.kind === 'union') return type.values.map((value) => `'${value}'`).join(' | ')
  return type.kind === 'named' ? type.name : type.kind === 'rich' ? (type.holds === 'blocks' ? 'RichBlocks' : 'RichText') : type.kind
}

/** The props that who goes to a view gives. */
export function paramsOf(project: CompiledProject, view: string): Prop[] {
  const names = settingsOf(project, view).params ?? []
  return project.components.get(view)?.props.filter(({ name }) => names.includes(name)) ?? []
}

/** What can be given to a prop from the argument of an event. */
export const takesValue = (prop: Prop, argument: Member | undefined): boolean =>
  argument !== undefined && isAssignable(argument.type, prop.type) && !(argument.optional && isRequired(prop))

export const goTo = (project: CompiledProject, view: string, argument: Member | undefined): ViewAction => {
  // With more than one, only one can be the argument.
  const first = paramsOf(project, view).find((param) => isRequired(param) && takesValue(param, argument))
  return { go: view, ...(first && { with: { [first.name]: EVENT_VALUE } }) }
}

/** The params that an action does not give yet. */
export const missingIn = (project: CompiledProject, action: ViewAction): Prop[] =>
  'go' in action ? paramsOf(project, action.go).filter((param) => isRequired(param) && !Object.hasOwn(action.with ?? {}, param.name)) : []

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

/** The operation that says what an event does. `undefined` leaves it for the code of the user. */
export function connect(project: CompiledProject, view: string, event: string, action: ViewAction | undefined): Operation {
  const { on, state = {} } = settingsOf(project, view)
  const { [event]: _, ...others } = on ?? {}
  // What an event changes is state: it was data until now.
  const changed = !action || 'go' in action ? undefined : 'toggle' in action ? action.toggle : action.set
  const isNew = changed !== undefined && !Object.hasOwn(state, changed)
  return { op: 'setView', settings: { on: { ...others, ...(action && { [event]: action }) }, ...(isNew && { state: { ...state, [changed]: false } }) } }
}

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
    const on = settingsOf(project, component).on ?? {}
    const left = Object.fromEntries(Object.entries(on).filter(([name]) => !names.includes(name) || others.includes(name)))
    return [...set(null), ...(Object.keys(left).length < Object.keys(on).length ? [{ op: 'setView', settings: { on: left } } as const] : [])]
  }
  if (now[0] !== undefined) return set(now[0])
  if (model?.remembers.some(({ name }) => name === opened.prop)) return set(`${opened.prop} = ${opened.closed}`)
  const what = opened.prop.replace(/^is(?=[A-Z])/, '').replace(/(Open|Shown|Visible)$/, '')
  const event = freeName(`close${what.charAt(0).toUpperCase()}${what.slice(1)}`, [...model?.events.keys() ?? []])
  return [...set(`${event}()`), ...(model?.isView ? [connect(project, component, event, { set: opened.prop, to: opened.closed })] : [])]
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

export function describeAction(action: ViewAction | undefined): string {
  if (!action) return 'your code'
  if ('go' in action) return `→ ${action.go}`
  return 'toggle' in action ? `changes ${action.toggle}` : `sets ${action.set}`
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
  /** It has the ones that change only what the view shows, behind it or after it. */
  readonly isFold?: boolean
}
export interface MapCard {
  readonly view: string
  readonly address: string
  readonly rows: readonly MapRow[]
  readonly isReached: boolean
  readonly isStart: boolean
  readonly x: number
  readonly y: number
  readonly height: number
}
/** What almost every view links to, told once: the header, the footer. */
export interface SharedLinks {
  readonly component: string
  readonly to: readonly string[]
  /** How many views have it. */
  readonly count: number
}
export interface MapShared { readonly groups: readonly SharedLinks[]; readonly x: number; readonly y: number; readonly height: number }

/** Two in each line, under the name of their component. */
export const SHARED = { head: 40, name: 26, line: 30, foot: 12 } as const

/** The links of the components that are in most of the views. */
export function sharedLinks(flow: readonly Flow[]): SharedLinks[] {
  const found = new Map<string, { views: Set<string>; to: Map<string, number> }>()
  for (const { view, to } of flow) {
    for (const { view: target, linkIn } of to) {
      if (linkIn === undefined || linkIn === view) continue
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
 * Each view in the column of how far it is from the first one, by its own links. The ones that only what is shared takes to go
 * together after them, and what nothing takes to goes at the end.
 */
export function mapOf(project: CompiledProject, opened: readonly string[] = []): { cards: MapCard[]; shared: MapShared | undefined; width: number; height: number } {
  const { flow } = project
  const names = flow.map(({ view }) => view).sort()
  const start = project.views.start ?? names[0]
  const byName = new Map(flow.map((item) => [item.view, item]))
  const groups = sharedLinks(flow)
  const isShared = ({ view, linkIn }: FlowStep): boolean => groups.some(({ component, to }) => component === linkIn && to.includes(view))
  const ownOf = (name: string): FlowStep[] => byName.get(name)!.to.filter((step) => step.view !== name && !isShared(step))
  const heights = new Map(flow.map((item) => {
    const rows = rowsOf(project, item.view, ownOf(item.view), opened.includes(item.view))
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

/** Its events, and a row for each view that its own links take to. */
function rowsOf(project: CompiledProject, view: string, to: readonly FlowStep[], isOpen: boolean): MapRow[] {
  const on = settingsOf(project, view).on ?? {}
  const events = [...project.components.get(view)?.events.keys() ?? []].map((event): MapRow => {
    const action = on[event]
    return { key: `event ${event}`, label: event, event, does: describeAction(action), ...(action && 'go' in action && { to: action.go }) }
  })
  const links = new Map<string, string[]>()
  for (const { view: target, linkIn } of to) {
    if (linkIn === undefined) continue
    const label = linkIn === view ? 'link' : linkIn
    const labels = links.get(target) ?? []
    if (!labels.includes(label)) links.set(target, [...labels, label])
  }
  // They do not take anywhere, and the ones that do nothing yet can be connected.
  const inside = events.filter(({ event, to }) => to === undefined && on[event!] !== undefined)
  const hidden = inside.length > 1 ? inside : []
  return [
    ...events.filter((row) => !hidden.includes(row)),
    ...[...links].map(([target, labels]): MapRow => ({ key: `link ${target}`, label: labels.join(', '), does: `→ ${target}`, to: target })),
    ...(hidden.length > 0 ? [{ key: 'fold', label: `${hidden.length} changes in the view`, does: '', isFold: true }] : []),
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
  /** To a view that is before. */
  readonly isBack: boolean
}

/** One from each view to each other, from the first row that takes there. */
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
  readonly view: string
  readonly params: Readonly<Record<string, unknown>>
  readonly state: Readonly<Record<string, unknown>>
}

const visit = (project: CompiledProject, view: string, params: Visit['params'] = {}): Visit =>
  ({ view, params, state: settingsOf(project, view).state ?? {} })

export const startVisit = (project: CompiledProject, view: string): Visit[] => [visit(project, view)]

/** The places after an event, and what to tell. The last one is where the user is. */
export function afterEvent(project: CompiledProject, visits: readonly Visit[], event: string, argument: unknown): { visits: readonly Visit[]; note: string } {
  const now = visits.at(-1)!
  const action = settingsOf(project, now.view).on?.[event]
  const given = (value: unknown): unknown => (value === EVENT_VALUE ? argument : value)
  if (!action) {
    const shown = argument === undefined ? '' : JSON.stringify(argument)
    return { visits, note: `${event}(${shown.length > 60 ? `${shown.slice(0, 59)}…` : shown}) is for your code.` }
  }
  if ('go' in action) return afterLink(project, visits, action.go, Object.fromEntries(Object.entries(action.with ?? {}).map(([name, value]) => [name, given(value)])))
  const state = 'toggle' in action ? { [action.toggle]: now.state[action.toggle] !== true } : { [action.set]: given(action.to) }
  return { visits: [...visits.slice(0, -1), { ...now, state: { ...now.state, ...state } }], note: '' }
}

export const afterLink = (project: CompiledProject, visits: readonly Visit[], view: string, params: Visit['params']): { visits: readonly Visit[]; note: string } =>
  ({ visits: [...visits, visit(project, view, params)], note: '' })

/** What a view shows: its example, with what the app already knows. */
export const propsOf = ({ params, state }: Visit, { props }: Fixture): Record<string, unknown> => ({ ...props, ...state, ...params })

/* A new prop of a view, and what its components need. */

/** A name that is not taken: `users`, `users2`. */
export function freeName(name: string, taken: readonly string[]): string {
  let result = name
  for (let count = 2; taken.includes(result); count++) result = `${name}${count}`
  return result
}
