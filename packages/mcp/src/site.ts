import { existsSync } from 'node:fs'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { bundleCss } from '@onesight/core'
import { loadContent } from './content.js'
import type { Brand } from './files.js'
import { loadBrand, readBrandName, readLayer } from './files.js'
import { loadSettings, within } from './settings.js'

/** The site that the components are for, so that they are shown as they will look there. */
export interface Site {
  /** Its global styles in one text. They are never exported. */
  readonly styles: string
  /** Pixels around the component, or `null` for the usual space. */
  readonly margin: number | null
  readonly problems: readonly string[]
  /** Directory that the site serves at "/". */
  readonly publicDirectory: string | undefined
  /** The style files that belong to the site, and not to a package, with their text by their path. */
  readonly sources: ReadonlyMap<string, string>
  /** Files that the styles use, by the address given to them. */
  readonly files: ReadonlyMap<string, string>
  /** Directories with styles and texts that the user may edit. */
  readonly watched: readonly string[]
  /** What the project shares with others. */
  readonly brand: Brand | undefined
  /** Nothing outside this directory is read. */
  readonly root: string
}

/** What the browser needs to show a component. */
export interface SiteView extends Pick<Site, 'styles' | 'margin' | 'problems'> {
  /** Whether there is a place for its images. */
  readonly hasImages: boolean
}

/** Files that a design can show. No HTML and no scripts: the editor would run them. */
const TYPES: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg',
}

const FILES = '/@files/'
/** Before the address of an image of the brand, from its directory. */
export const BRAND_FILES = '/@brand'

/** Reads `onesight.json` and what it names. What is wrong in it goes to `problems`. */
export async function loadSite(directory: string): Promise<Site> {
  const { settings, problems: found, root, locate: find } = await loadSettings(directory)
  const content = await loadContent(directory)
  const { brand: named, problems: brandProblems } = await loadBrand(directory)
  // The images of a brand have the same address in its own editor.
  const own = named ? undefined : await readBrandName(directory)
  const brand = own === undefined ? named : { name: own, directory: await realpath(directory), ...(await readLayer(directory)) }
  const problems = [...found, ...content.problems, ...brandProblems]
  const files = new Map<string, string>()
  const watched = new Set(content.watched)
  if (brand) {
    watched.add(brand.directory)
    for (const entry of await readdir(brand.directory, { withFileTypes: true })) if (entry.isDirectory()) watched.add(join(brand.directory, entry.name))
  }
  const { public: publicPath, styles = [], margin = null } = settings
  const locate = async (path: string): Promise<string | undefined> => {
    const result = await find(path)
    if ('path' in result) return result.path
    problems.push(result.problem)
    return undefined
  }
  const show = (path: string): string => relative(root, path).split(sep).join('/')

  const texts: string[] = []
  const sources = new Map<string, string>()
  for (const style of styles) {
    watched.add(dirname(resolve(directory, style)))
    const path = await locate(style)
    if (path === undefined) continue
    const css = await readFile(path, 'utf8')
    const isOwn = (file: string): boolean => !file.split(sep).includes('node_modules')
    if (isOwn(path)) sources.set(path, css)
    texts.push(await bundleCss({ path: show(path), css }, {
      open: async (address, from) => {
        const found = await within(root, findStyle(address, join(root, from)))
        if (found === undefined) return undefined
        const text = await readFile(found, 'utf8')
        if (isOwn(found)) {
          watched.add(dirname(found))
          sources.set(found, text)
        }
        return { path: show(found), css: text }
      },
      address: (address, from) => {
        const [, path, rest] = /^([^?#]*)(.*)$/s.exec(address)!
        const file = show(resolve(root, dirname(from), decode(path!)))
        const url = FILES + file.split('/').map(encodeURIComponent).join('/')
        files.set(url, join(root, file))
        return url + rest
      },
      onProblem: (message) => problems.push(message),
    }))
  }
  return {
    styles: texts.join('\n'), margin, problems, files, sources, watched: [...watched].filter((path) => !relative(root, path).startsWith('..')), brand, root,
    publicDirectory: publicPath === undefined ? undefined : await locate(publicPath),
  }
}

export function viewOf({ styles, margin, problems, publicDirectory }: Site): SiteView {
  return { styles, margin, problems, hasImages: publicDirectory !== undefined }
}

/** The file of the site at an address, as the site would serve it. */
export async function readSiteFile(site: Site, pathname: string): Promise<{ content: Buffer; type: string } | undefined> {
  const type = TYPES[extname(pathname).toLowerCase()]
  if (!type) return undefined
  let path = site.files.get(pathname)
  if (path === undefined) {
    const name = decode(pathname)
    if (/(?:^|[/\\])\.|\0/.test(name)) return undefined
    const base = name.startsWith(`${BRAND_FILES}/`) ? site.brand?.directory : site.publicDirectory
    if (base === undefined) return undefined
    path = join(base, base === site.brand?.directory ? name.slice(BRAND_FILES.length) : name)
  }
  const found = await within(site.root, path)
  if (found === undefined || extname(found).toLowerCase() !== extname(pathname).toLowerCase()) return undefined
  return readFile(found).then((content) => ({ content, type }), () => undefined)
}

/** Like the bundlers: next to the file first, then in the installed packages. */
function findStyle(address: string, from: string): string | undefined {
  const [path] = address.split(/[?#]/)
  const beside = resolve(dirname(from), path!)
  if (existsSync(beside) && extname(beside) === '.css') return beside
  if (/^[./]/.test(path!)) return undefined
  const require = createRequire(from)
  const find = (name: string): string | undefined => {
    try {
      return require.resolve(name)
    } catch {
      return undefined
    }
  }
  const found = find(path!)
  if (found?.endsWith('.css')) return found
  // A package that names its styles only in its description, or does not export the file.
  for (const base of require.resolve.paths(path!) ?? []) {
    const direct = join(base, path!)
    if (!existsSync(direct)) continue
    if (direct.endsWith('.css')) return direct
    try {
      const { style } = require(join(direct, 'package.json')) as { style?: unknown }
      if (typeof style === 'string') return join(direct, style)
    } catch {
      return undefined
    }
  }
  return undefined
}

function decode(address: string): string {
  try {
    return decodeURIComponent(address)
  } catch {
    return address
  }
}
