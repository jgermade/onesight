import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer as createHttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, dirname, join, relative } from 'node:path'
import { z } from 'zod'
import type { Entry } from './entries.js'
import { componentsIn, findEntries, slashes } from './entries.js'
import { BRAND, loadProject, writeFiles } from './files.js'
import type { HttpOptions } from './http.js'
import { startHttp } from './http.js'
import { listBrandImages } from './images.js'
import type { RunningServer } from './local.js'
import { MAX_BODY, answering, closeServer, editorIn, isOwn, listen, loadAssets, parseJson, readBody, send, sendJson } from './local.js'
import { SETTINGS, WORKSPACE, hasRoot, loadSettings } from './settings.js'
import type { Site } from './site.js'
import { loadSite, readSiteFile } from './site.js'
import { folderFor } from './workspace.js'

/** Why something was not created. */
export class HomeError extends Error {}

/** Creates an empty project or brand, and gives its path. */
export async function createEntry(folder: string, kind: 'project' | 'brand', typed: string, brand?: string): Promise<string> {
  const root = await realpath(folder)
  const name = typed.trim()
  const directory = folderFor(name)
  if (directory === '') throw new HomeError(`Give the ${kind} a name.`)
  const path = kind === 'brand' ? `brands/${directory}` : directory
  if (existsSync(join(root, path))) throw new HomeError(`There is already something in "${path}".`)
  if (brand !== undefined && !(await findEntries(root)).some((entry) => entry.isBrand && entry.path === brand)) throw new HomeError(`There is no brand in "${brand}".`)
  const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`
  const files = new Map(kind === 'brand' ? [[`${path}/${BRAND}`, json({ name })]] : [
    [`${path}/${SETTINGS}`, json({ name, public: 'public', ...(brand !== undefined && { brand: slashes(relative(join(root, path), join(root, brand))) }) })],
    // So that the directory is also in git.
    [`${path}/public/.gitkeep`, ''],
  ])
  if (!(await hasRoot(root))) files.set(WORKSPACE, '{}\n')
  await writeFiles(root, files)
  return path
}

/** Gives another name to a project or a brand. Its directory stays, because others point to it. */
export async function renameEntry(folder: string, path: string, typed: string): Promise<void> {
  const [root, name] = [await realpath(folder), typed.trim()]
  const entry = await entryAt(root, path)
  if (name === '') throw new HomeError('It needs a name.')
  if (name === entry.name) return
  const file = join(root, path, entry.isBrand ? BRAND : SETTINGS)
  const text = await readFile(file, 'utf8').catch(() => undefined)
  if (!entry.isBrand) {
    const { problems } = await loadSettings(join(root, path))
    if (problems.length > 0) throw new HomeError(problems[0]!)
  }
  await writeFiles(root, new Map([[file, withName(text ?? '{}', name)]]))
}

/** The JSON with another name, and the rest as it is written. */
function withName(text: string, name: string): string {
  const old = JSON.parse(text) as Record<string, unknown>
  const wanted = JSON.stringify({ ...old, name })
  const value = JSON.stringify(name)
  const isSame = (changed: string): boolean => {
    try {
      const found = JSON.parse(changed) as Record<string, unknown>
      return JSON.stringify({ ...old, ...found }) === wanted && Object.keys(found).length === Object.keys({ ...old, name }).length
    } catch {
      return false
    }
  }
  const changed = 'name' in old ? text.replace(/("name"\s*:\s*)"(?:[^"\\]|\\.)*"/, (_, key: string) => key + value)
    : text.replace(/^(\s*\{)(\s*)(?=")/, (_, brace: string, space: string) => `${brace}${space}"name": ${value},${space || ' '}`)
  return isSame(changed) ? changed : `${JSON.stringify({ ...('name' in old ? {} : { name }), ...old, name }, null, 2)}\n`
}

async function entryAt(root: string, path: string): Promise<Entry> {
  const entry = (await findEntries(root)).find((found) => found.path === path)
  if (!entry) throw new HomeError('It is not there any more.')
  return entry
}

const TRASH = '.onesight/trash'
/** What a project or a brand can have at its root, with its components. */
const KNOWN_FILES = new Set([SETTINGS, BRAND, 'tokens.css', 'types.ts', 'public', 'images', '.gitkeep', '.DS_Store'])

/** Moves a project or a brand to the trash of the folder, and gives what brings it back. */
export async function removeEntry(folder: string, path: string): Promise<string> {
  const root = await realpath(folder)
  const entry = await entryAt(root, path)
  if (path === '') throw new HomeError('It is the directory that this screen shows, so it cannot be deleted from it.')
  const users = (await findEntries(root)).filter((other) => entry.isBrand && other.brand === path)
  if (users.length > 0) throw new HomeError(`"${entry.name}" is the brand of ${users.map(({ name }) => `"${name}"`).join(', ')}. Delete those first.`)
  const directory = join(root, path)
  const children = await readdir(directory, { withFileTypes: true })
  const components = new Set(await componentsIn(directory, children.filter((child) => child.isDirectory()).map(({ name }) => name)))
  const unknown: string[] = []
  for (const child of children) {
    if (KNOWN_FILES.has(child.name) || components.has(child.name)) continue
    // What is left of a component that was deleted or renamed.
    if (child.isDirectory() && (await readdir(join(directory, child.name))).length === 0) continue
    unknown.push(child.name)
  }
  if (unknown.length > 0) throw new HomeError(`"${path}" also has files that are not of the design (${unknown.slice(0, 4).join(', ')}${unknown.length > 4 ? '…' : ''}), so it was not deleted.`)
  const id = `${new Date().toISOString().replace(/\D/g, '').slice(0, 17)}-${folderFor(entry.name) || 'project'}`
  await mkdir(join(root, TRASH), { recursive: true })
  // It is for this machine, and not for the repository.
  await writeFile(join(root, dirname(TRASH), '.gitignore'), '*\n')
  await writeFile(join(root, TRASH, `${id}.json`), `${JSON.stringify({ path })}\n`)
  await rename(directory, join(root, TRASH, id))
  return id
}

/** Brings back what `removeEntry` took away. */
export async function restoreEntry(folder: string, id: string): Promise<void> {
  const root = await realpath(folder)
  if (!/^\d+-[a-z\d-]+$/.test(id)) throw new HomeError('There is nothing to bring back.')
  const note = join(root, TRASH, `${id}.json`)
  const text = await readFile(note, 'utf8').catch(() => undefined)
  if (text === undefined || !existsSync(join(root, TRASH, id))) throw new HomeError('It is not in the trash any more.')
  const { path } = z.object({ path: z.string() }).parse(JSON.parse(text))
  const directory = join(root, path)
  if (path === '' || relative(root, directory).startsWith('..')) throw new HomeError('There is nothing to bring back.')
  if (existsSync(directory)) throw new HomeError(`There is already something in "${path}".`)
  await mkdir(dirname(directory), { recursive: true })
  await rename(join(root, TRASH, id), directory)
  await rm(note)
}

const openSchema = z.object({ path: z.string() })
const createSchema = z.object({ kind: z.enum(['project', 'brand']), name: z.string().max(80), brand: z.string().optional() })
const renameSchema = z.object({ path: z.string(), name: z.string().max(80) })
const restoreSchema = z.object({ id: z.string() })
const PROJECT_FILES = '/@project/'

/** Serves the first screen, to this machine only, and the editor of each project that is opened from it. */
export async function startHome(folder: string, options: HttpOptions): Promise<RunningServer> {
  const root = await realpath(folder)
  await readEntries()
  const assets = await loadAssets(editorIn(options.editorDirectory))
  const running = new Map<string, Promise<RunningServer>>()
  /** Read again each time that the screen is. */
  let sites = new Map<string, Promise<Site>>()
  const siteOf = (path: string): Promise<Site> => {
    const site = sites.get(path) ?? loadSite(join(root, path))
    sites.set(path, site)
    return site
  }
  const server = createHttpServer(answering(handle))
  await listen(server, options.port)
  const { port } = server.address() as AddressInfo
  const url = `http://127.0.0.1:${port}/`
  return {
    url,
    close: async () => {
      await closeServer(server)
      await Promise.all([...running.values()].map((opened) => opened.then((project) => project.close(), () => {})))
    },
  }

  async function readEntries(): Promise<Entry[]> {
    const entries = await findEntries(root)
    // Without a repository, a project that names a brand would not reach it.
    if (!entries.some(({ isBrand }) => isBrand) || await hasRoot(root)) return entries
    await writeFiles(root, new Map([[WORKSPACE, '{}\n']]))
    return findEntries(root)
  }

  /** Only what the screen shows can be read or opened. */
  async function find(path: string | null): Promise<Entry | undefined> {
    return (await findEntries(root)).find((entry) => entry.path === path)
  }

  function open(path: string): Promise<RunningServer> {
    const opened = running.get(path) ?? startNear(join(root, path))
    running.set(path, opened)
    opened.catch(() => running.delete(path))
    return opened
  }

  /** In the ports after the one of the screen, which stay the same for an MCP client, or in any free one. */
  async function startNear(directory: string): Promise<RunningServer> {
    const { output: _, ...rest } = options
    for (let next = options.port === 0 ? 0 : port + 1; ; next = next === 0 || next > port + 20 ? 0 : next + 1) {
      try {
        return await startHttp(directory, { ...rest, port: next, home: url })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || next === 0) throw error
      }
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!isOwn(request, port)) return send(response, 403, 'Forbidden')
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost')
    if (request.method === 'POST') return handleAction(pathname, request, response)
    if (request.method !== 'GET') return send(response, 405, 'Method not allowed')
    if (pathname === '/api/home') {
      sites = new Map()
      const entries = await readEntries()
      const shown = await Promise.all(entries.map(async (entry) => ({ ...entry, images: entry.isBrand ? (await listBrandImages(await siteOf(entry.path))).map(({ url: image }) => image) : [] })))
      return sendJson(response, 200, { name: basename(root), entries: shown })
    }
    if (pathname === '/api/home/project') {
      const entry = await find(searchParams.get('path'))
      if (!entry) return send(response, 404, 'Not found')
      const [project, { styles }] = await Promise.all([loadProject(join(root, entry.path)), siteOf(entry.path)])
      return sendJson(response, 200, { project, styles })
    }
    if (pathname.startsWith(PROJECT_FILES)) {
      const [, path, address] = /^([^/]*)(\/.*)$/.exec(pathname.slice(PROJECT_FILES.length)) ?? []
      const wanted = path === undefined ? undefined : decode(path)
      const file = wanted !== undefined && (sites.has(wanted) || await find(wanted)) ? await readSiteFile(await siteOf(wanted), address!) : undefined
      return file ? send(response, 200, file.content, file.type) : send(response, 404, 'Not found')
    }
    const asset = assets.get(pathname === '/' ? '/home.html' : pathname)
    if (!asset) return send(response, 404, 'Not found')
    send(response, 200, asset.content, asset.type)
  }

  async function handleAction(pathname: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!['open', 'create', 'rename', 'remove', 'restore'].some((action) => pathname === `/api/home/${action}`)) return send(response, 404, 'Not found')
    // With this type, a browser asks before sending it from another site.
    if (request.headers['content-type'] !== 'application/json') return sendJson(response, 415, { error: 'The body must be JSON.' })
    const body = parseJson((await readBody(request, MAX_BODY))?.toString('utf8') ?? '')
    try {
      if (pathname === '/api/home/rename') {
        const wanted = renameSchema.safeParse(body)
        if (!wanted.success) return sendJson(response, 400, { error: z.prettifyError(wanted.error) })
        await renameEntry(root, wanted.data.path, wanted.data.name)
        return sendJson(response, 200, {})
      }
      if (pathname === '/api/home/restore') {
        const wanted = restoreSchema.safeParse(body)
        if (!wanted.success) return sendJson(response, 400, { error: z.prettifyError(wanted.error) })
        await restoreEntry(root, wanted.data.id)
        return sendJson(response, 200, {})
      }
      if (pathname === '/api/home/remove') {
        const wanted = openSchema.safeParse(body)
        if (!wanted.success) return sendJson(response, 400, { error: z.prettifyError(wanted.error) })
        const id = await removeEntry(root, wanted.data.path)
        const opened = running.get(wanted.data.path)
        running.delete(wanted.data.path)
        await opened?.then((project) => project.close(), () => {})
        return sendJson(response, 200, { id })
      }
      let path: string
      if (pathname === '/api/home/create') {
        const wanted = createSchema.safeParse(body)
        if (!wanted.success) return sendJson(response, 400, { error: z.prettifyError(wanted.error) })
        path = await createEntry(root, wanted.data.kind, wanted.data.name, wanted.data.brand)
        // The screen shows a new brand, to make projects of it.
        if (wanted.data.kind === 'brand') return sendJson(response, 200, { path, url: null })
      } else {
        const wanted = openSchema.safeParse(body)
        if (!wanted.success) return sendJson(response, 400, { error: z.prettifyError(wanted.error) })
        path = wanted.data.path
        if (!(await find(path))) return sendJson(response, 404, { error: 'It is not there any more.' })
      }
      sendJson(response, 200, { path, url: (await open(path)).url })
    } catch (error) {
      if (!(error instanceof HomeError)) throw error
      sendJson(response, 422, { error: error.message })
    }
  }
}

function decode(text: string): string | undefined {
  try {
    return decodeURIComponent(text)
  } catch {
    return undefined
  }
}
