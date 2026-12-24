#!/usr/bin/env node
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from './server.js'

function fail(message: string): never {
  console.error(message)
  process.exit(2)
}

function readArguments(): { directory: string; output: string | undefined } {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } })
    if (positionals.length !== 1) throw new Error('One components directory is needed.')
    return { directory: resolve(positionals[0]!), output: values.out === undefined ? undefined : resolve(values.out) }
  } catch (error) {
    return fail(`${(error as Error).message}\nUsage: onesight-mcp <components directory> [--out <export directory>]`)
  }
}

const { directory, output } = readArguments()
if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) fail(`"${directory}" is not a directory.`)
await createServer(directory, { output }).connect(new StdioServerTransport())
