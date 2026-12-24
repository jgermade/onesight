import { watch } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { createServer as createHttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { loadProject } from './files.js'
import type { ServerOptions } from './server.js'
import { createServer, queueOf } from './server.js'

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
  "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ')

/** Serves the editor, the project and the MCP server to this machine only. */
export async function startHttp(directory: string, options: HttpOptions): Promise<RunningServer> {
  const assets = await loadAssets(options.editorDirectory ?? fileURLToPath(new URL('.', import.meta.resolve('@onesight/editor'))))
  const listeners = new Set<ServerResponse>()
  let timer: NodeJS.Timeout | undefined
  const watcher = watch(directory, { recursive: true }, (_, file) => {
    if (file?.endsWith('.tmp')) return
    // One save touches several files.
    clearTimeout(timer)
    timer = setTimeout(() => listeners.forEach((listener) => listener.write('event: change\ndata:\n\n')), 40)
  })

  const server = createHttpServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      console.error(error)
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  watcher.on('error', (error) => console.error(error))
  try {
    await listen(server, options.port)
  } catch (error) {
    watcher.close()
    throw error
  }
  const { port } = server.address() as AddressInfo
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])

  return {
    url: `http://127.0.0.1:${port}/`,
    close: async () => {
      clearTimeout(timer)
      watcher.close()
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
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    if (pathname === '/mcp') return handleMcp(request, response)
    if (request.method !== 'GET') return send(response, 405, 'Method not allowed')
    if (pathname === '/api/project') {
      const project = await queueOf(directory)(() => loadProject(directory))
      return send(response, 200, JSON.stringify(project), 'application/json')
    }
    if (pathname === '/api/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      response.write(':\n\n')
      listeners.add(response)
      response.on('close', () => listeners.delete(response))
      return
    }
    const asset = assets.get(pathname === '/' ? '/index.html' : pathname)
    if (!asset) return send(response, 404, 'Not found')
    send(response, 200, asset.content, asset.type)
  }

  async function handleMcp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Without sessions: each request has all it needs, and the state is in the files.
    const mcp = createServer(directory, options)
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true })
    response.on('close', () => void mcp.close())
    // The declared types of the SDK do not allow for `exactOptionalPropertyTypes`.
    await mcp.connect(transport as Transport)
    await transport.handleRequest(request, response)
  }
}

function send(response: ServerResponse, status: number, content: string | Buffer, type = 'text/plain; charset=utf-8'): void {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  })
  response.end(content)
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
