import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { within } from './settings.js'
import type { Site } from './site.js'
import { BRAND_FILES } from './site.js'

export interface SiteImage {
  /** Its address in the site. */
  readonly url: string
  readonly bytes: number
}

const startsWith = (...bytes: number[]) => (content: Buffer): boolean => bytes.every((byte, index) => content[index] === byte)
const has = (text: string, at: number) => (content: Buffer): boolean => content.toString('latin1', at, at + text.length) === text
const isJpeg = startsWith(0xff, 0xd8, 0xff)

/** The images that a page can show, and how their files start. */
const KINDS: Readonly<Record<string, (content: Buffer) => boolean>> = {
  '.png': startsWith(0x89, 0x50, 0x4e, 0x47), '.jpg': isJpeg, '.jpeg': isJpeg, '.gif': has('GIF8', 0),
  '.webp': (content) => has('RIFF', 0)(content) && has('WEBP', 8)(content), '.avif': has('ftyp', 4),
  '.svg': (content) => /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s/>]/i.test(content.toString('utf8', 0, 4096)),
}
const MAX_IMAGES = 2000

/** The images in the public directory of the site. */
export async function listImages({ publicDirectory: base }: Pick<Site, 'publicDirectory'>): Promise<SiteImage[]> {
  if (base === undefined) return []
  const files = await readdir(base, { recursive: true, withFileTypes: true })
  const found = files.filter((file) => file.isFile() && KINDS[extname(file.name).toLowerCase()])
    .map((file) => join(file.parentPath, file.name)).filter((path) => !/[/\\]\./.test(path.slice(base.length))).sort().slice(0, MAX_IMAGES)
  return Promise.all(found.map(async (path) => ({ url: addressOf(base, path), bytes: (await stat(path)).size })))
}

/** The images of the brand, which are in its `images` directory. */
export async function listBrandImages({ brand }: Site): Promise<SiteImage[]> {
  if (!brand || !existsSync(join(brand.directory, 'images'))) return []
  return (await listImages({ publicDirectory: join(brand.directory, 'images') })).map(({ url, bytes }) => ({ url: `${BRAND_FILES}/images${url}`, bytes }))
}

export async function saveBrandImage({ brand }: Site, name: string, content: Buffer): Promise<string> {
  if (!brand) throw new ImageError('This project has no brand yet.')
  return BRAND_FILES + await saveImage({ publicDirectory: brand.directory }, name, undefined, content)
}

export class ImageError extends Error {}

/**
 * Saves an image in the public directory, in the folder of another one or in `images`. It never
 * replaces a file: a different one with the same name gets another name.
 */
export async function saveImage(site: Pick<Site, 'publicDirectory'>, name: string, near: string | undefined, content: Buffer): Promise<string> {
  const base = site.publicDirectory
  if (base === undefined) throw new ImageError('Set "public" in onesight.json to add images.')
  const given = extname(name)
  // Some files say that they are another kind, and the browsers show them anyway.
  const extension = KINDS[given.toLowerCase()]?.(content) ? given.toLowerCase() : Object.keys(KINDS).find((kind) => KINDS[kind]!(content))
  if (extension === undefined) throw new ImageError(`"${name}" is not an image that a page can show.`)
  const stem = name.slice(0, name.length - given.length).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'image'
  const folder = await folderOf(base, near)
  for (let number = 1; ; number++) {
    const path = join(folder, `${stem}${number === 1 ? '' : `-${number}`}${extension}`)
    try {
      await writeFile(path, content, { flag: 'wx' })
      return addressOf(base, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if ((await readFile(path).catch(() => undefined))?.equals(content)) return addressOf(base, path)
    }
  }
}

async function folderOf(base: string, near: string | undefined): Promise<string> {
  const parts = near?.startsWith('/') ? near.split('/').slice(1, -1).map(decode) : undefined
  if (parts?.length && parts.every((part) => part !== undefined && !/^\.|[/\\\0]/.test(part) && part !== '')) {
    const found = await within(base, join(base, ...(parts as string[])))
    if (found !== undefined) return found
  }
  const path = join(base, 'images')
  await mkdir(path, { recursive: true })
  const found = await within(base, path)
  if (found === undefined) throw new ImageError('The "images" directory is outside the public one.')
  return found
}

const addressOf = (base: string, path: string): string =>
  path.slice(base.length).split(sep).map((part) => encodeURIComponent(part)).join('/')

function decode(part: string): string | undefined {
  try {
    return decodeURIComponent(part)
  } catch {
    return undefined
  }
}
