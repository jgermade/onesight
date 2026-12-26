import { execFile, spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, it } from 'vitest'

const run = promisify(execFile)
const system = `${process.platform}-${process.arch}`
let home: string
let packages: string
let project: string

/** The packages of a release, with a script as the program, in a project that has them installed. */
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'onesight-npm-'))
  const archives = join(home, 'archives')
  await mkdir(archives)
  await writeFile(join(archives, 'onesight'), `#!/bin/sh
case "$1" in
  --fail) exit 3 ;;
  --wait) trap 'echo closed; exit 0' TERM; echo ready; while :; do sleep 0.05; done ;;
  *) echo "$# $2" ;;
esac
`)
  await chmod(join(archives, 'onesight'), 0o755)
  await writeFile(join(archives, 'THIRD-PARTY.txt'), 'others')
  for (const target of ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu', 'aarch64-apple-darwin']) {
    await run('tar', ['-czf', join(archives, `onesight-v1.2.3-${target}.tar.gz`), '-C', archives, 'onesight', 'THIRD-PARTY.txt'])
  }
  packages = join(home, 'packages')
  await run('node', [fileURLToPath(new URL('../npm/pack.mjs', import.meta.url)), '1.2.3', archives, packages])

  // As they are after publishing them: only what goes in the package.
  project = join(home, 'project')
  for (const [name, directory] of [['onesight', 'onesight'], [system, `@onesight/${system}`]] as const) {
    const { stdout } = await run('npm', ['pack', '--json', '--pack-destination', home], { cwd: join(packages, name) })
    const to = join(project, 'node_modules', directory)
    await mkdir(to, { recursive: true })
    const packed = JSON.parse(stdout)
    await run('tar', ['-xzf', join(home, (Array.isArray(packed) ? packed[0] : Object.values(packed)[0]).filename), '-C', to, '--strip-components', '1'])
  }
})
afterAll(() => rm(home, { recursive: true }))

const launcher = () => join(project, 'node_modules/onesight/onesight.js')

it('has a package for each system, and one that chooses', async () => {
  const main = JSON.parse(await readFile(join(packages, 'onesight/package.json'), 'utf8'))
  expect(main.version).toBe('1.2.3')
  expect(main.optionalDependencies).toEqual({ '@onesight/linux-x64': '1.2.3', '@onesight/linux-arm64': '1.2.3', '@onesight/darwin-arm64': '1.2.3' })
  expect(JSON.parse(await readFile(join(packages, 'linux-arm64/package.json'), 'utf8'))).toMatchObject({ name: '@onesight/linux-arm64', os: ['linux'], cpu: ['arm64'] })
  expect(await readFile(join(project, `node_modules/@onesight/${system}/THIRD-PARTY.txt`), 'utf8')).toBe('others')
})

it('runs the program with its options, and ends as it ends', async () => {
  expect((await run('node', [launcher(), 'src/design', 'two words'])).stdout).toBe('2 two words\n')
  await expect(run('node', [launcher(), '--fail'])).rejects.toMatchObject({ code: 3 })
})

it('closes the program when it is closed', async () => {
  const child = spawn('node', [launcher(), '--wait'])
  let text = ''
  child.stdout.on('data', (data) => { text += data })
  await expect.poll(() => text).toContain('ready')
  child.kill('SIGTERM')
  expect(await new Promise((resolve) => child.on('close', resolve))).toBe(0)
  expect(text).toContain('closed')
})

it('says what to do without a program for the system', async () => {
  await rm(join(project, 'node_modules/@onesight'), { recursive: true })
  await expect(run('node', [launcher()])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('use Docker') })
})
