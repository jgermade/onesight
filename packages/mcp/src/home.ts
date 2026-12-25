import { existsSync } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer as createHttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, join, relative, sep } from 'node:path'
import { COMPONENT_NAME } from '@onesight/core'
import { z } from 'zod'
import { BRAND, loadProject, readBrandName, writeFiles } from './files.js'
import type { HttpOptions } from './http.js'
import { startHttp } from './http.js'
import { listBrandImages } from './images.js'
import type { RunningServer } from './local.js'
import { MAX_BODY, answering, closeServer, editorIn, isOwn, listen, loadAssets, parseJson, readBody, send, sendJson } from './local.js'
import { SETTINGS, WORKSPACE, hasRoot, loadSettings, nameOf } from './settings.js'
import type { Site } from './site.js'
import { loadSite, readSiteFile } from './site.js'
import { SKIPPED, folderFor } from './workspace.js'

/** A project or a brand under the directory of the first screen. */
export interface Entry {
  /** From that directory, with `/`. It is empty for the directory itself. */
  readonly path: string
  readonly name: string
  readonly isBrand: boolean
  /** The path of the brand that a project uses. */
  readonly brand: string | null
  readonly components: number
  /** When something in it changed for the last time. */
  readonly changed: number
}

const DEPTH = 4
const slashes = (path: string): string => path.split(sep).join('/')

/** The projects and brands under a directory. */
export async function findEntries(folder: string): Promise<Entry[]> {
  const root = await realpath(folder)
  const entries: Entry[] = []
  const look = async (directory: string, depth: number): Promise<void> => {
    const children = await readdir(directory, { withFileTypes: true }).catch(() => [])
    const names = children.filter((child) => child.isDirectory() && !child.name.startsWith('.') && !SKIPPED.has(child.name)).map(({ name }) => name)
    const brandName = children.some(({ name }) => name === BRAND) ? await readBrandName(directory) : undefined
    const components = await componentsIn(directory, names)
    const isProject = brandName === undefined && (components.length > 0 || children.some(({ name }) => name === SETTINGS))
    if (brandName !== undefined || isProject) {
      const [{ settings, locate }, name] = await Promise.all([loadSettings(directory), nameOf(directory)])
      const brand = isProject && settings.brand !== undefined ? await locate(settings.brand) : undefined
      entries.push({
        path: slashes(relative(root, directory)), name: brandName ?? name, isBrand: brandName !== undefined,
        brand: brand && 'path' in brand ? slashes(relative(root, brand.path)) : null,
        components: components.length, changed: await lastChange(directory, components),
      })
      // Only the directory that was asked for can have others inside.
      if (directory !== root) return
    }
    if (depth > 0) await Promise.all(names.filter((name) => !components.includes(name)).map((name) => look(join(directory, name), depth - 1)))
  }
  await look(root, DEPTH)
  return entries.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
}

/** The exported code has the same files: only the ones of the format say `<template component>`. */
async function componentsIn(directory: string, names: readonly string[]): Promise<string[]> {
  const found = await Promise.all(names.filter((name) => COMPONENT_NAME.test(name)).map(async (name) => {
    const html = await readFile(join(directory, name, `${name}.html`), 'utf8').catch(() => '')
    return new RegExp(`<template\\s[^>]*\\bcomponent="${name}"`).test(html) ? [name] : []
  }))
  return found.flat()
}

async function lastChange(directory: string, components: readonly string[]): Promise<number> {
  const paths = [SETTINGS, BRAND, 'tokens.css', ...components.flatMap((name) => ['html', 'css', 'fixtures.json'].map((end) => join(name, `${name}.${end}`)))]
  const times = await Promise.all(paths.map((path) => stat(join(directory, path)).then(({ mtimeMs }) => mtimeMs, () => 0)))
  return Math.round(Math.max(...times))
}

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

const openSchema = z.object({ path: z.string() })
const createSchema = z.object({ kind: z.enum(['project', 'brand']), name: z.string().max(80), brand: z.string().optional() })
const PROJECT_FILES = '/@project/'

/** Serves the first screen, to this machine only, and the editor of each project that is opened from it. */
export async function startHome(folder: string, options: HttpOptions): Promise<RunningServer> {
  const root = await realpath(folder)
  // Without a repository, a project that names a brand would not reach it.
  if ((await findEntries(root)).some(({ isBrand }) => isBrand) && !(await hasRoot(root))) await writeFiles(root, new Map([[WORKSPACE, '{}\n']]))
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
      const entries = await findEntries(root)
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
    if (pathname !== '/api/home/open' && pathname !== '/api/home/create') return send(response, 404, 'Not found')
    // With this type, a browser asks before sending it from another site.
    if (request.headers['content-type'] !== 'application/json') return sendJson(response, 415, { error: 'The body must be JSON.' })
    const body = parseJson((await readBody(request, MAX_BODY))?.toString('utf8') ?? '')
    try {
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
