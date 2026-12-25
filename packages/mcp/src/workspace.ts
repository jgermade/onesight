import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ComponentSource, DataPath, DesignValue, ListChange, Operation, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import {
  ContentError, FormatError, OperationError, applyOperations, changedList, countUses, designValues, introducedProblems, projectFiles, readContent,
  setDesignValue,
} from '@onesight/core'
import type { Scalar } from './content.js'
import { TextError, loadContent, replaceItem, replaceValue, withValue } from './content.js'
import type { Layers } from './files.js'
import { BRAND, loadLayers, loadProject, readBrandName, splitLayers, writeFiles } from './files.js'
import { SETTINGS, loadSettings } from './settings.js'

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
  /** The name that the component had before, if the step is to rename it. */
  readonly previous?: string | undefined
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
  const layers = await loadLayers(directory)
  const { project } = layers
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
    const steps = new Map<string, { before: string | null; after: string | null }>()
    for (const file of files) {
      if (file === TYPES) {
        const types = splitLayers(result.project.types, layers.brand?.types ?? '', layers.own.types)
        if (!types) return { ok: false, reason: 'invalid', project, message: 'Change the types of the brand and the ones of the project apart.' }
        if (types.over !== layers.own.types) steps.set(TYPES, { before: layers.own.types, after: types.over })
        if (layers.brand && types.under !== layers.brand.types) steps.set(join(layers.brand.directory, TYPES), { before: layers.brand.types, after: types.under })
      } else steps.set(placeOf(file, layers), { before: before.get(file) ?? null, after: after.get(file) ?? null })
    }
    await saveStep(directory, component, steps)
  }
  return { ok: true, project: result.project, files }
}

/** Where a file of a component is: in the project or in its brand. */
function placeOf(file: string, { own, brand }: Layers): string {
  const name = file.split('/')[0]!
  return brand && Object.hasOwn(brand.components, name) && !Object.hasOwn(own.components, name) ? join(brand.directory, file) : file
}

/** Writes files, and remembers how they were. */
async function saveStep(directory: string, component: string, files: Step['files'], previous?: string): Promise<void> {
  await writeFiles(directory, new Map([...files].map(([file, { after }]) => [file, after])))
  remember(directory, { component, files, previous })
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
  /** Gives a value of the brand another one only in this project. */
  readonly here?: boolean | undefined
}

const TOKENS = 'tokens.css'
const TYPES = 'types.ts'
/** In the history, where a component has its name. */
export const VALUES = 'the design values'

/** A value of the design system, with the file that gives it. */
export interface KnownValue extends DesignValue {
  readonly file: string
  readonly place: 'project' | 'brand' | 'site'
  /** What it would be without the one of the project. */
  readonly brandValue: string | undefined
  /** How many times the components and the styles of the site use it. */
  readonly uses: number
}

