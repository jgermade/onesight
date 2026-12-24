import type { CompiledProject, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import { compileProject } from '@onesight/core'
import { onMounted, onUnmounted, ref, shallowRef } from 'vue'

export interface Fixture {
  readonly props: Readonly<Record<string, unknown>>
  readonly slots?: Readonly<Record<string, string>>
}

/** The project in the components directory, kept up to date while its files change. */
export function useProject() {
  const source = shallowRef<ProjectSource>()
  /** The last project without errors: what the canvas shows meanwhile. */
  const compiled = shallowRef<{ source: ProjectSource; project: CompiledProject }>()
  const diagnostics = shallowRef<readonly ProjectDiagnostic[]>([])
  const connected = ref(true)
  let events: EventSource | undefined
  let latest = 0

  async function load(): Promise<void> {
    const request = ++latest
    let next: ProjectSource
    try {
      const response = await fetch('/api/project')
      if (!response.ok) throw new Error(response.statusText)
      next = (await response.json()) as ProjectSource
    } catch {
      if (request === latest) connected.value = false
      return
    }
    // A slower, older answer must not replace a newer one.
    if (request !== latest) return
    connected.value = true
    const result = compileProject(next)
    source.value = next
    diagnostics.value = result.ok ? [] : result.diagnostics
    if (result.ok) compiled.value = { source: next, project: result.project }
  }

  onMounted(() => {
    events = new EventSource('/api/events')
    // Also after a reconnection, when changes may have been missed.
    events.addEventListener('open', () => void load())
    events.addEventListener('change', () => void load())
    events.addEventListener('error', () => { connected.value = false })
  })
  onUnmounted(() => events?.close())
  return { source, compiled, diagnostics, connected }
}

export function fixturesOf(source: ProjectSource, component: string): Record<string, Fixture> {
  return JSON.parse(source.components[component]!.fixtures) as Record<string, Fixture>
}
