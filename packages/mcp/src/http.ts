import { readFile, readdir } from 'node:fs/promises'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { createServer as createHttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { z } from 'zod'
import { exportToSite } from './exports.js'
import { ImageError, listBrandImages, listImages, saveBrandImage, saveImage } from './images.js'
import { operationSchema } from './schema.js'
import { Selections, selectionSchema } from './selection.js'
import type { ServerOptions } from './server.js'
import { PAGE_SCRIPTS, createServer, examplesOf } from './server.js'
import { checkAccessibility } from './browser.js'
import { problemsIn } from './findings.js'
import { loadProject } from './files.js'
import type { Site, SiteView } from './site.js'
import { loadSite, readSiteFile, viewOf } from './site.js'
import { watchComponents } from './watch.js'
import type { Change } from './workspace.js'
import {
  applyChange, applyItem, applyTexts, applyValues, chooseBrand, copyFromBrand, createBrand, findBrands, knownValues, queueOf, readState, shareWithBrand, takeStep, VALUES,
} from './workspace.js'

export interface HttpOptions extends ServerOptions {
  /** 0 takes any free port. */
  readonly port: number
  /** Built editor, if it is not the one in `@onesight/editor`. */
  readonly editorDirectory?: string | undefined
}

export interface RunningServer {
  readonly url: string
  close(): Promise<void>
}

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
}

// The canvas shows component HTML in a frame of the same origin: no scripts but the editor's.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: https:", "font-src 'self' data: https:",
  "media-src 'self' https:",
  "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ')

const MAX_BODY = 1_000_000
const MAX_IMAGE = 30_000_000

const changeSchema = z.object({ component: z.string(), revision: z.string().optional(), ops: z.array(operationSchema).min(1) })

const scalarSchema = z.union([z.string(), z.number(), z.boolean()])
const textSchema = z.object({
  language: z.string(), file: z.string(), key: z.array(z.string()), before: scalarSchema, value: scalarSchema,
})
const textsSchema = z.object({ component: z.string(), changes: z.array(textSchema).min(1).max(200) })

const valuesSchema = z.object({
  changes: z.array(z.object({ name: z.string(), before: z.string().nullable(), value: z.string().max(2000).nullable(), here: z.boolean().optional() })).min(1).max(100),
})

const brandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), name: z.string().max(80) }),
  z.object({ action: z.literal('use'), path: z.string() }),
  z.object({ action: z.literal('share'), component: z.string().optional(), values: z.array(z.string()).max(200).optional() }),
  z.object({ action: z.literal('copy'), component: z.string() }),
])
const checkSchema = z.object({ component: z.string(), width: z.number().int().min(100).max(4000), language: z.string().nullable() })
const index = z.number().int().min(0)
const itemSchema = z.object({
  component: z.string(), file: z.string(), key: z.array(z.string()), count: index,
  change: z.discriminatedUnion('kind', [
    z.object({ kind: z.enum(['duplicate', 'remove']), index }), z.object({ kind: z.literal('move'), index, to: index }),
  ]),
})