/** The values of the design system: the ones of the site, over them the ones of the brand, and then the ones of the project. */
export function knownValues({ project, own, brand }: Layers, sources: ReadonlyMap<string, string>): KnownValue[] {
  const found = new Map<string, { value: string; file: string; place: KnownValue['place'] }>()
  const brandValues = new Map(valuesIn(brand?.tokens ?? '').map(({ name, value }) => [name, value]))
  const add = (file: string, css: string, place: KnownValue['place']): void => {
    for (const { name, value } of valuesIn(css)) found.set(name, { value, file, place })
  }
  sources.forEach((css, file) => add(file, css, 'site'))
  if (brand) add(join(brand.directory, TOKENS), brand.tokens, 'brand')
  add(TOKENS, own.tokens, 'project')
  const styles = [project.tokens, ...sources.values(), ...Object.values(project.components).map(({ css }) => css)].join('\n')
  return [...found].map(([name, { value, file, place }]) => ({ name, value, file, place, brandValue: brandValues.get(name), uses: countUses(styles, name) }))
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
  const layers = await loadLayers(directory)
  const { project, own, brand } = layers
  const refuse = (reason: 'conflict' | 'missing' | 'invalid', message: string): Change => ({ ok: false, reason, project, message })
  const texts = new Map([[TOKENS, own.tokens], ...(brand ? [[join(brand.directory, TOKENS), brand.tokens] as const] : []), ...sources])
  const originals = new Map(texts)
  const known = new Map(knownValues(layers, sources).map((value) => [value.name, value]))
  const home = valuesIn(own.tokens).length > 0 ? TOKENS
    : [...sources].map(([file, css]) => ({ file, count: valuesIn(css).length })).sort((a, b) => b.count - a.count).find(({ count }) => count > 0)?.file ?? TOKENS
  for (const { name, before, value, here } of changes) {
    const current = known.get(name)
    if ((current?.value ?? null) !== before) {
      return refuse('conflict', before === null ? `There is already a value with the name "${name}".` : `"${name}" changed at the same time, so your change was not saved.`)
    }
    if (value === null && current) {
      if (current.place === 'brand') return refuse('invalid', `"${name}" is of the brand, and other projects can use it.`)
      // Without it, the one of the brand is back.
      if (current.uses > 0 && current.brandValue === undefined) return refuse('invalid', `"${name}" is used ${current.uses} times. Change those first.`)
    }
    const file = here ? TOKENS : current?.file ?? home
    try {
      texts.set(file, setDesignValue(texts.get(file)!, name, value))
    } catch (error) {
      if (error instanceof FormatError) return refuse('invalid', error.message)
      throw error
    }
  }
  return saveTexts(directory, project, VALUES, originals, texts)
}

/** Saves the texts that changed, in one step. */
export async function saveTexts(
  directory: string, project: ProjectSource, name: string, before: ReadonlyMap<string, string | null>, after: ReadonlyMap<string, string | null>,
  previous?: string,
): Promise<Change> {
  const written = new Map([...after].flatMap(([file, text]) => {
    const old = before.get(file) ?? null
    return old === text ? [] : [[file, { before: old, after: text }] as const]
  }))
  if (written.size === 0) return { ok: true, project, files: [] }
  await saveStep(directory, name, written, previous)
  return { ok: true, project: await loadProject(directory), files: [...written.keys()].map((file) => (isAbsolute(file) ? relative(directory, file) : file)) }
}

export type StepResult = { readonly ok: true; readonly component: string } | { readonly ok: false; readonly message: string }

/** Undoes or redoes the last step. Call it inside the queue of the directory. */
export async function takeStep(directory: string, direction: 'undo' | 'redo'): Promise<StepResult> {
  const history = historyOf(directory)
  const step = history[direction].at(-1)
  if (!step) return { ok: false, message: `There is nothing to ${direction}.` }
  const [from, to] = direction === 'undo' ? (['after', 'before'] as const) : (['before', 'after'] as const)
  const textNow = (file: string): Promise<string | null> => readFile(resolve(directory, file), 'utf8').catch(() => null)
  const now = new Map(await Promise.all([...step.files.keys()].map(async (file) => [file, await textNow(file)] as const)))
  const changed = [...step.files].find(([file, texts]) => (now.get(file) ?? '') !== (texts[from] ?? ''))
  if (changed) {
    // The steps under it start from files that no longer exist either.
    history[direction] = []
    return { ok: false, message: `${isAbsolute(changed[0]) ? relative(directory, changed[0]) : changed[0]} was changed outside the editor, so there is nothing safe to ${direction}.` }
  }
  await writeFiles(directory, new Map([...step.files].map(([file, texts]) => [file, texts[to]])))
  history[direction].pop()
  history[direction === 'undo' ? 'redo' : 'undo'].push(step)
  return { ok: true, component: direction === 'undo' ? step.previous ?? step.component : step.component }
}

/** What the editor needs to show a project and change it. */
export interface ProjectState {
  readonly project: ProjectSource
  readonly revisions: Readonly<Record<string, string>>
  /** Component that the next step would change. */
  readonly undo: string | null
  readonly redo: string | null
}

