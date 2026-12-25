import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import type { ComponentSource, DataPath, DesignValue, ListChange, Operation, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import {
  ContentError, FormatError, OperationError, applyOperations, changedList, countUses, designValues, introducedProblems, projectFiles, readContent,
  setDesignValue,
} from '@onesight/core'
import type { Scalar } from './content.js'
import { TextError, loadContent, replaceItem, replaceValue, withValue } from './content.js'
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
    remember(directory, {
      component, files: new Map(files.map((file) => [file, { before: before.get(file) ?? null, after: after.get(file) ?? null }])),
    })
  }
  return { ok: true, project: result.project, files }
}

function remember(directory: string, step: Step): void {
  const history = historyOf(directory)
  history.undo.push(step)
  if (history.undo.length > MAX_STEPS) history.undo.shift()
  history.redo = []
}

export interface TextChange {
  readonly language: string
  readonly file: string
  readonly key: DataPath
  /** The value it had for who changes it: it is not saved over another one. */
  readonly before: Scalar
  readonly value: Scalar
}

/** Changes one value of the texts of the site. See `applyTexts`. */
export const applyText = (directory: string, component: string, change: TextChange): Promise<Change> => applyTexts(directory, component, [change])

/**
 * Changes values of the texts of the site, all or none, in one step. `component` is where they
 * were changed, for the history. Call it inside the queue of the directory.
 */
export async function applyTexts(directory: string, component: string, changes: readonly TextChange[]): Promise<Change> {
  const project = await loadProject(directory)
  const refuse = (reason: 'conflict' | 'missing' | 'invalid', message: string): Change => ({ ok: false, reason, project, message })
  const loaded = await loadContent(directory)
  let content = loaded.data
  const written = new Map<string, { before: string; after: string }>()
  const names = new Set<string>()
  for (const { language, file, key, before, value } of changes) {
    const source = loaded.files[language]?.get(file)
    let current: unknown
    try {
      current = readContent({ file, key }, content, language)
    } catch (error) {
      if (error instanceof ContentError) return refuse('missing', error.message)
      throw error
    }
    if (!source || !content) return refuse('missing', `There is no content file "${file}".`)
    if (current !== before) return refuse('conflict', 'The text changed at the same time, so your change was not saved.')
    if (typeof value !== typeof current) return refuse('invalid', `"${key.join('.')}" is a ${typeof current}.`)
    if (value === current) continue
    const values = content.files[language]!
    content = { ...content, files: { ...content.files, [language]: { ...values, [file]: withValue(values[file], key, value) } } }
    try {
      written.set(source.path, { before: source.text, after: replaceValue(written.get(source.path)?.after ?? source.text, key, value) })
    } catch (error) {
      if (error instanceof TextError) return refuse('invalid', error.message)
      throw error
    }
    names.add(`${language}/${file}`)
  }
  if (!content || written.size === 0) return { ok: true, project, files: [] }
  const changed: ProjectSource = { ...project, content }
  const introduced = introducedProblems(project, changed)
  if (introduced.length > 0) return { ok: false, reason: 'invalid', project: changed, message: 'The text leaves errors.', introduced }
  await writeFiles(directory, new Map([...written].map(([path, { after }]) => [path, after])))
  remember(directory, { component, files: written })
  return { ok: true, project: changed, files: [...names] }
}

export interface ItemChange {
  readonly file: string
  /** The list. */
  readonly key: DataPath
  /** How many items it had for who changes it. */
  readonly count: number
  readonly change: ListChange
}

/** Changes one item of a list of the texts, in every language. Call it inside the queue of the directory. */
export async function applyItem(directory: string, component: string, { file, key, count, change }: ItemChange): Promise<Change> {
  const project = await loadProject(directory)
  const refuse = (reason: 'conflict' | 'missing' | 'invalid', message: string): Change => ({ ok: false, reason, project, message })
  const { data: content, files } = await loadContent(directory)
  if (!content) return refuse('missing', `There is no content file "${file}".`)
  if ([change.index, change.kind === 'move' ? change.to : 0].some((index) => index < 0 || index >= count)) return refuse('invalid', 'There is no such item.')
  const values: Record<string, Record<string, unknown>> = {}
  const written = new Map<string, { before: string; after: string }>()
  for (const language of content.languages) {
    const source = files[language]?.get(file)
    let list: unknown
    try {
      list = readContent({ file, key }, content, language)
    } catch (error) {
      if (error instanceof ContentError) return refuse('missing', `${language}: ${error.message}`)
      throw error
    }
    if (!source || !Array.isArray(list)) return refuse('missing', `${language}: "${key.join('.')}" is not a list.`)
    if (list.length !== count) return refuse('conflict', `The list has ${list.length} items in "${language}" and not ${count}, so nothing was changed.`)
    const data = content.files[language]!
    values[language] = { ...data, [file]: withValue(data[file], key, changedList(list, change)) }
    try {
      written.set(source.path, { before: source.text, after: replaceItem(source.text, key, change) })
    } catch (error) {
      if (error instanceof TextError) return refuse('invalid', `${language}: ${error.message}`)
      throw error
    }
  }
  const changed: ProjectSource = { ...project, content: { ...content, files: { ...content.files, ...values } } }
  const introduced = introducedProblems(project, changed)
  if (introduced.length > 0) return { ok: false, reason: 'invalid', project: changed, message: 'The list leaves errors.', introduced }
  await writeFiles(directory, new Map([...written].map(([path, { after }]) => [path, after])))
  remember(directory, { component, files: written })
  return { ok: true, project: changed, files: content.languages.map((language) => `${language}/${file}`) }
}

