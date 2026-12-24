#!/usr/bin/env node
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { startHttp } from './http.js'
import { createServer } from './server.js'

function fail(message: string): never {
  console.error(message)
  process.exit(2)
}

const USAGE = `Usage:
  onesight-mcp <components directory> [--out <export directory>]
      MCP server over standard input and output.
  onesight-mcp <components directory> --editor [--port <port>] [--out <export directory>]
      Editor in the browser and MCP server over HTTP, in one process.`

function readArguments() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { out: { type: 'string' }, editor: { type: 'boolean', default: false }, port: { type: 'string', default: '4310' } },
    })
    if (positionals.length !== 1) throw new Error('One components directory is needed.')
    const port = Number(values.port)
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`"${values.port}" is not a port.`)
    return {
      directory: resolve(positionals[0]!), output: values.out === undefined ? undefined : resolve(values.out), editor: values.editor, port,
    }
  } catch (error) {
    return fail(`${(error as Error).message}\n${USAGE}`)
  }
}

const { directory, output, editor, port } = readArguments()
if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) fail(`"${directory}" is not a directory.`)

if (editor) {
  const { url } = await startHttp(directory, { output, port }).catch((error: NodeJS.ErrnoException) =>
    fail(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Choose another with --port.` : error.message))
  console.log(`Editor: ${url}\nMCP:    ${url}mcp`)
} else {
  await createServer(directory, { output }).connect(new StdioServerTransport())
}