export async function readState(directory: string): Promise<{ state: ProjectState; layers: Layers }> {
  const layers = await loadLayers(directory)
  const { project } = layers
  const { undo, redo } = historyOf(directory)
  const state = {
    project,
    revisions: Object.fromEntries(Object.entries(project.components).map(([name, source]) => [name, revisionOf(source)])),
    undo: undo.at(-1)?.component ?? null,
    redo: redo.at(-1)?.component ?? null,
  }
  return { state, layers }
}

const PARTS = ['.html', '.css', '.fixtures.json'] as const
export const partsOf = (name: string, { html, css, fixtures }: ComponentSource): [string, string][] =>
  PARTS.map((part, index): [string, string] => [`${name}/${name}${part}`, [html, css, fixtures][index]!]).filter(([, text]) => text !== '')
const NO_BRAND = 'This project has no brand yet.'

/**
 * Moves to the brand a component or some values of the project, with the other values and
 * components that they need. Call it inside the queue of the directory.
 */
export async function shareWithBrand(
  directory: string, sources: ReadonlyMap<string, string>, wanted: { readonly component?: string | undefined; readonly values?: readonly string[] | undefined },
): Promise<Change> {
  const layers = await loadLayers(directory)
  const { project, own, brand } = layers
  const refuse = (reason: 'missing' | 'invalid', message: string): Change => ({ ok: false, reason, project, message })
  if (!brand) return refuse('missing', NO_BRAND)
  const names = new Set(wanted.component === undefined ? [] : [wanted.component])
  for (const name of names) {
    const source = Object.hasOwn(own.components, name) ? own.components[name] : undefined
    if (!source) return refuse('missing', `"${name}" is not a component of this project.`)
    // A set also gives what is added to it meanwhile.
    for (const other of Object.keys(own.components)) if (new RegExp(`<${other}[\\s/>]`).test(source.html)) names.add(other)
  }
  const known = new Map(knownValues(layers, sources).map((value) => [value.name, value]))
  const used = new Set([...wanted.values ?? [], ...[...names].flatMap((name) => variablesIn(own.components[name]!.css))])
  let tokens = { own: own.tokens, brand: brand.tokens }
  for (const name of used) {
    const value = known.get(name)
    if (!value) {
      if (wanted.values?.includes(name)) return refuse('missing', `There is no value "${name}".`)
      continue
    }
    if (value.place === 'site') return refuse('invalid', `"${name}" is in the styles of the site (${relative(directory, value.file)}), which other projects do not have. Create it in the design values first.`)
    if (value.place === 'brand') continue
    variablesIn(value.value).forEach((other) => used.add(other))
    tokens = { own: setDesignValue(tokens.own, name, null), brand: setDesignValue(tokens.brand, name, value.value) }
  }
  const shared = Object.fromEntries([...names].map((name) => [name, own.components[name]!]))
  const brandNow = { types: brand.types, tokens: brand.tokens, components: brand.components }
  const introduced = introducedProblems(brandNow, { ...brandNow, tokens: tokens.brand, components: { ...brand.components, ...shared } })
  if (introduced.length > 0) return { ok: false, reason: 'invalid', project, message: 'It needs something that the brand does not have.', introduced }
  const inBrand = (file: string): string => join(brand.directory, file)
  const before = new Map<string, string | null>([[TOKENS, own.tokens], [inBrand(TOKENS), brand.tokens]])
  const after = new Map<string, string | null>([[TOKENS, tokens.own], [inBrand(TOKENS), tokens.brand]])
  for (const [name, source] of Object.entries(shared)) {
    const old = Object.hasOwn(brand.components, name) ? partsOf(name, brand.components[name]!) : []
    for (const [file, text] of old) {
      before.set(inBrand(file), text)
      after.set(inBrand(file), null)
    }
    for (const [file, text] of partsOf(name, source)) {
      before.set(file, text)
      after.set(file, null)
      after.set(inBrand(file), text)
    }
  }
  return saveTexts(directory, project, wanted.component ?? VALUES, before, after)
}
export const variablesIn = (css: string): string[] => [...css.matchAll(/var\(\s*(--[\w-]+)/g)].map(([, name]) => name!)

/** Gives the project a copy of its own of a component of the brand. Call it inside the queue of the directory. */
export async function copyFromBrand(directory: string, component: string): Promise<Change> {
  const { project, own, brand } = await loadLayers(directory)
  if (!brand) return { ok: false, reason: 'missing', project, message: NO_BRAND }
  if (Object.hasOwn(own.components, component) || !Object.hasOwn(brand.components, component)) {
    return { ok: false, reason: 'missing', project, message: `"${component}" is not a component of the brand.` }
  }
  return saveTexts(directory, project, component, new Map(), new Map(partsOf(component, brand.components[component]!)))
}

export interface FoundBrand {
  readonly name: string
  /** From the project. */
  readonly path: string
}
export const SKIPPED = new Set(['node_modules', 'dist', 'build'])

/** The brands in the repository of a project. */
export async function findBrands(directory: string): Promise<FoundBrand[]> {
  const { root } = await loadSettings(directory)
  const start = await realpath(directory)
  const found: FoundBrand[] = []
  const look = async (current: string, depth: number): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    if (current !== start && entries.some(({ name }) => name === BRAND)) {
      const name = await readBrandName(current)
      if (name !== undefined) found.push({ name, path: relative(start, current).split(sep).join('/') })
      return
    }
    if (depth === 0) return
    await Promise.all(entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED.has(entry.name))
      .map(({ name }) => look(join(current, name), depth - 1)))
  }
  await look(root, 4)
  return found.sort((a, b) => a.path.localeCompare(b.path))
}

