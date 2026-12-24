import type { CompiledProject, Operation, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import { compileProject } from '@onesight/core'
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'

export interface Fixture {
  readonly props: Readonly<Record<string, unknown>>
  readonly slots?: Readonly<Record<string, string>>
}

/** Answer of the local server. */
interface State {
  readonly project: ProjectSource
  readonly revisions: Readonly<Record<string, string>>
  readonly undo: string | null
  readonly redo: string | null
}

/** The project in the components directory: kept up to date, and changed by operations. */
export function useProject() {
  const state = shallowRef<State>()
  /** The last project without errors: what the canvas shows meanwhile. */
  const compiled = shallowRef<{ source: ProjectSource; project: CompiledProject }>()
  const diagnostics = shallowRef<readonly ProjectDiagnostic[]>([])
  const connected = ref(true)
  /** Why the last change was not saved. */
  const problem = ref<string>()
  let events: EventSource | undefined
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
      const response = await fetch('/api/project')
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
        answer = await response.json()
      } catch {
        connected.value = false
        problem.value = 'The change was not saved: there is no connection.'
        return undefined
      }
      if ('error' in answer) {
        problem.value = response.status === 409 && path === '/api/ops'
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

  function apply(component: string, ops: readonly Operation[]): Promise<string | undefined> {
    return send('/api/ops', () => ({ component, revision: state.value?.revisions[component], ops }))
  }

  onMounted(() => {
    events = new EventSource('/api/events')
    // Also after a reconnection, when changes may have been missed.
    events.addEventListener('open', () => void load())
    events.addEventListener('change', () => void load())
    events.addEventListener('error', () => { connected.value = false })
  })
  onUnmounted(() => events?.close())
  return {
    source: computed(() => state.value?.project),
    undoable: computed(() => state.value?.undo ?? undefined),
    redoable: computed(() => state.value?.redo ?? undefined),
    compiled, diagnostics, connected, problem, apply,
    /** Both give the component that changed. */
    undo: () => send('/api/undo', () => ({})),
    redo: () => send('/api/redo', () => ({})),
  }
}

export function fixturesOf(source: ProjectSource, component: string): Record<string, Fixture> {
  return JSON.parse(source.components[component]!.fixtures) as Record<string, Fixture>
}
