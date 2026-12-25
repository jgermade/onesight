/**
 * The server in Rust with the functions of `@onesight/mcp`, so that the same tests run on both.
 * With `ONESIGHT_SERVER=rust`, Vitest puts it in the place of that package and of its files.
 */
import type { ChildProcess } from 'node:child_process'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type * as Content from '../../../packages/mcp/src/content.js'
import type * as Entries from '../../../packages/mcp/src/entries.js'
import type * as Exports from '../../../packages/mcp/src/exports.js'
import type * as Files from '../../../packages/mcp/src/files.js'
import type * as Home from '../../../packages/mcp/src/home.js'
import type * as Http from '../../../packages/mcp/src/http.js'
import type * as Images from '../../../packages/mcp/src/images.js'
import type { RunningServer } from '../../../packages/mcp/src/local.js'
import type * as Names from '../../../packages/mcp/src/names.js'
import type { ServerOptions } from '../../../packages/mcp/src/server.js'
import type * as Site from '../../../packages/mcp/src/site.js'
import type * as Workspace from '../../../packages/mcp/src/workspace.js'

const PROGRAM = fileURLToPath(new URL('../../target/debug/examples/calls', import.meta.url))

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
  const started = spawn(PROGRAM, { stdio: ['pipe', 'pipe', 'inherit'] })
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

export const replaceValue: typeof Content.replaceValue = (...args) => callNow('replaceValue', ...args)
export const replaceItem: typeof Content.replaceItem = (...args) => callNow('replaceItem', ...args)
export const readYaml = (source: string): unknown => callNow('readYaml', source)

export const withLayer: typeof Files.withLayer = (...args) => callNow('withLayer', ...args)
export const splitLayers: typeof Files.splitLayers = (...args) => callNow('splitLayers', ...args)
export const loadLayers: typeof Files.loadLayers = (directory) => callRust('loadLayers', directory)
export const loadProject: typeof Files.loadProject = (directory) => callRust('loadProject', directory)

export const loadSite: typeof Site.loadSite = async (directory) => {
  const site = await callRust<any>('loadSite', directory)
  return { ...site, publicDirectory: site.publicDirectory ?? undefined, files: mapOf(site.files), sources: mapOf(site.sources) }
}
export const readSiteFile: typeof Site.readSiteFile = async (site, pathname) => {
  const file = await callRust<{ content: string; type: string } | undefined>('readSiteFile', site, pathname)
  return file && { ...file, content: Buffer.from(file.content, 'base64') }
}
export const listImages: typeof Images.listImages = ({ publicDirectory }) => callRust('listImages', publicDirectory)
export const listBrandImages: typeof Images.listBrandImages = (site) => callRust('listBrandImages', site)
export const saveImage: typeof Images.saveImage = ({ publicDirectory }, name, near, content) => callRust('saveImage', publicDirectory, name, near, base64(content))
export const saveBrandImage: typeof Images.saveBrandImage = (site, name, content) => callRust('saveBrandImage', site, name, base64(content))

export const revisionOf: typeof Workspace.revisionOf = (source) => callNow('revisionOf', source)
export const knownValues: typeof Workspace.knownValues = (...args) => callNow('knownValues', ...args)
export const applyChange: typeof Workspace.applyChange = (...args) => callRust('applyChange', ...args)
export const applyValues: typeof Workspace.applyValues = (...args) => callRust('applyValues', ...args)
export const shareWithBrand: typeof Workspace.shareWithBrand = (...args) => callRust('shareWithBrand', ...args)
export const copyFromBrand: typeof Workspace.copyFromBrand = (...args) => callRust('copyFromBrand', ...args)
export const chooseBrand: typeof Workspace.chooseBrand = (...args) => callRust('chooseBrand', ...args)
export const createBrand: typeof Workspace.createBrand = (...args) => callRust('createBrand', ...args)
export const findBrands: typeof Workspace.findBrands = (...args) => callRust('findBrands', ...args)
export const takeStep: typeof Workspace.takeStep = (...args) => callRust('takeStep', ...args)

export const usesOf: typeof Names.usesOf = (...args) => callRust('usesOf', ...args)
export const applyName: typeof Names.applyName = (...args) => callRust('applyName', ...args)
export const exportToSite: typeof Exports.exportToSite = (...args) => callRust('exportToSite', ...args)
export const findEntries: typeof Entries.findEntries = (...args) => callRust('findEntries', ...args)
export const createEntry: typeof Home.createEntry = (...args) => callRust('createEntry', ...args)
export const renameEntry: typeof Home.renameEntry = (...args) => callRust('renameEntry', ...args)
export const removeEntry: typeof Home.removeEntry = (...args) => callRust('removeEntry', ...args)
export const restoreEntry: typeof Home.restoreEntry = (...args) => callRust('restoreEntry', ...args)

async function serve(name: 'startHttp' | 'startHome', directory: string, { port, editorDirectory, scripts }: Http.HttpOptions): Promise<RunningServer> {
  const { id, url } = await callRust<{ id: number; url: string }>(name, directory, port, editorDirectory, scripts)
  return { url, close: () => callRust('close', id) }
}
export const startHttp: typeof Http.startHttp = (directory, options) => serve('startHttp', directory, options)
export const startHome: typeof Home.startHome = (directory, options) => serve('startHome', directory, options)

/** A server for the transport that the tests have in memory. */
export function createServer(directory: string, { output, scripts }: ServerOptions = {}): { connect(transport: Transport): Promise<void> } {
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