/** Uses a brand of the repository. Call it inside the queue of the directory. */
export async function chooseBrand(directory: string, path: string): Promise<Change> {
  const project = await loadProject(directory)
  if (!(await findBrands(directory)).some((brand) => brand.path === path)) return { ok: false, reason: 'missing', project, message: `There is no brand in "${path}".` }
  return nameBrand(directory, project, path, new Map())
}

/** The name of a directory for something that people call `name`. */
export const folderFor = (name: string): string =>
  name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)

/** Creates an empty brand in the repository, and uses it. Call it inside the queue of the directory. */
export async function createBrand(directory: string, name: string): Promise<Change> {
  const project = await loadProject(directory)
  const refuse = (message: string): Change => ({ ok: false, reason: 'invalid', project, message })
  const folder = folderFor(name)
  if (folder === '') return refuse('Give the brand a name.')
  const { root } = await loadSettings(directory)
  const target = join(root, 'brands', folder)
  if (existsSync(target)) return refuse(`There is already something in "${relative(root, target)}".`)
  const path = relative(await realpath(directory), target).split(sep).join('/')
  return nameBrand(directory, project, path, new Map([[join(target, BRAND), `${JSON.stringify({ name: name.trim() }, null, 2)}\n`]]))
}

async function nameBrand(directory: string, project: ProjectSource, path: string, files: ReadonlyMap<string, string>): Promise<Change> {
  const text = await readFile(join(directory, SETTINGS), 'utf8').catch(() => null)
  const { settings, problems } = await loadSettings(directory)
  const refuse = (message: string): Change => ({ ok: false, reason: 'invalid', project, message })
  if (problems.length > 0) return refuse(problems[0]!)
  if (settings.brand !== undefined) return refuse(`This project already has a brand, "${settings.brand}".`)
  const entry = `"brand": ${JSON.stringify(path)}`
  // The rest of the file stays as it is written.
  const changed = text === null || Object.keys(settings).length === 0 ? `{\n  ${entry}\n}\n` : text.replace(/^(\s*\{)(\s*)/, (_, brace: string, space: string) => `${brace}${space}${entry},${space || ' '}`)
  return saveTexts(directory, project, 'the brand', new Map([[SETTINGS, text]]), new Map([[SETTINGS, changed], ...files]))
}
