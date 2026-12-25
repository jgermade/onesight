// Writes the licenses of what the program has inside: node rust/notices.mjs <file>
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const rust = dirname(fileURLToPath(import.meta.url))
const cargo = (...options) => execFileSync('cargo', [...options, '--locked'], { cwd: rust, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] })

// Without what is only for building it or for its tests, and with what each system needs.
const used = new Set(cargo('tree', '--package', 'onesight-server', '--package', 'onesight-wasm', '--edges', 'normal', '--target', 'all', '--prefix', 'none', '--format', '{p}')
  .split('\n').map((line) => line.split(' ').slice(0, 2).join(' ')))
const crates = JSON.parse(cargo('metadata', '--format-version', '1')).packages
  .filter(({ name, version, source }) => source && used.has(`${name} v${version}`))
  .map(({ name, version, license, manifest_path }) => ({ name, version, license, directory: dirname(manifest_path), from: `https://crates.io/crates/${name}/${version}` }))

// What Vite puts in the editor and in the scripts of the pages.
const modules = ['jq79', '@fontsource-variable/onest', '@a11y-checker/sdk', 'axe-core'].map((name) => {
  const directory = join(rust, '../node_modules', name)
  const { version, license } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  return { name, version, license, directory, from: `https://www.npmjs.com/package/${name}/v/${version}` }
})

const parts = [...crates, ...modules].sort((a, b) => a.name.localeCompare(b.name, 'en'))
const unknown = parts.filter(({ license }) => !license)
if (unknown.length > 0) throw new Error(`Without a license: ${unknown.map(({ name }) => name).join(', ')}`)

/** Many have the same text. */
const texts = new Map()
for (const part of parts) {
  const files = existsSync(part.directory) ? readdirSync(part.directory, { withFileTypes: true }) : []
  for (const file of files.filter((file) => file.isFile() && /^(un)?licen[sc]e|^copying|^notice|^copyright/i.test(file.name))) {
    const text = readFileSync(join(part.directory, file.name), 'utf8').replaceAll('\r\n', '\n').trim()
    texts.set(text, [...(texts.get(text) ?? []), `${part.name} ${part.version}`])
  }
}
const line = '-'.repeat(80)
const list = parts.map(({ name, version, license, from }) => `${name} ${version} (${license})\n  ${from}`)
const all = [...texts].map(([text, names]) => `${line}\n${names.join(', ')}\n${line}\n\n${text}\n`)
writeFileSync(process.argv[2], `onesight has inside the work of others, with these licenses. The code of each one is at its address.
SQLite, inside libsqlite3-sys, is in the public domain.

${list.join('\n')}

${all.join('\n')}`)
console.log(`${parts.length} parts, ${texts.size} texts`)
