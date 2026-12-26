// Makes the packages of npm from the archives of a release: node npm/pack.mjs <version> <archives> <output>
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [version, archives, output] = process.argv.slice(2)
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? '') || !output) throw new Error('node npm/pack.mjs <version> <archives> <output>')

const SYSTEMS = {
  'linux-x64': { target: 'x86_64-unknown-linux-gnu', only: { os: ['linux'], cpu: ['x64'], libc: ['glibc'] } },
  'linux-arm64': { target: 'aarch64-unknown-linux-gnu', only: { os: ['linux'], cpu: ['arm64'], libc: ['glibc'] } },
  'darwin-arm64': { target: 'aarch64-apple-darwin', only: { os: ['darwin'], cpu: ['arm64'] } },
}
const here = dirname(fileURLToPath(import.meta.url))
const main = JSON.parse(readFileSync(join(here, 'onesight/package.json'), 'utf8'))
const { license, repository, homepage } = main
const write = (directory, content) => writeFileSync(join(directory, 'package.json'), `${JSON.stringify(content, null, 2)}\n`)

for (const [system, { target, only }] of Object.entries(SYSTEMS)) {
  const directory = join(output, system)
  mkdirSync(directory, { recursive: true })
  const archive = readdirSync(archives).find((name) => name.endsWith(`-${target}.tar.gz`))
  if (!archive) throw new Error(`There is no archive for ${target}.`)
  execFileSync('tar', ['-xzf', resolve(archives, archive), '-C', directory])
  write(directory, { name: `@onesight/${system}`, version, description: `The program of onesight for ${system}.`, license, repository, homepage, files: ['*'], ...only })
  writeFileSync(join(directory, 'README.md'), `The program of [onesight](https://www.npmjs.com/package/onesight) for ${system}. Install \`onesight\`, not this.\n`)
}
const directory = join(output, 'onesight')
cpSync(join(here, 'onesight'), directory, { recursive: true })
for (const name of ['LICENSE-MIT', 'LICENSE-APACHE']) copyFileSync(join(here, '..', name), join(directory, name))
write(directory, { ...main, version, optionalDependencies: Object.fromEntries(Object.keys(SYSTEMS).map((system) => [`@onesight/${system}`, version])) })
