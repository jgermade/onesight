// Generated from views.json. Do not edit.
// The same in every framework: where the user is, and what each view shows there.
__IMPORTS__
type Values = Record<string, unknown>
export type ParamsOf<V extends View> = Record<never, never> extends ViewParams[V] ? [params?: ViewParams[V]] : [params: ViewParams[V]]
interface Texts { title?: string; description?: string; props: object; loading?: object; error?: object }
type Action = { go: string; with?: Values } | { toggle: string } | { set: string; to: unknown }

/** What the code of a view can do. */
export interface Actions {
  go: typeof go
  back: typeof back
  restart: typeof restart
  speak: typeof speak
  /** Asks for the data of the view again. */
  reload: () => Promise<void>
  /** Changes what the view shows, by the name of its props. */
  set: (values: Values) => void
}
export interface CodeContext { language: Language; params: Values; data: Values; actions: Actions }
/** What the code of a view may have: see the types next to it. */
export interface Code {
  load?: (page: CodeContext) => Values | Promise<Values>
  head?: (page: CodeContext) => { title?: string; description?: string }
  on?: Record<string, (...given: any[]) => void | Promise<void>>
  use?: (page: CodeContext) => Values
}
const files = import.meta.glob<Code>('./*/*.code.ts', { eager: true })
/** What several views need, such as the ones of a header. */
const shared = import.meta.glob<{ load?: (page: { view: View; language: Language; actions: Actions }) => Values | Promise<Values> }>('./shared.code.ts', { eager: true })['./shared.code.ts']
export const codeOf = (view: View): Code => files[`./${view}/${view}.code.ts`] ?? {}

const views: Record<View, { data: Record<string, Texts>; props: readonly string[]; events: readonly string[]; state: Values; on: Record<string, Action> }> = {
__VIEWS__}

export interface Visit {
  readonly id: string
  readonly view: View
  readonly params: Values
  readonly state: Values
  readonly data: Values
  readonly status: 'ready' | 'loading' | 'error'
}
/** Everything that a framework has to draw. There is another one after each change. */
export interface Snapshot {
  /** Where the user is. */
  readonly now: Visit | undefined
  /** While the data of the next view is not there. */
  readonly isLoading: boolean
  readonly canGoBack: boolean
  readonly language: Language
}

/** What the browser keeps with an address: which visit it was, and how many there are before it. */
export interface Mark { readonly onesight: string; readonly depth: number }
export const markIn = (state: unknown): Mark | undefined => (typeof (state as Partial<Mark> | null)?.onesight === 'string' ? state as Mark : undefined)
/** How the addresses of the browser follow the views. Without addresses there is none. */
export interface Place {
  read: () => { address: string; mark: Mark | undefined }
  /** Says which visit the address that there is belongs to. */
  mark: (mark: Mark) => void
  write: (address: string, mark: Mark, isNew: boolean) => void
  back: () => void
  /** A router goes first, because it can say no, and the view comes after it. */
  travel?: (address: string, mark: Mark, isNew: boolean) => Promise<unknown>
  href?: (address: string) => string
}
let place: Place | undefined
/** The visits, and which one is shown. After going back, the next ones wait. */
let visits: readonly Visit[] = []
let at = -1
let snapshot: Snapshot = { now: undefined, isLoading: false, canGoBack: false, language: languages[0] }
const listeners = new Set<() => void>()
export const current = (): Snapshot => snapshot
export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const depthNow = (): number => place?.read().mark?.depth ?? 0
function tell(next: Partial<Snapshot> = {}): void {
  snapshot = { ...snapshot, ...next, now: visits[at], canGoBack: place ? depthNow() > 0 : at > 0 }
  const { now, isLoading, language } = snapshot
  const { title } = now ? headOf(now) : {}
  if (title) document.title = title
  if (language) document.documentElement.lang = language
  document.body.ariaBusy = isLoading ? 'true' : null
  for (const listener of listeners) listener()
}

/** Where each view was, to find it as it was. */
const places = new Map<string, number>()
/** A framework says when another view is drawn. */
export function arrive(): void {
  window.scrollTo(0, places.get(snapshot.now?.id ?? '') ?? 0)
}

let latest = 0
/** The visit whose data is on its way. */
let opening: { id: string; done: Promise<void> } | undefined
const newId = (): string => Math.random().toString(36).slice(2)
const isPromise = (value: unknown): value is Promise<Values> => typeof (value as Promise<Values> | undefined)?.then === 'function'
const after = (value: Values | Promise<Values> | undefined, next: (value: Values) => Values | Promise<Values>): Values | Promise<Values> =>
  isPromise(value) ? value.then(next) : next(value ?? {})
const change = (id: string, next: (visit: Visit) => Visit): void => {
  visits = visits.map((visit) => (visit.id === id ? next(visit) : visit))
  tell()
}
const pick = (view: View, values: Values): Values => Object.fromEntries(Object.entries(values).filter(([name]) => views[view].props.includes(name)))

