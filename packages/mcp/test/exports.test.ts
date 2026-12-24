import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { exportToSite } from '../src/exports.js'

let root: string
let design: string
const settings = (value: unknown): Promise<void> => writeFile(join(design, 'onesight.json'), JSON.stringify(value))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'onesight-export-'))
  design = join(root, 'design')
  await writeFile(join(root, 'package.json'), '{}')
  await cp(fileURLToPath(new URL('../../../examples', import.meta.url)), design, { recursive: true })
  await settings({ export: { astro: '../src/design', vue: '../src/vue' } })
})
afterEach(() => rm(root, { recursive: true }))

describe('exportToSite', () => {
  it('writes the code where the settings say, and only what changed', async () => {
    const first = await exportToSite(design)
    expect(first).toMatchObject({ problems: [], errors: [] })
    expect(first.changed).toContain(join(root, 'src/design/user-list/user-list.astro'))
    expect(existsSync(join(root, 'src/vue/types.ts'))).toBe(true)
    expect((await exportToSite(design)).changed).toEqual([])
  })

  it('keeps the last code while the project has errors', async () => {
    await exportToSite(design)
    const path = join(root, 'src/design/user-list/user-list.astro')
    const before = await readFile(path, 'utf8')
    await writeFile(join(design, 'user-list/user-list.html'), '<template component="user-list"><p>{nothing}</p></template>')
    const { changed, errors } = await exportToSite(design)
    expect([changed, errors.length > 0]).toEqual([[], true])
    expect(await readFile(path, 'utf8')).toBe(before)
  })

  it('deletes the code of components that are gone, and nothing else', async () => {
    await exportToSite(design)
    await mkdir(join(root, 'src/design/my-own'))
    await writeFile(join(root, 'src/design/my-own/my-own.astro'), 'mine')
    await writeFile(join(root, 'src/design/tab-bar/notes.md'), 'mine')
    await rename(join(design, 'tab-bar'), join(root, 'tab-bar'))
    const { changed } = await exportToSite(design)
    expect(changed).toContain(join(root, 'src/design/tab-bar/tab-bar.astro'))
    expect(existsSync(join(root, 'src/design/tab-bar/tab-bar.astro'))).toBe(false)
    expect(existsSync(join(root, 'src/design/tab-bar/notes.md'))).toBe(true)
    expect(existsSync(join(root, 'src/design/my-own/my-own.astro'))).toBe(true)
  })

  it.each(['../..', '..', '.', './out', '../../out'])('refuses to write in %s', async (path) => {
    await settings({ export: { astro: path } })
    const { changed, problems } = await exportToSite(design)
    expect([changed, problems.length]).toEqual([[], 1])
  })
})
