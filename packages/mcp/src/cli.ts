#!/usr/bin/env node
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { exportToSite } from './exports.js'
import { startHome } from './home.js'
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
      Editor in the browser and MCP server over HTTP, in one process. It exports the code after
      every change to the directories of "export" in onesight.json.
  onesight-mcp <directory> --home [--port <port>]
      The brands and projects under a directory: creates them, and opens each one in the editor.
  onesight-mcp <components directory> --export
      Exports to those directories once, for a build. Fails if the project has errors.`

function readArguments() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { out: { type: 'string' }, editor: { type: 'boolean', default: false }, home: { type: 'boolean', default: false }, export: { type: 'boolean', default: false }, port: { type: 'string', default: '4310' } },
    })
    if (positionals.length !== 1) throw new Error('One components directory is needed.')
    const port = Number(values.port)
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`"${values.port}" is not a port.`)
    return {
      directory: resolve(positionals[0]!), output: values.out === undefined ? undefined : resolve(values.out), editor: values.editor, home: values.home, once: values.export, port,
    }
  } catch (error) {
    return fail(`${(error as Error).message}\n${USAGE}`)
  }
}

const { directory, output, editor, home, once, port } = readArguments()
if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) fail(`"${directory}" is not a directory.`)

if (once) {
  const { changed, warnings, problems, errors } = await exportToSite(directory)
  for (const text of [...errors, ...problems, ...warnings]) console.error(text)
  console.log(`${changed.length} files changed.`)
  process.exitCode = errors.length + problems.length > 0 ? 1 : 0
} else if (editor || home) {
  const { url } = await (home ? startHome : startHttp)(directory, { output, port }).catch((error: NodeJS.ErrnoException) =>
    fail(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Choose another with --port.` : error.message))
  console.log(home ? `Projects: ${url}` : `Editor: ${url}\nMCP:    ${url}mcp`)
} else {
  await createServer(directory, { output }).connect(new StdioServerTransport())
}
