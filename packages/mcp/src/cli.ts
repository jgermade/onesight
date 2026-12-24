#!/usr/bin/env node
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from './server.js'

const [argument, ...rest] = process.argv.slice(2)
if (!argument || rest.length > 0) {
  console.error('Usage: onesight-mcp <components directory>')
  process.exit(2)
}
const directory = resolve(argument)
if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`"${directory}" is not a directory.`)
  process.exit(2)
}
await createServer(directory).connect(new StdioServerTransport())
