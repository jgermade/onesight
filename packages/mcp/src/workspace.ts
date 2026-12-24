import { createHash } from 'node:crypto'
import type { ComponentSource, Operation, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import { OperationError, applyOperations, projectFiles } from '@onesight/core'
import { loadProject, writeFiles } from './files.js'

type Queue = <T>(task: () => Promise<T>) => Promise<T>

const queues = new Map<string, Queue>()

/** One queue per directory, shared by every server and by the editor. */
export function queueOf(directory: string): Queue {
  const queue = queues.get(directory) ?? serialized()
  queues.set(directory, queue)
  return queue
}

/** Runs one task at a time, so that two calls never overwrite each other. */
function serialized(): Queue {
  let last: Promise<unknown> = Promise.resolve()
  return (task) => {
    const next = last.then(task)
    last = next.catch(() => undefined)
    return next
  }
}

export function revisionOf({ html, css, fixtures }: ComponentSource): string {
  return createHash('sha256').update(JSON.stringify([html, css, fixtures])).digest('hex').slice(0, 12)
}

/** Whole texts, not only the difference: a step is undone only if nobody touched its files. */
interface Step {
  readonly component: string
  readonly files: ReadonlyMap<string, { readonly before: string | null; readonly after: string | null }>
}

const MAX_STEPS = 200
/** Changes made through this process, by the editor or by an MCP client. */
const histories = new Map<string, { undo: Step[]; redo: Step[] }>()

function historyOf(directory: string): { undo: Step[]; redo: Step[] } {
  const history = histories.get(directory) ?? { undo: [], redo: [] }
  histories.set(directory, history)
  return history
}

export type Change =
  | { readonly ok: true; readonly project: ProjectSource; readonly files: readonly string[] }
  | {
      readonly ok: false
      readonly reason: 'conflict' | 'missing' | 'invalid'
      readonly project: ProjectSource
      readonly message: string
      readonly introduced?: readonly ProjectDiagnostic[]
    }

/** Applies and saves operations, all or none. Call it inside the queue of the directory. */
export async function applyChange(
  directory: string, component: string, revision: string | undefined, operations: readonly Operation[],
): Promise<Change> {
  const project = await loadProject(directory)
  const source = Object.hasOwn(project.components, component) ? project.components[component]! : undefined
  if (source && revision !== revisionOf(source)) {
    const message = revision === undefined ? 'The revision is missing.' : `"${component}" has changed since that revision.`
    return { ok: false, reason: 'conflict', project, message }
  }
  if (!source && operations[0]?.op !== 'create') {
    return { ok: false, reason: 'missing', project, message: `There is no component "${component}".` }
  }
  let result
  try {
    result = applyOperations(project, component, operations)
  } catch (error) {
    if (!(error instanceof OperationError)) throw error
    const message = `Operation ${error.index + 1} (${operations[error.index]!.op}) failed: ${error.message}`
    return { ok: false, reason: 'invalid', project, message }
  }
  if (result.introduced.length > 0) {
    return { ok: false, reason: 'invalid', project: result.project, message: 'The operations leave errors.', introduced: result.introduced }
  }
  const before = projectFiles(project)
  const after = projectFiles(result.project)
  const files = [...new Set(result.edits.map(({ file }) => file))]
  if (files.length > 0) {
    await writeFiles(directory, new Map(files.map((file) => [file, after.get(file) ?? null])))
    const history = historyOf(directory)
    history.undo.push({
      component, files: new Map(files.map((file) => [file, { before: before.get(file) ?? null, after: after.get(file) ?? null }])),
    })
    if (history.undo.length > MAX_STEPS) history.undo.shift()
    history.redo = []
  }
  return { ok: true, project: result.project, files }
}

export type StepResult = { readonly ok: true; readonly component: string } | { readonly ok: false; readonly message: string }

/** Undoes or redoes the last step. Call it inside the queue of the directory. */
export async function takeStep(directory: string, direction: 'undo' | 'redo'): Promise<StepResult> {
  const history = historyOf(directory)
  const step = history[direction].at(-1)
  if (!step) return { ok: false, message: `There is nothing to ${direction}.` }
  const [from, to] = direction === 'undo' ? (['after', 'before'] as const) : (['before', 'after'] as const)
  const current = projectFiles(await loadProject(directory))
  const changed = [...step.files].find(([file, texts]) => (current.get(file) ?? null) !== texts[from])
  if (changed) {
    // The steps under it start from files that no longer exist either.
    history[direction] = []
    return { ok: false, message: `${changed[0]} was changed outside the editor, so there is nothing safe to ${direction}.` }
  }
  await writeFiles(directory, new Map([...step.files].map(([file, texts]) => [file, texts[to]])))
  history[direction].pop()
  history[direction === 'undo' ? 'redo' : 'undo'].push(step)
  return { ok: true, component: step.component }
}

/** What the editor needs to show a project and change it. */
export interface ProjectState {
  readonly project: ProjectSource
  readonly revisions: Readonly<Record<string, string>>
  /** Component that the next step would change. */
  readonly undo: string | null
  readonly redo: string | null
}

export async function readState(directory: string): Promise<ProjectState> {
  const project = await loadProject(directory)
  const { undo, redo } = historyOf(directory)
  return {
    project,
    revisions: Object.fromEntries(Object.entries(project.components).map(([name, source]) => [name, revisionOf(source)])),
    undo: undo.at(-1)?.component ?? null,
    redo: redo.at(-1)?.component ?? null,
  }
}
