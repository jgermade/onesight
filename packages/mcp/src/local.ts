import { readFile, readdir } from 'node:fs/promises'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { extname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/* What the servers of the editor and of the first screen share. Both are only for this machine. */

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

export const MAX_BODY = 1_000_000

/** Any page in the browser can reach these ports; the headers tell them apart from the editor. */
export function isOwn({ headers: { host, origin } }: IncomingMessage, port: number): boolean {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
  return host !== undefined && hosts.has(host) && (origin === undefined || (origin.startsWith('http://') && hosts.has(origin.slice(7))))
}

/** Answers with an error when `handle` fails. */
export function answering(handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    handle(request, response).catch((error: unknown) => {
      console.error(error)
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  }
}

export async function closeServer(server: Server): Promise<void> {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()))
  server.closeAllConnections()
  await closed
}

/** The built editor. */
export const editorIn = (directory?: string): string => directory ?? fileURLToPath(new URL('.', import.meta.resolve('@onesight/editor')))

export function send(response: ServerResponse, status: number, content: string | Buffer, type = 'text/plain; charset=utf-8'): void {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  })
  response.end(content)
}

export function sendJson(response: ServerResponse, status: number, value: unknown): void {
  send(response, status, JSON.stringify(value), 'application/json')
}

/** `undefined` if it is too large. */
export async function readBody(request: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    // Read to the end anyway, so that the answer arrives.
    if (size <= limit) chunks.push(chunk)
  }
  return size > limit ? undefined : Buffer.concat(chunks)
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export async function loadAssets(directory: string): Promise<Map<string, { content: Buffer; type: string }>> {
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

export function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
}
