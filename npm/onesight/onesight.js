#!/usr/bin/env node
// Runs the program, which is in the package of this system.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { constants } from 'node:os'

const system = `${process.platform}-${process.arch}`
let program
try {
  program = createRequire(import.meta.url).resolve(`@onesight/${system}/onesight`)
} catch {
  console.error(`onesight has no program for ${system} here. There is one for Linux with glibc (x64 and arm64) and for macOS (arm64).
If this is one of them, install again without leaving out the optional dependencies. In others, use Docker:
https://github.com/jgermade/onesight#install`)
  process.exit(1)
}

const child = spawn(program, process.argv.slice(2), { stdio: 'inherit' })
// Ctrl+C reaches both: the program closes what it has open, and this waits for it.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
child.on('error', (error) => {
  console.error(error.message)
  process.exit(1)
})
child.on('exit', (code, signal) => process.exit(code ?? 128 + constants.signals[signal]))
