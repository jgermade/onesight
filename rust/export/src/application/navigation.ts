// Generated from views.json. Do not edit.
import { computed, ref, shallowRef } from 'vue'
__IMPORTS__
__LANGUAGES__
/** What each view takes from who goes to it. */
__PARAMS__
type Values = Record<string, unknown>
type ParamsOf<V extends View> = Record<never, never> extends ViewParams[V] ? [params?: ViewParams[V]] : [params: ViewParams[V]]
interface Texts { title?: string; description?: string; props: object; loading?: object; error?: object }
type Action = { go: string; with?: Values } | { toggle: string } | { set: string; to: unknown }

/** What the code of a view can do. */
export interface Actions {
  go: typeof go
  back: typeof back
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

const views: Record<View, { data: Record<string, Texts>; props: readonly string[]; state: Values; on: Record<string, Action> }> = {
__VIEWS__}

export interface Visit {
  readonly id: number
  readonly view: View
  readonly params: Values
  readonly state: Values
  readonly data: Values
  readonly status: 'ready' | 'loading' | 'error'
}
/** Where the user has been. The last one is where they are. */
const visits = shallowRef<readonly Visit[]>([])
export const now = computed(() => visits.value.at(-1))
export const canGoBack = computed(() => visits.value.length > 1)
/** While the data of the next view is not there. */
export const isLoading = ref(false)
export const language = ref<Language>(languages[0])

let count = 0
let latest = 0
const isPromise = (value: unknown): value is Promise<Values> => typeof (value as Promise<Values> | undefined)?.then === 'function'
const after = (value: Values | Promise<Values> | undefined, next: (value: Values) => Values | Promise<Values>): Values | Promise<Values> =>
  isPromise(value) ? value.then(next) : next(value ?? {})
const change = (id: number, next: (visit: Visit) => Visit): void => { visits.value = visits.value.map((visit) => (visit.id === id ? next(visit) : visit)) }
const pick = (view: View, values: Values): Values => Object.fromEntries(Object.entries(values).filter(([name]) => views[view].props.includes(name)))

export const actionsFor = ({ id, view }: Pick<Visit, 'id' | 'view'>): Actions => ({
  go, back,
  reload: async () => { if (now.value?.id === id) await open(now.value) },
  set: (values) => {
    const isState = (name: string): boolean => Object.hasOwn(views[view].state, name)
    const of = (wanted: boolean): Values => Object.fromEntries(Object.entries(values).filter(([name]) => isState(name) === wanted))
    change(id, (visit) => ({ ...visit, state: { ...visit.state, ...of(true) }, data: { ...visit.data, ...of(false) } }))
  },
})
export const contextOf = (visit: Visit): CodeContext =>
  ({ language: language.value, params: visit.params, data: { ...visit.data, ...visit.state, ...visit.params }, actions: actionsFor(visit) })
/** What the component of a view takes. */
export const propsOf = ({ data, state, params }: Visit): Values => ({ ...data, ...state, ...params })

/** Shows a view when its data is there. A view without code, or whose code does not wait, is shown at once. */
async function open(visit: Visit): Promise<void> {
  const turn = ++latest
  const { view } = visit
  const texts = views[view].data[language.value]!
  const show = (data: object, status: Visit['status']): void => {
    if (turn !== latest) return
    const next = { ...visit, data: data as Values, status }
    if (visits.value.some(({ id }) => id === visit.id)) change(visit.id, (last) => ({ ...next, state: last.state }))
    else visits.value = [...visits.value, next]
  }
  isLoading.value = false
  try {
    const context = contextOf({ ...visit, data: texts.props as Values })
    const given = after(shared?.load?.({ view, language: language.value, actions: context.actions }), (all) => {
      const data = { ...texts.props, ...pick(view, all) }
      return after(codeOf(view).load?.({ ...context, data: { ...context.data, ...pick(view, all) } }), (own) => ({ ...data, ...own }))
    })
    if (!isPromise(given)) return show(given, 'ready')
    isLoading.value = true
    if (texts.loading && visit.status !== 'ready') show(texts.loading, 'loading')
    show(await given, 'ready')
  } catch (error) {
    if (turn !== latest) return
    if (texts.error) show(texts.error, 'error')
    console.error(error)
  } finally {
    if (turn === latest) isLoading.value = false
  }
}

const visitTo = (view: View, params: Values): Visit => ({ id: ++count, view, params, state: views[view].state, data: {}, status: 'loading' })

/** Goes to a view, as `go('team', { id })`. */
export function go<V extends View>(view: V, ...[params]: ParamsOf<V>): Promise<void> {
  return open(visitTo(view, params ?? {}))
}

/** To the one before, as it was. */
export function back(): void {
  if (visits.value.length < 2) return
  latest++
  isLoading.value = false
  visits.value = visits.value.slice(0, -1)
  if (now.value!.status !== 'ready') void open(now.value!)
}

/** Begins again in a view, or in the first one, with nothing to go back to: after signing in, for example. */
export function restart<V extends View = typeof start>(...[view, params]: [view?: V, params?: ViewParams[V]]): Promise<void> {
  visits.value = []
  return open(visitTo(view ?? start, params ?? {}))
}
const start = __START__

/** Changes the language, with the texts and the data of what is shown. */
export async function speak(wanted: Language): Promise<void> {
  language.value = wanted
  // The others are asked again when the user comes back.
  visits.value = visits.value.map((visit) => (visit === now.value ? visit : { ...visit, status: 'loading' }))
  if (now.value) await open(now.value)
}

/** What an event of a view does: what `views.json` says or, if it says nothing, the code of the user. */
export async function hear(visit: Visit, event: string, given: readonly unknown[]): Promise<void> {
  const action = views[visit.view].on[event]
  const read = (value: unknown): unknown => (value === '$value' ? given[0] : value)
  if (!action) {
    const handler = codeOf(visit.view).on?.[event]
    if (!handler) return console.warn(`Nothing hears "${event}" of ${visit.view}.`)
    return handler(...given, contextOf(visit))
  }
  if ('go' in action) return open(visitTo(action.go as View, Object.fromEntries(Object.entries(action.with ?? {}).map(([name, value]) => [name, read(value)]))))
  const { set } = actionsFor(visit)
  set('toggle' in action ? { [action.toggle]: visit.state[action.toggle] !== true } : { [action.set]: read(action.to) })
}

/** The attributes of a link to a view, which looks different in that view. */
export function linkTo<V extends View>(view: V, ...given: ParamsOf<V>): { href: string; onClick: (event: MouseEvent) => void; 'aria-current': 'page' | undefined } {
  const params: Values = given[0] ?? {}
  const isHere = now.value?.view === view && Object.entries(params).every(([name, value]) => now.value!.params[name] === value)
  return {
    href: `#${view}`,
    onClick: (event) => {
      event.preventDefault()
      void go(view, ...given)
    },
    'aria-current': isHere ? 'page' : undefined,
  }
}

export const headOf = (visit: Visit): { title?: string; description?: string } =>
  ({ ...views[visit.view].data[language.value], ...codeOf(visit.view).head?.(contextOf(visit)) })
/** The events of a view, as Vue hears them. */
export const listenersOf = (visit: Visit, events: readonly string[]): Record<string, (...given: unknown[]) => void> =>
  Object.fromEntries(events.map((event) => [`on${event.charAt(0).toUpperCase()}${event.slice(1)}`, (...given: unknown[]) => void hear(now.value?.id === visit.id ? now.value : visit, event, given)]))
