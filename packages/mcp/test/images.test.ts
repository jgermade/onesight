import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listImages, saveImage } from '../src/images.js'
import type { Site } from '../src/site.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1])
const OTHER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2])
let base: string
let site: Site

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'onesight-images-')))
  await mkdir(join(base, 'public/photos/new ones'), { recursive: true })
  site = { styles: '', margin: null, problems: [], publicDirectory: join(base, 'public'), files: new Map(), sources: new Map(), watched: [], brand: undefined, root: base }
})
afterEach(() => rm(base, { recursive: true }))

describe('the images of a site', () => {
  it('are listed with their addresses', async () => {
    await writeFile(join(base, 'public/photos/new ones/a b.png'), PNG)
    await writeFile(join(base, 'public/robots.txt'), '')
    await mkdir(join(base, 'public/.cache'))
    await writeFile(join(base, 'public/.cache/x.png'), PNG)
    expect(await listImages(site)).toEqual([{ url: '/photos/new%20ones/a%20b.png', bytes: 5 }])
    expect(await listImages({ ...site, publicDirectory: undefined })).toEqual([])
  })

  it('are saved with a clean name, next to another one or in "images"', async () => {
    expect(await saveImage(site, 'Año Nuevo (1).PNG', undefined, PNG)).toBe('/images/ano-nuevo-1.png')
    expect(await saveImage(site, 'b.png', '/photos/new%20ones/a.png', PNG)).toBe('/photos/new%20ones/b.png')
    expect(await saveImage(site, '日本.png', 'https://example.com/photos/a.png', PNG)).toBe('/images/image.png')
    expect(await readFile(join(base, 'public/images/ano-nuevo-1.png'))).toEqual(PNG)
  })

  it('never replace a file', async () => {
    expect(await saveImage(site, 'a.png', undefined, PNG)).toBe('/images/a.png')
    expect(await saveImage(site, 'a.png', undefined, PNG)).toBe('/images/a.png')
    expect(await saveImage(site, 'a.png', undefined, OTHER)).toBe('/images/a-2.png')
    expect(await readFile(join(base, 'public/images/a.png'))).toEqual(PNG)
  })

  it('are only images', async () => {
    for (const [name, content] of [['a.html', '<p>'], ['a.png', 'x'], ['a.svg', '<html><svg/>'], ['a', '']] as const) {
      await expect(saveImage(site, name, undefined, Buffer.from(content))).rejects.toThrow('is not an image')
    }
    expect(await saveImage(site, 'a.svg', undefined, Buffer.from('<?xml version="1.0"?>\n<!-- a --><svg/>'))).toBe('/images/a.svg')
    // By what it is, and not by its name.
    expect(await saveImage(site, 'b.jpg', undefined, PNG)).toBe('/images/b.png')
    await expect(saveImage({ ...site, publicDirectory: undefined }, 'a.png', undefined, PNG)).rejects.toThrow('"public"')
  })

  it('stay in the public directory', async () => {
    await mkdir(join(base, 'private'))
    await symlink(join(base, 'private'), join(base, 'public/link'))
    for (const near of ['/../private/a.png', '/%2e%2e/private/a.png', '/..%2fprivate/a.png', '/link/a.png', '/none/a.png']) {
      expect(await saveImage(site, '../../a.png', near, PNG)).toBe('/images/a.png')
    }
    await rm(join(base, 'public/images'), { recursive: true })
    await symlink(join(base, 'private'), join(base, 'public/images'))
    await expect(saveImage(site, 'a.png', undefined, PNG)).rejects.toThrow('outside')
  })
})