/** Serves the editor, the project and the MCP server to this machine only. */
export async function startHttp(directory: string, options: HttpOptions): Promise<RunningServer> {
  const assets = await loadAssets(options.editorDirectory ?? fileURLToPath(new URL('.', import.meta.resolve('@onesight/editor'))))
  const listeners = new Set<ServerResponse>()
  const selections = new Selections()
  /** Read once per change: it can have many files. */
  let site: Promise<Site> | undefined
  /** Why the last export was not complete. The errors of the project are already in the editor. */
  let exportProblems: readonly string[] = []
  const exportNow = (): Promise<void> => queueOf(directory)(async () => {
    exportProblems = await exportToSite(directory).then(({ problems }) => problems, (error: Error) => [`The code was not exported: ${error.message}`])
  })
  const watching = watchComponents(directory, () => {
    site = undefined
    void exportNow()
    listeners.forEach((listener) => listener.write('event: change\ndata:\n\n'))
  })
  let stopped = false
  const readSite = (): Promise<Site> => site ??= loadSite(directory).then((loaded) => {
    if (!stopped) watching.follow(loaded.watched)
    return loaded
  })
  const stopWatching = (): void => {
    stopped = true
    watching.stop()
  }
  /** What the editor needs, with the files and the site as they are now. */
  const readAll = async () => {
    const [{ state, layers }, loaded] = [await readState(directory), await readSite()]
    const values = knownValues(layers, loaded.sources).map(({ file: _, ...value }) => value)
    const brand = layers.brand && {
      name: layers.brand.name, directory: relative(loaded.root, layers.brand.directory).split(sep).join('/'),
      components: Object.keys(layers.brand.components).filter((name) => !Object.hasOwn(layers.own.components, name)),
      images: (await listBrandImages(loaded)).map(({ url }) => url),
    }
    return { ...state, values, brand: brand ?? null, site: withProblems(viewOf(loaded), exportProblems) }
  }

  const server = createHttpServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      console.error(error)
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  try {
    await listen(server, options.port)
  } catch (error) {
    stopWatching()
    throw error
  }
  await exportNow()
  const { port } = server.address() as AddressInfo
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])

  return {
    url: `http://127.0.0.1:${port}/`,
    close: async () => {
      stopWatching()
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await closed
    },
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Any page in the browser can reach this port; these headers tell them apart from the editor.
    const { host, origin } = request.headers
    if (!host || !hosts.has(host) || (origin !== undefined && !(origin.startsWith('http://') && hosts.has(origin.slice(7))))) {
      return send(response, 403, 'Forbidden')
    }
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost')
    if (pathname === '/mcp') return handleMcp(request, response)
    if (request.method === 'POST') return handleChange(pathname, request, response)
    if (request.method !== 'GET') return send(response, 405, 'Method not allowed')
    if (pathname === '/api/project') {
      return sendJson(response, 200, await queueOf(directory)(readAll))
    }
    if (pathname === '/api/images') return sendJson(response, 200, [...await listBrandImages(await readSite()), ...await listImages(await readSite())])
    if (pathname === '/api/brands') return sendJson(response, 200, await findBrands(directory))
    if (pathname === '/api/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      response.write(':\n\n')
      listeners.add(response)
      selections.open(response, searchParams.get('client'))
      response.on('close', () => {
        listeners.delete(response)
        selections.close(response)
      })
      return
    }
    const asset = assets.get(pathname === '/' ? '/index.html' : pathname)
      ?? await readSiteFile(await readSite(), pathname)
    if (!asset) return send(response, 404, 'Not found')
    send(response, 200, asset.content, asset.type)
  }

  /** Answers with the new state, or with `{ error }` when nothing was saved. */
  async function handleChange(pathname: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (pathname === '/api/images') return handleImage(request, response)
    const direction = pathname === '/api/undo' ? 'undo' : pathname === '/api/redo' ? 'redo' : undefined
    if (!direction && !['/api/ops', '/api/text', '/api/item', '/api/values', '/api/brand', '/api/check', '/api/selection'].includes(pathname)) return send(response, 404, 'Not found')
    if (request.headers['content-type'] !== 'application/json') return sendJson(response, 415, { error: 'The body must be JSON.' })
    const body = (await readBody(request, MAX_BODY))?.toString('utf8')
    if (body === undefined) return sendJson(response, 413, { error: 'The change is too large.' })

    if (direction) {
      return queueOf(directory)(async () => {
        const step = await takeStep(directory, direction)
        site = undefined
        if (!step.ok) return sendJson(response, 409, { error: step.message })
        sendJson(response, 200, { ...(await readAll()), component: step.component })
      })
    }
    if (pathname === '/api/selection') {
      const selection = selectionSchema.safeParse(parseJson(body))
      if (!selection.success) return sendJson(response, 400, { error: z.prettifyError(selection.error) })
      selections.set(selection.data)
      return sendJson(response, 200, {})
    }
    if (pathname === '/api/check') {
      const wanted = checkSchema.safeParse(parseJson(body))
      if (!wanted.success) return sendJson(response, 400, { error: z.prettifyError(wanted.error) })
      const { component, width, language } = wanted.data
      const project = await loadProject(directory)
      const examples = examplesOf(project, component, undefined, language ?? undefined)
      if ('problem' in examples) return sendJson(response, 422, { error: examples.problem })
      try {
        const findings = await checkAccessibility(project, await readSite(), examples.shots, width, 'AA', options.scripts ?? PAGE_SCRIPTS)
        const found = problemsIn(component, findings.map((list, at) => ({ fixture: examples.names[at]!, findings: list })))
        return sendJson(response, 200, found.map(({ finding, fixtures }) => ({ ...finding, fixtures: [...fixtures] })))
      } catch (error) {
        // Without the browser of Playwright, the rest of the editor works.
        return sendJson(response, 503, { error: (error as Error).message })
      }
    }
    /** Saves a change and answers with how the project is now. */
    const answer = (component: string, change: () => Promise<Change>): Promise<void> => queueOf(directory)(async () => {
      const result = await change()
      if (result.ok) return sendJson(response, 200, { ...(await readAll()), component })
      const details = result.introduced?.map(({ message }) => message).join(' ')
      sendJson(response, result.reason === 'conflict' ? 409 : 422, { error: details || result.message })
    })
    if (pathname === '/api/text') {
      const text = textsSchema.safeParse(parseJson(body))
      if (!text.success) return sendJson(response, 400, { error: z.prettifyError(text.error) })
      const { component, changes } = text.data
      return answer(component, () => applyTexts(directory, component, changes))
    }
    if (pathname === '/api/item') {
      const item = itemSchema.safeParse(parseJson(body))
      if (!item.success) return sendJson(response, 400, { error: z.prettifyError(item.error) })
      const { component, ...change } = item.data
      return answer(component, () => applyItem(directory, component, change))
    }
    if (pathname === '/api/values') {
      const values = valuesSchema.safeParse(parseJson(body))
      if (!values.success) return sendJson(response, 400, { error: z.prettifyError(values.error) })
      return answer(VALUES, async () => {
        const change = await applyValues(directory, (await loadSite(directory)).sources, values.data.changes)
        // The styles that were read before it are old.
        site = undefined
        return change
      })
    }
    if (pathname === '/api/brand') {
      const brand = brandSchema.safeParse(parseJson(body))
      if (!brand.success) return sendJson(response, 400, { error: z.prettifyError(brand.error) })
      const { data } = brand
      return answer('component' in data ? data.component ?? VALUES : 'the brand', async () => {
        const change = data.action === 'create' ? await createBrand(directory, data.name)
          : data.action === 'use' ? await chooseBrand(directory, data.path)
            : data.action === 'copy' ? await copyFromBrand(directory, data.component)
              : await shareWithBrand(directory, (await loadSite(directory)).sources, data)
        site = undefined
        return change
      })
    }
    const parsed = changeSchema.safeParse(parseJson(body))
    if (!parsed.success) return sendJson(response, 400, { error: z.prettifyError(parsed.error) })
    const { component, revision, ops } = parsed.data
    await answer(component, () => applyChange(directory, component, revision, ops))
  }

  /** Saves an image, and answers with its address. */
  async function handleImage(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // With this type, a browser asks before sending it from another site.
    if (request.headers['content-type'] !== 'application/octet-stream') return sendJson(response, 415, { error: 'The body must be the file.' })
    const { searchParams } = new URL(request.url ?? '/', 'http://localhost')
    const content = await readBody(request, MAX_IMAGE)
    if (content === undefined) return sendJson(response, 413, { error: `An image cannot have more than ${MAX_IMAGE / 1_000_000} MB.` })
    try {
      const name = searchParams.get('name') ?? ''
      const url = searchParams.has('brand') ? await saveBrandImage(await readSite(), name, content)
        : await saveImage(await readSite(), name, searchParams.get('near') ?? undefined, content)
      sendJson(response, 200, { url })
    } catch (error) {
      if (!(error instanceof ImageError)) throw error
      sendJson(response, 422, { error: error.message })
    }
  }

  async function handleMcp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Without sessions: each request has all it needs. The state is in the files and in the editor.
    const mcp = createServer(directory, { ...options, selection: () => selections.current() })
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true })
    response.on('close', () => void mcp.close())
    // The declared types of the SDK do not allow for `exactOptionalPropertyTypes`.
    await mcp.connect(transport as Transport)
    await transport.handleRequest(request, response)
  }
}

const withProblems = (view: SiteView, problems: readonly string[]): SiteView => ({ ...view, problems: [...view.problems, ...problems] })

function send(response: ServerResponse, status: number, content: string | Buffer, type = 'text/plain; charset=utf-8'): void {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  })
  response.end(content)
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  send(response, status, JSON.stringify(value), 'application/json')
}

/** `undefined` if it is too large. */
async function readBody(request: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    // Read to the end anyway, so that the answer arrives.
    if (size <= limit) chunks.push(chunk)
  }
  return size > limit ? undefined : Buffer.concat(chunks)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function loadAssets(directory: string): Promise<Map<string, { content: Buffer; type: string }>> {
  const files = await readdir(directory, { recursive: true, withFileTypes: true })
  const assets = new Map<string, { content: Buffer; type: string }>()
  for (const file of files) {
    const type = TYPES[extname(file.name)]
    if (!file.isFile() || !type) continue
    const path = join(file.parentPath, file.name)
    const url = `/${path.slice(join(directory, sep).length).split(sep).join('/')}`
    assets.set(url, { content: await readFile(path), type })
  }
  return assets
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
}