const actionsFor = ({ id, view }: Pick<Visit, 'id' | 'view'>): Actions => ({
  go, back, restart, speak,
  reload: async () => { if (snapshot.now?.id === id) await open(snapshot.now, 'same') },
  set: (values) => {
    const isState = (name: string): boolean => Object.hasOwn(views[view].state, name)
    const of = (wanted: boolean): Values => Object.fromEntries(Object.entries(values).filter(([name]) => isState(name) === wanted))
    change(id, (visit) => ({ ...visit, state: { ...visit.state, ...of(true) }, data: { ...visit.data, ...of(false) } }))
  },
})
export const contextOf = (visit: Visit): CodeContext =>
  ({ language: snapshot.language, params: visit.params, data: { ...visit.data, ...visit.state, ...visit.params }, actions: actionsFor(visit) })
/** What the component of a view takes. */
export const propsOf = ({ data, state, params }: Visit): Values => ({ ...data, ...state, ...params })

const addressFor = ({ view, params }: Pick<Visit, 'view' | 'params'>): string => addressOf(view, snapshot.language, params as never)
/** Where a visit goes after the one that is shown. The same address again takes the place of the last one. */
function markFor(visit: Visit, way: Way): { mark: Mark; isNew: boolean } {
  const { now } = snapshot
  const isNew = way === 'new' && now !== undefined && !(place && addressFor(now) === addressFor(visit))
  return { mark: { onesight: visit.id, depth: way === 'first' || !now ? 0 : depthNow() + (isNew ? 1 : 0) }, isNew }
}

/** `new` goes after the one that is shown, `first` leaves none before, and `same` is one that is already there. */
export type Way = 'new' | 'first' | 'same'
/** Shows a view when its data is there. A view without code, or whose code does not wait, is shown at once. */
function open(visit: Visit, way: Way): Promise<void> {
  const mine = { id: visit.id, done: load(visit, way).finally(() => { if (opening === mine) opening = undefined }) }
  opening = mine
  return mine.done
}
async function load(visit: Visit, way: Way): Promise<void> {
  const turn = ++latest
  const { view } = visit
  const { language } = snapshot
  const texts = views[view].data[language]!
  let isThere = way === 'same'
  const show = (data: object, status: Visit['status'], isLoading: boolean): void => {
    if (turn !== latest) return
    const next = { ...visit, data: data as Values, status }
    if (snapshot.now && snapshot.now.id !== visit.id) places.set(snapshot.now.id, window.scrollY)
    if (isThere) {
      visits = visits.map((last) => (last.id === visit.id ? { ...next, state: last.state } : last))
      at = visits.findIndex(({ id }) => id === visit.id)
    } else {
      const { mark, isNew } = markFor(visit, way)
      visits = way === 'first' ? [next] : [...visits.slice(0, isNew ? at + 1 : Math.max(at, 0)), next]
      at = visits.length - 1
      isThere = true
      if (place && place.read().mark?.onesight !== visit.id) place.write(addressFor(visit), mark, isNew)
    }
    tell({ isLoading })
  }
  try {
    const context = contextOf({ ...visit, data: texts.props as Values })
    const given = after(shared?.load?.({ view, language, actions: context.actions }), (all) => {
      const known = pick(view, all)
      return after(codeOf(view).load?.({ ...context, data: { ...context.data, ...known } }), (own) => ({ ...texts.props, ...known, ...own }))
    })
    if (!isPromise(given)) return show(given, 'ready', false)
    if (texts.loading && visit.status !== 'ready') show(texts.loading, 'loading', true)
    else if (turn === latest) tell({ isLoading: true })
    show(await given, 'ready', false)
  } catch (error) {
    if (turn !== latest) return
    if (texts.error) show(texts.error, 'error', false)
    else tell({ isLoading: false })
    console.error(error)
  }
}

const visitTo = (view: View, params: Values, id = newId()): Visit => ({ id, view, params, state: views[view].state, data: {}, status: 'loading' })

/** The visit that a router was asked to go to. */
let waiting: { visit: Visit; way: Way } | undefined
async function travel(visit: Visit, way: Way): Promise<void> {
  if (!place?.travel) return open(visit, way)
  waiting = { visit, way }
  const { mark, isNew } = markFor(visit, way)
  await place.travel(addressFor(visit), mark, isNew)
  if (opening?.id === visit.id) await opening.done
}

/** Goes to a view, as `go('team', { id })`. */
export function go<V extends View>(view: V, ...[params]: ParamsOf<V>): Promise<void> {
  return travel(visitTo(view, params ?? {}), 'new')
}

/** To the one before, as it was. */
export function back(): void {
  if (!snapshot.canGoBack) return
  if (place) place.back()
  else returnTo(visits[at - 1]!)
}
function returnTo(visit: Visit): void {
  latest++
  if (snapshot.now) places.set(snapshot.now.id, window.scrollY)
  if (visit.status !== 'ready') return void open(visit, 'same')
  at = visits.indexOf(visit)
  tell({ isLoading: false })
}