export interface ValueChange {
  readonly name: string
  /** The value it had for who changes it, or `null` if it is new. */
  readonly before: string | null
  /** `null` takes it away. */
  readonly value: string | null
}

const TOKENS = 'tokens.css'
/** In the history, where a component has its name. */
export const VALUES = 'the design values'

/** A value of the design system, with the file that gives it. */
export interface KnownValue extends DesignValue {
  readonly file: string
  /** How many times the components and the styles of the site use it. */
  readonly uses: number
}

/** The values of the design system. Over the ones of the site, the ones of `tokens.css` win. */
export function knownValues(project: ProjectSource, sources: ReadonlyMap<string, string>): KnownValue[] {
  const found = new Map<string, { value: string; file: string }>()
  for (const [file, css] of [...sources, [TOKENS, project.tokens] as const]) {
    for (const { name, value } of valuesIn(css)) found.set(name, { value, file })
  }
  const styles = [project.tokens, ...sources.values(), ...Object.values(project.components).map(({ css }) => css)].join('\n')
  return [...found].map(([name, { value, file }]) => ({ name, value, file, uses: countUses(styles, name) }))
}

/** What is wrong in a file is told with the rest of its problems. */
function valuesIn(css: string): DesignValue[] {
  try {
    return designValues(css)
  } catch {
    return []
  }
}

/**
 * Changes values of the design system, all or none, in one step: each one in the file that gives
 * it. A new one goes to `tokens.css` or, if only the site has values, next to them. `sources` are
 * the styles of the site. Call it inside the queue of the directory.
 */
export async function applyValues(
  directory: string, sources: ReadonlyMap<string, string>, changes: readonly ValueChange[],
): Promise<Change> {
  const project = await loadProject(directory)
  const refuse = (reason: 'conflict' | 'missing' | 'invalid', message: string): Change => ({ ok: false, reason, project, message })
  const texts = new Map([[TOKENS, project.tokens], ...sources])
  const known = new Map(knownValues(project, sources).map((value) => [value.name, value]))
  const home = valuesIn(project.tokens).length > 0 ? TOKENS
    : [...sources].map(([file, css]) => ({ file, count: valuesIn(css).length })).sort((a, b) => b.count - a.count).find(({ count }) => count > 0)?.file ?? TOKENS
  for (const { name, before, value } of changes) {
    const current = known.get(name)
    if ((current?.value ?? null) !== before) {
      return refuse('conflict', before === null ? `There is already a value with the name "${name}".` : `"${name}" changed at the same time, so your change was not saved.`)
    }
    if (value === null && current && current.uses > 0) return refuse('invalid', `"${name}" is used ${current.uses} times. Change those first.`)
    const file = current?.file ?? home
    try {
      texts.set(file, setDesignValue(texts.get(file)!, name, value))
    } catch (error) {
      if (error instanceof FormatError) return refuse('invalid', error.message)
      throw error
    }
  }
  const written = new Map([...texts].flatMap(([file, after]) => {
    const before = file === TOKENS ? project.tokens : sources.get(file)!
    return before === after ? [] : [[file, { before, after }] as const]
  }))
  const changed = { ...project, tokens: texts.get(TOKENS)! }
  if (written.size === 0) return { ok: true, project, files: [] }
  await writeFiles(directory, new Map([...written].map(([file, { after }]) => [file, after])))
  remember(directory, { component: VALUES, files: written })
  return { ok: true, project: changed, files: [...written.keys()].map((file) => (isAbsolute(file) ? relative(directory, file) : file)) }
}

export type StepResult = { readonly ok: true; readonly component: string } | { readonly ok: false; readonly message: string }

/** Undoes or redoes the last step. Call it inside the queue of the directory. */
export async function takeStep(directory: string, direction: 'undo' | 'redo'): Promise<StepResult> {
  const history = historyOf(directory)
  const step = history[direction].at(-1)
  if (!step) return { ok: false, message: `There is nothing to ${direction}.` }
  const [from, to] = direction === 'undo' ? (['after', 'before'] as const) : (['before', 'after'] as const)
  const current = projectFiles(await loadProject(directory))
  // The texts of the site are not files of the project.
  const textNow = async (file: string): Promise<string | null> =>
    current.get(file) ?? (isAbsolute(file) ? await readFile(file, 'utf8').catch(() => null) : null)
  const now = new Map(await Promise.all([...step.files.keys()].map(async (file) => [file, await textNow(file)] as const)))
  const changed = [...step.files].find(([file, texts]) => now.get(file) !== texts[from])
  if (changed) {
    // The steps under it start from files that no longer exist either.
    history[direction] = []
    return { ok: false, message: `${isAbsolute(changed[0]) ? relative(directory, changed[0]) : changed[0]} was changed outside the editor, so there is nothing safe to ${direction}.` }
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
