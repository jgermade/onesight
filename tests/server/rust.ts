/**
 * The functions of the server in Rust, for the tests in JavaScript: a program, `rust/server/examples/calls.rs`,
 * calls them. Build it first with `cargo build --examples`.
 */
import type { ChildProcess } from 'node:child_process'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { ComponentSource, DataPath, DesignValue, ListChange, Operation, ProjectDiagnostic, ProjectSource } from '@onesight/core'

export type Scalar = string | number | boolean

/** The brand of a project: what it shares with others. */
export interface Brand {
  readonly name: string
  readonly directory: string
  readonly types: string
  readonly tokens: string
  readonly components: Readonly<Record<string, ComponentSource>>
}

/** A project, and the layers that it is made of. */
export interface Layers {
  /** All together: what is of the project goes over what is of the brand. */
  readonly project: ProjectSource
  /** Only what is in its own directory. */
  readonly own: Omit<ProjectSource, 'content'>
  readonly brand: Brand | undefined
}

/** The site that the components are for, so that they are shown as they will look there. */
export interface Site {
  /** Its global styles in one text. They are never exported. */
  readonly styles: string
  /** Pixels around the component, or `null` for the usual space. */
  readonly margin: number | null
  readonly problems: readonly string[]
  /** Directory that the site serves at "/". */
  readonly publicDirectory: string | undefined
  /** The style files that belong to the site, and not to a package, with their text by their path. */
  readonly sources: ReadonlyMap<string, string>
  /** Files that the styles use, by the address given to them. */
  readonly files: ReadonlyMap<string, string>
  /** Directories with styles and texts that the user may edit. */
  readonly watched: readonly string[]
  /** What the project shares with others. */
  readonly brand: Brand | undefined
  /** Nothing outside this directory is read. */
  readonly root: string
}

export interface SiteImage {
  /** Its address in the site. */
  readonly url: string
  readonly bytes: number
}

/** A project or a brand under the directory of the first screen. */
export interface Entry {
  /** From that directory, with `/`. It is empty for the directory itself. */
  readonly path: string
  readonly name: string
  readonly isBrand: boolean
  /** The path of its project. */
  readonly project: string
  /** The path of the brand that an app uses. */
  readonly brand: string | null
  readonly components: number
  /** When something in it changed for the last time. */
  readonly changed: number
}

export type EntryKind = 'project' | 'brand' | 'app'
export interface Found {
  readonly projects: readonly { readonly path: string; readonly name: string }[]
  readonly entries: readonly Entry[]
}

export interface Exported {
  /** Paths of the files that changed. */
  readonly changed: readonly string[]
  readonly warnings: readonly string[]
  /** What is wrong with the directories to write to. */
  readonly problems: readonly string[]
  /** Errors of the project or of its settings, which stop the export. */
  readonly errors: readonly string[]
}

export type NamedKind = 'value' | 'component'
export type NameChange =
  | { readonly action: 'rename'; readonly kind: NamedKind; readonly name: string; readonly to: string }
  /** Uses another value instead, and deletes this one. */
  | { readonly action: 'replace'; readonly name: string; readonly to: string }
  | { readonly action: 'remove'; readonly kind: NamedKind; readonly name: string }