/** Begins again in a view, or in the first one, with nothing to go back to: after signing in, for example. */
export function restart<V extends View = typeof start>(...[view, params]: [view?: V, params?: ViewParams[V]]): Promise<void> {
  return travel(visitTo(view ?? start, params ?? {}), 'first')
}
const start = __START__

/** Shows what the address of the browser says, when it did not change because of a view. It is false if it says nothing. */
export function follow(): boolean {
  if (!place) return false
  const { address, mark } = place.read()
  const { now, language } = snapshot
  if (mark && mark.onesight === now?.id) {
    // The user came back before the other one was there.
    if (opening && opening.id !== now.id) latest++
    tell({ isLoading: opening?.id === now.id && snapshot.isLoading })
    return true
  }
  if (!mark && now && address === addressFor(now)) {
    // A place in the same page, such as `#prices`.
    place.mark({ onesight: now.id, depth: 0 })
    return true
  }
  const found = viewAt(address)
  if (found && found.language !== language) {
    visits = visits.map((visit) => ({ ...visit, status: 'loading' }))
    snapshot = { ...snapshot, language: found.language }
  }
  const wanted = waiting?.visit.id === mark?.onesight ? waiting : undefined
  waiting = undefined
  if (wanted) return void open(wanted.visit, wanted.way), true
  const known = visits.find(({ id }) => id === mark?.onesight)
  if (known) return returnTo(known), true
  // An address of no view stays, with the view that says so if there is one.
  const lost = (Object.keys(views) as string[]).find((view) => view === 'not-found') as View | undefined
  const view = found?.view ?? lost
  if (!view) return false
  const visit = visitTo(view, found?.params ?? {}, mark?.onesight)
  // To find it when the user comes back.
  if (!mark) place.mark({ onesight: visit.id, depth: now ? 1 : 0 })
  void open(visit, 'new')
  return true
}

let isBegun = false
/** Shows the first view, or the one of the address. The component of the application calls it. */
export function begin(next?: Place): void {
  if (next) place = next
  if (isBegun) return void follow()
  isBegun = true
  if (!follow()) void restart()
}

/** Changes the language, with the texts and the data of what is shown. */
export async function speak(wanted: Language): Promise<void> {
  // The others are asked again when the user comes back.
  visits = visits.map((visit) => ({ ...visit, status: 'loading' }))
  snapshot = { ...snapshot, language: wanted }
  const { now } = snapshot
  if (!now) return
  place?.write(addressFor(now), { onesight: now.id, depth: depthNow() }, false)
  // What is there stays until the other comes.
  await open({ ...now, status: 'ready' }, 'same')
}

/** What an event of a view does: what `views.json` says or, if it says nothing, the code of the user. */
async function hear(visit: Visit, event: string, given: readonly unknown[]): Promise<void> {
  const action = views[visit.view].on[event]
  const read = (value: unknown): unknown => (value === '$value' ? given[0] : value)
  if (!action) {
    const handler = codeOf(visit.view).on?.[event]
    if (!handler) return console.warn(`Nothing hears "${event}" of ${visit.view}.`)
    return handler(...given, contextOf(visit))
  }
  if ('go' in action) return travel(visitTo(action.go as View, Object.fromEntries(Object.entries(action.with ?? {}).map(([name, value]) => [name, read(value)]))), 'new')
  const { set } = actionsFor(visit)
  set('toggle' in action ? { [action.toggle]: visit.state[action.toggle] !== true } : { [action.set]: read(action.to) })
}
/** What the component of a view calls for each of its events. */
export const listenersOf = ({ id, view }: Visit): Record<string, (...given: unknown[]) => void> =>
  Object.fromEntries(views[view].events.map((event) => [`on${event.charAt(0).toUpperCase()}${event.slice(1)}`, (...given: unknown[]) => {
    const visit = visits.find((other) => other.id === id)
    if (visit) void hear(visit, event, given)
  }]))

/** The attributes of a link to a view, which looks different in that view. */
export function linkIn({ now }: Snapshot, view: View, params: Values = {}): { href: string; 'aria-current': 'page' | undefined; follow: (event: MouseEvent) => void } {
  const isHere = now?.view === view && Object.entries(params).every(([name, value]) => now.params[name] === value)
  return {
    href: place ? (place.href ?? String)(addressFor({ view, params })) : `#${view}`,
    'aria-current': isHere ? 'page' : undefined,
    follow: (event) => {
      // With an address, it can be opened in another tab.
      if (event.defaultPrevented || place && (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return
      event.preventDefault()
      void travel(visitTo(view, params), 'new')
    },
  }
}

const headOf = (visit: Visit): { title?: string; description?: string } =>
  ({ ...views[visit.view].data[snapshot.language], ...codeOf(visit.view).head?.(contextOf(visit)) })
