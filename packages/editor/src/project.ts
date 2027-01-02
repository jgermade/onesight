import { leftOut } from './api'
import type { CompiledProject, DataPath, ListChange, NodePath, Operation, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import { compileProject, readContent } from '@onesight/core'
import { cell, derived } from './derive'

/** The site that the components are for. */
export interface Site {
  readonly styles: string
  readonly margin: number | null
  readonly problems: readonly string[]
  readonly hasImages: boolean
}

/** Answer of the local server. */
interface State {
  readonly project: ProjectSource
  readonly revisions: Readonly<Record<string, string>>
  readonly undo: string | null
  readonly redo: string | null
  readonly site: Site
  readonly values: readonly DesignValue[]
  readonly brand: Brand | null
  readonly self: Self
  /** The app that is exported, if it is known. */
  readonly app: string | null
}

/** What is open in this window. */
export interface Self {
  readonly name: string
  readonly isBrand: boolean
  /** The screen with every project, if it was opened from there. */
  readonly home: string | null
}

/** What the project shares with others. */
export interface Brand {
  readonly name: string
  readonly directory: string
  /** The ones that the project does not replace. */
  readonly components: readonly string[]
  readonly images: readonly string[]
}
export type BrandAction =
  | { readonly action: 'create'; readonly name: string }
  | { readonly action: 'use'; readonly path: string }
  | { readonly action: 'share'; readonly component?: string; readonly values?: readonly string[] }
  | { readonly action: 'copy'; readonly component: string }

/** A color, a space or a font of the design system. */
export interface DesignValue {
  readonly name: string
  readonly value: string
  /** How many times it is used. */
  readonly uses: number
  readonly place: 'project' | 'brand' | 'site'
  /** What it would be without the one of the project. */
  readonly brandValue?: string
}

export interface ValueChange {
  readonly name: string
  readonly before: string | null
  /** `null` takes it away. */
  readonly value: string | null
  /** Gives a value of the brand another one only in this app. */
  readonly here?: boolean
}

export type NamedKind = 'value' | 'component'
/** A name that changes, or goes away, everywhere it is used. */
export type NameChange =
  | { readonly action: 'rename'; readonly kind: NamedKind; readonly name: string; readonly to: string }
  | { readonly action: 'replace'; readonly name: string; readonly to: string }
  | { readonly action: 'remove'; readonly kind: NamedKind; readonly name: string }

/** Where a name is used. */
export interface Uses {
  readonly count: number
  readonly components: readonly string[]
  readonly isCopy: boolean
  readonly projects: readonly string[]
  readonly outside: readonly string[]
}

/** What this window shows, for the `get_selection` tool. */
export interface View {
  readonly component: string
  readonly revision: string
  readonly node: NodePath | null
  readonly fixture: string
  readonly language: string | null
  readonly width: number | null
}

/** A change of one text of the site. */
export interface TextChange {
  readonly language: string
  readonly file: string
  readonly key: DataPath
  readonly before: string | number
  readonly value: string | number
}

/**
 * Every editor has the same address, and a browser only has 6 connections with it. Each window uses one
 * to follow the changes, so with more than these, the ones that are not seen leave it.
 */
const MANY = 3
const WINDOW = 'onesight-window'
const countWindows = async (): Promise<number> => {
  const { held = [] } = (await navigator.locks?.query()) ?? {}
  return held.filter(({ name }) => name === WINDOW).length
}

/** The project in the components directory: kept up to date, and changed by operations. */
export function useProject() {
  const state = cell<State>()
  /** The last project without errors: what the canvas shows meanwhile. */
  const compiled = cell<{ source: ProjectSource; project: CompiledProject }>()
  const diagnostics = cell<readonly ProjectDiagnostic[]>([])
  const connected = cell(true)
  /** Why the last change was not saved. */
  const problem = cell<string>()
  let latest = 0
  let pending: Promise<unknown> = Promise.resolve()

  function show(next: State): void {
    const result = compileProject(next.project)
    state.value = next
    diagnostics.value = result.ok ? [] : result.diagnostics
    if (result.ok) compiled.value = { source: next.project, project: result.project }
  }

  async function load(): Promise<void> {
    const request = ++latest
    let next: State
    try {
      const response = await fetch('api/project')
      if (leftOut(response)) return
      if (!response.ok) throw new Error(response.statusText)
      next = (await response.json()) as State
    } catch {
      if (request === latest) connected.value = false
      return
    }
    // A slower, older answer must not replace a newer one.
    if (request !== latest) return
    connected.value = true
    // The files also change after a change from here, which is already shown.
    if (JSON.stringify(next) !== JSON.stringify(state.value)) show(next)
  }

  /** Sends one change after another: each needs the revision that the previous one left. */
  function send(path: string, body: () => unknown): Promise<string | undefined> {
    const task = async (): Promise<string | undefined> => {
      problem.value = undefined
      let response: Response
      let answer: (State & { component: string }) | { error: string }
      try {
        response = await fetch(path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body()),
        })
        if (leftOut(response)) return undefined
        answer = await response.json()
      } catch {
        connected.value = false
        problem.value = 'The change was not saved: there is no connection.'
        return undefined
      }
      if ('error' in answer) {
        problem.value = response.status === 409 && path === 'api/ops'
          ? 'The component changed at the same time, so your change was not saved. Try again.'
          : answer.error
        await load()
        return undefined
      }
      latest++
      const { component, ...next } = answer
      show(next)
      return component
    }
    const result = pending.then(task)
    pending = result
    return result
  }

  /** With a function, the operations start from what the changes before them left. */
  function apply(component: string, ops: readonly Operation[] | ((project: ProjectSource) => Operation[]), isForBrand = false): Promise<string | undefined> {
    return send('api/ops', () => ({
      component, ...(isForBrand && { brand: true }), revision: state.value?.revisions[component],
      ops: typeof ops === 'function' ? ops(state.value!.project) : ops,
    }))
  }

  let lastText: TextChange | undefined

  async function setText(component: string, change: TextChange): Promise<string | undefined> {
    const addressOf = ({ language, file, key }: TextChange): string => JSON.stringify([language, file, key])
    const saved = await send('api/text', () => {
      // Typed while the previous change of the same text was on its way: it goes after that
      // one. Over a change of somebody else, it is still refused.
      const isNext = lastText && addressOf(lastText) === addressOf(change) && lastText.before === change.before
      const before = isNext && currentText(change) === lastText!.value ? lastText!.value : change.before
      return { component, changes: [{ ...change, before }] }
    })
    if (saved !== undefined) lastText = change
    return saved
  }

  /** Changes several texts in one step. */
  function setTexts(component: string, changes: readonly TextChange[]): Promise<string | undefined> {
    return send('api/text', () => ({ component, changes }))
  }

  /** Saves a file next to another image of the site, and gives its address. */
  async function addImage(file: Blob, name: string, near: string | undefined, isForBrand = false): Promise<string | undefined> {
    problem.value = undefined
    try {
      const response = await fetch(`api/images?${new URLSearchParams({ name, ...(near && { near }), ...(isForBrand && { brand: '' }) })}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
      })
      const answer = (await response.json()) as { url: string } | { error: string }
      if ('url' in answer) return answer.url
      problem.value = answer.error
    } catch {
      problem.value = 'The image was not saved: there is no connection.'
    }
    return undefined
  }

  /** Changes an item of a list of the texts, in every language. */
  function setItem(component: string, change: { file: string; key: DataPath; count: number; change: ListChange }): Promise<string | undefined> {
    return send('api/item', () => ({ component, ...change }))
  }

  /** `base` is the one that the texts are in, if the project has none. */
  function addLanguage(change: { language: string; base?: string | undefined }): Promise<string | undefined> {
    return send('api/language', () => change)
  }

  /** Takes the texts of a node to the files of the site. */
  function makeTranslatable(component: string, node: NodePath): Promise<string | undefined> {
    return send('api/translatable', () => ({ component, revision: state.value?.revisions[component], node }))
  }

  function setValues(changes: readonly ValueChange[]): Promise<string | undefined> {
    return send('api/values', () => ({ changes }))
  }

  function setName(change: NameChange): Promise<string | undefined> {
    return send('api/name', () => change)
  }

  /** Without settings, the target is not exported any more. */
  function setExport(change: { target: string; settings: unknown }): Promise<string | undefined> {
    return send('api/export', () => change)
  }

  /** Says which app is exported, when several are in no other. */
  function chooseApp(app: string | null): Promise<string | undefined> {
    return send('api/app', () => ({ app }))
  }
  /** Turns a design with views into one with an app. */
  function turnDesign(): Promise<string | undefined> {
    return send('api/turn', () => ({}))
  }

  function setBrand(action: BrandAction): Promise<string | undefined> {
    return send('api/brand', () => action)
  }

  function currentText({ language, file, key }: TextChange): unknown {
    try {
      return readContent({ file, key }, state.value?.project.content, language)
    } catch {
      return undefined
    }
  }

  const client = crypto.randomUUID()
  let used = Date.now()
  let view: View | undefined
  let reporting = false
  let reported = true

  /** Tells the server what this window shows. One request at a time, so that the last one stays. */
  async function report(): Promise<void> {
    reported = false
    if (reporting) return
    reporting = true
    while (!reported && view) {
      reported = true
      const body = JSON.stringify({ client, used, ...view })
      // If it is lost, the connection is too, and it is sent again with the next one.
      await fetch('api/selection', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch(() => {})
    }
    reporting = false
  }
  function setView(next: View): void {
    view = next
    void report()
  }
  function onFocus(): void {
    used = Date.now()
    void report()
  }

  /** Follows the project until what it returns is called. */
  function connect(): () => void {
    let events: EventSource | undefined
    const follow = (): void => {
      if (events) return
      events = new EventSource(`api/events?client=${client}`)
      // Also after a reconnection, when changes may have been missed.
      events.addEventListener('open', () => {
        void load()
        void report()
      })
      events.addEventListener('change', () => void load())
      events.addEventListener('error', () => { connected.value = false })
    }
    const onVisibility = async (): Promise<void> => {
      const isCrowded = document.hidden && (await countWindows()) > MANY
      // It can be seen again in the meantime.
      if (!document.hidden) return follow()
      if (!isCrowded) return
      events?.close()
      events = undefined
    }
    const closing = new AbortController()
    // It is held until the window closes.
    void navigator.locks?.request(WINDOW, { mode: 'shared' }, () => new Promise<void>((done) => closing.signal.addEventListener('abort', () => done())))
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    follow()
    return () => {
      closing.abort()
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
      events?.close()
    }
  }
  return {
    source: derived(() => state.value?.project),
    siteStyles: derived(() => state.value?.site.styles ?? ''),
    siteMargin: derived(() => state.value?.site.margin ?? undefined),
    hasImages: derived(() => state.value?.site.hasImages ?? false),
    siteProblems: derived(() => state.value?.site.problems ?? []),
    designValues: derived(() => state.value?.values ?? []),
    brand: derived(() => state.value?.brand ?? undefined),
    self: derived(() => state.value?.self),
    published: derived(() => state.value?.app ?? undefined),
    revisions: derived(() => state.value?.revisions ?? {}),
    undoable: derived(() => state.value?.undo ?? undefined),
    redoable: derived(() => state.value?.redo ?? undefined),
    compiled, diagnostics, connected, problem, apply, setText, setTexts, setItem, addLanguage, makeTranslatable, setValues, setName, setBrand, setExport, chooseApp, turnDesign, addImage, setView, load, connect,
    /** Both give the component that changed. */
    undo: () => send('api/undo', () => ({})),
    redo: () => send('api/redo', () => ({})),
  }
}