/** Where a name is used, before changing it. */
export interface Uses {
  readonly count: number
  /** Components that use a component. */
  readonly components: readonly string[]
  /** Whether it is the project's own one, over the one of the brand, which comes back without it. */
  readonly isCopy: boolean
  /** The projects that change with it, the brand included. */
  readonly projects: readonly string[]
  /** Files that onesight does not change, from the root of the repository. */
  readonly outside: readonly string[]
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

export interface ValueChange {
  readonly name: string
  /** The value it had for who changes it, or `null` if it is new. */
  readonly before: string | null
  /** `null` takes it away. */
  readonly value: string | null
  /** Gives a value of the brand another one only in this app. */
  readonly here?: boolean | undefined
}

/** A value of the design system, with the file that gives it. */
export interface KnownValue extends DesignValue {
  readonly file: string
  readonly place: 'project' | 'brand' | 'site'
  /** What it would be without the one of the project. */
  readonly brandValue: string | undefined
  /** How many times the components and the styles of the site use it. */
  readonly uses: number
}

export type StepResult = { readonly ok: true; readonly component: string } | { readonly ok: false; readonly message: string }

export interface FoundBrand {
  readonly name: string
  /** From the project. */
  readonly path: string
}

export interface RunningServer {
  readonly url: string
  close(): Promise<void>
}

export interface ServerOptions {
  /** 0 takes any free port. */
  readonly port: number
  /** Built editor, if it is not the one in the program. */
  readonly editorDirectory?: string | undefined
  /** Directory of the scripts for the browser, if they are not the ones in the program. */
  readonly scripts?: string | undefined
}

const PROGRAM = fileURLToPath(new URL('../../rust/target/debug/examples/calls', import.meta.url))

export class HomeError extends Error {}
export class ImageError extends Error {}

interface Answer { id: number; value?: unknown; error?: { name: string; message: string } }

function read<T>({ value, error }: Answer): T {
  if (error) throw new ({ HomeError, ImageError }[error.name] ?? Error)(error.message)
  // Rust has one way to say that there is nothing.
  return (value ?? undefined) as T
}

const write = (id: number, name: string, args: readonly unknown[]): string =>
  `${JSON.stringify({ id, name, arguments: args }, (_, value: unknown) => (value instanceof Map ? Object.fromEntries(value) : value))}\n`

let program: ChildProcess | undefined
const waiting = new Map<number, (answer: Answer) => void>()
const STOPPED = { name: 'Error', message: 'The server in Rust stopped.' }

/** One program for all the calls of a file of tests: it remembers the changes, to undo them. */
function start(): ChildProcess {
  // It does not ask GitHub for new versions, unless a test wants it.
  const started = spawn(PROGRAM, { stdio: ['pipe', 'pipe', 'inherit'], env: { ONESIGHT_UPDATE_CHECK: 'off', ...process.env } })
  createInterface({ input: started.stdout }).on('line', (line) => {
    const answer = JSON.parse(line) as Answer
    waiting.get(answer.id)?.(answer)
    waiting.delete(answer.id)
  })
  started.on('exit', () => waiting.forEach((answer, id) => answer({ id, error: STOPPED })))
  // It ends with the tests, which do not wait for it.
  started.unref()
  for (const stream of [started.stdin, started.stdout]) (stream as unknown as { unref(): void }).unref()
  return started
}

let last = 0
export async function callRust<T>(name: string, ...args: readonly unknown[]): Promise<T> {
  program ??= start()
  const id = ++last
  // Something has to keep the process here until the answer.
  const awake = setInterval(() => {}, 1000)
  try {
    return read(await new Promise<Answer>((resolve) => {
      waiting.set(id, resolve)
      program!.stdin!.write(write(id, name, args))
    }))
  } finally {
    clearInterval(awake)
  }
}
/** For what the tests do not wait for. */
const callNow = <T>(name: string, ...args: readonly unknown[]): T => read(JSON.parse(execFileSync(PROGRAM, { input: write(0, name, args), encoding: 'utf8' })) as Answer)

const base64 = (content: Buffer): string => content.toString('base64')
const mapOf = <T>(object: Record<string, T>): Map<string, T> => new Map(Object.entries(object))

export const replaceValue = (source: string, key: DataPath, value: Scalar): string => callNow('replaceValue', source, key, value)
export const replaceItem = (source: string, key: DataPath, change: ListChange): string => callNow('replaceItem', source, key, change)
export const readYaml = (source: string): unknown => callNow('readYaml', source)

export const withLayer = (under: string, over: string): string => callNow('withLayer', under, over)
export const splitLayers = (text: string, under: string, over: string): { under: string; over: string } | undefined => callNow('splitLayers', text, under, over)
export const loadLayers = (directory: string): Promise<Layers> => callRust('loadLayers', directory)
export const loadProject = (directory: string): Promise<ProjectSource> => callRust('loadProject', directory)

export const loadSite = async (directory: string): Promise<Site> => {
  const site = await callRust<any>('loadSite', directory)
  return { ...site, publicDirectory: site.publicDirectory ?? undefined, files: mapOf(site.files), sources: mapOf(site.sources) }
}
export const readSiteFile = async (site: Site, pathname: string): Promise<{ content: Buffer; type: string } | undefined> => {
  const file = await callRust<{ content: string; type: string } | undefined>('readSiteFile', site, pathname)
  return file && { ...file, content: Buffer.from(file.content, 'base64') }
}
export const listImages = ({ publicDirectory }: Pick<Site, 'publicDirectory'>): Promise<SiteImage[]> => callRust('listImages', publicDirectory)
export const listBrandImages = (site: Site): Promise<SiteImage[]> => callRust('listBrandImages', site)
export const saveImage = ({ publicDirectory }: Pick<Site, 'publicDirectory'>, name: string, near: string | undefined, content: Buffer): Promise<string> => callRust('saveImage', publicDirectory, name, near, base64(content))
export const saveBrandImage = (site: Site, name: string, content: Buffer): Promise<string> => callRust('saveBrandImage', site, name, base64(content))

export const revisionOf = (source: ComponentSource): string => callNow('revisionOf', source)
export const knownValues = (layers: Layers, sources: Site['sources']): KnownValue[] => callNow('knownValues', layers, sources)
export const applyChange = (directory: string, component: string, revision: string | undefined, operations: readonly Operation[], isForBrand = false): Promise<Change> => callRust('applyChange', directory, component, revision, operations, isForBrand)
export const applyValues = (directory: string, sources: Site['sources'], changes: readonly ValueChange[]): Promise<Change> => callRust('applyValues', directory, sources, changes)
export const shareWithBrand = (directory: string, sources: Site['sources'], wanted: { readonly component?: string; readonly values?: readonly string[] }): Promise<Change> => callRust('shareWithBrand', directory, sources, wanted)
export const copyFromBrand = (directory: string, component: string): Promise<Change> => callRust('copyFromBrand', directory, component)
export const chooseBrand = (directory: string, path: string): Promise<Change> => callRust('chooseBrand', directory, path)
export const createBrand = (directory: string, name: string): Promise<Change> => callRust('createBrand', directory, name)
export const findBrands = (directory: string): Promise<FoundBrand[]> => callRust('findBrands', directory)
export const takeStep = (directory: string, direction: 'undo' | 'redo'): Promise<StepResult> => callRust('takeStep', directory, direction)

export const usesOf = (directory: string, kind: NamedKind, name: string): Promise<Uses> => callRust('usesOf', directory, kind, name)
export const applyName = (directory: string, change: NameChange): Promise<Change> => callRust('applyName', directory, change)
export const turnDesign = (directory: string, app = 'web'): Promise<{ written: string[]; deleted: string[]; notes: string[] }> => callRust('turnDesign', directory, app)
export const exportToSite = (directory: string): Promise<Exported> => callRust('exportToSite', directory)
export const findEntries = (folder: string, levels?: number): Promise<Found> => callRust('findEntries', folder, levels)
export const createEntry = (folder: string, kind: EntryKind, typed: string, project = '', brand?: string): Promise<string> => callRust('createEntry', folder, kind, typed, project, brand)
export const renameEntry = (folder: string, kind: EntryKind, path: string, typed: string): Promise<void> => callRust('renameEntry', folder, kind, path, typed)
export const removeEntry = (folder: string, kind: EntryKind, path: string): Promise<string> => callRust('removeEntry', folder, kind, path)
export const restoreEntry = (folder: string, id: string): Promise<void> => callRust('restoreEntry', folder, id)

async function serve(name: 'startHttp' | 'startHome', directory: string, { port, editorDirectory, scripts }: ServerOptions): Promise<RunningServer> {
  const { id, url } = await callRust<{ id: number; url: string }>(name, directory, port, editorDirectory, scripts)
  return { url, close: () => callRust('close', id) }
}
export const startHttp = (directory: string, options: ServerOptions): Promise<RunningServer> => serve('startHttp', directory, options)
export const startHome = (directory: string, options: ServerOptions): Promise<RunningServer> => serve('startHome', directory, options)

/** With accounts, at an address of this machine. `code` is the one for the first administrator. */
export async function startServer(directory: string, port: number, editorDirectory: string, uploadsLast?: number): Promise<RunningServer & { readonly code: string | null }> {
  const { id, url, code } = await callRust<{ id: number; url: string; code: string | null }>('startServer', directory, `http://localhost:${port}`, port, editorDirectory, uploadsLast)
  return { url, code, close: () => callRust('close', id) }
}

/** A server for the transport that the tests have in memory. */
export function createServer(directory: string, { output, scripts }: { readonly output?: string | undefined; readonly scripts?: string | undefined } = {}): { connect(transport: Transport): Promise<void> } {
  /** In order, as the program answers to its input. */
  let last: Promise<void> = Promise.resolve()
  return {
    async connect(transport) {
      transport.onmessage = (message) => {
        last = last.then(async () => {
          const answer = await callRust<Parameters<Transport['send']>[0] | undefined>('mcp', directory, output, scripts, message)
          if (answer) await transport.send(answer)
        }).catch(() => {})
      }
      await transport.start()
    },
  }
}
