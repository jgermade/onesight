import { existsSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { bundleCss } from '@onesight/core'
import { z } from 'zod'

export const SETTINGS = 'onesight.json'

/** The site that the components are for, so that they are shown as they will look there. */
export interface Site {
  /** Its global styles in one text. They are never exported. */
  readonly styles: string
  /** Pixels around the component, or `null` for the usual space. */
  readonly margin: number | null
  readonly problems: readonly string[]
  /** Directory that the site serves at "/". */
  readonly publicDirectory: string | undefined
  /** Files that the styles use, by the address given to them. */
  readonly files: ReadonlyMap<string, string>
  /** Directories with styles that the user may edit. */
  readonly watched: readonly string[]
  /** Nothing outside this directory is read. */
  readonly root: string
}

/** What the browser needs to show a component. */
export type SiteView = Pick<Site, 'styles' | 'margin' | 'problems'>

const settingsSchema = z.strictObject({
  $schema: z.string().optional(),
  public: z.string().optional(),
  styles: z.array(z.string()).optional(),
  margin: z.number().int().min(0).max(200).optional(),
})

/** Files that a design can show. No HTML and no scripts: the editor would run them. */
const TYPES: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg',
}

const FILES = '/@files/'

/** Reads `onesight.json` and what it names. What is wrong in it goes to `problems`. */
export async function loadSite(directory: string): Promise<Site> {
  const root = await repositoryOf(directory)
  const problems: string[] = []
  const files = new Map<string, string>()
  const watched = new Set<string>()
  const none = { styles: '', margin: null, problems, publicDirectory: undefined, files, watched: [], root }

  const text = await readFile(join(directory, SETTINGS), 'utf8').catch(() => undefined)
  if (text === undefined) return none
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    problems.push(`${SETTINGS}: ${(error as Error).message}`)
    return none
  }
  const settings = settingsSchema.safeParse(json)
  if (!settings.success) {
    problems.push(...settings.error.issues.map(({ path, message }) => `${[SETTINGS, ...path].join(' ')}: ${message}`))
    return none
  }

  const { public: publicPath, styles = [], margin = null } = settings.data
  /** The real path of something in the settings, if it can be used. */
  const locate = async (path: string): Promise<string | undefined> => {
    const wanted = resolve(directory, path)
    const found = isAbsolute(path) ? undefined : await within(root, wanted)
    if (found === undefined) {
      problems.push(`${SETTINGS}: ${isAbsolute(path) ? `"${path}" must be relative to the components`
        : existsSync(wanted) ? `"${path}" is outside ${root}` : `there is no "${path}"`}.`)
    }
    return found
  }
  const show = (path: string): string => relative(root, path).split(sep).join('/')

  const texts: string[] = []
  for (const style of styles) {
    watched.add(dirname(resolve(directory, style)))
    const path = await locate(style)
    if (path === undefined) continue
    texts.push(await bundleCss({ path: show(path), css: await readFile(path, 'utf8') }, {
      open: async (address, from) => {
        const found = await within(root, findStyle(address, join(root, from)))
        if (found === undefined) return undefined
        if (!found.split(sep).includes('node_modules')) watched.add(dirname(found))
        return { path: show(found), css: await readFile(found, 'utf8') }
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
    styles: texts.join('\n'), margin, problems, files, watched: [...watched].filter((path) => !relative(root, path).startsWith('..')), root,
    publicDirectory: publicPath === undefined ? undefined : await locate(publicPath),
  }
}

export function viewOf({ styles, margin, problems }: Site): SiteView {
  return { styles, margin, problems }
}

/** The file of the site at an address, as the site would serve it. */
export async function readSiteFile(site: Site, pathname: string): Promise<{ content: Buffer; type: string } | undefined> {
  const type = TYPES[extname(pathname).toLowerCase()]
  if (!type) return undefined
  let path = site.files.get(pathname)
  if (path === undefined) {
    const name = decode(pathname)
    if (!site.publicDirectory || /(?:^|[/\\])\.|\0/.test(name)) return undefined
    path = join(site.publicDirectory, name)
  }
  const found = await within(site.root, path)
  if (found === undefined || extname(found).toLowerCase() !== extname(pathname).toLowerCase()) return undefined
  return readFile(found).then((content) => ({ content, type }), () => undefined)
}

/** The closest directory above with a repository or a package: what the settings can reach. */
async function repositoryOf(directory: string): Promise<string> {
  const start = await realpath(directory)
  for (const mark of ['.git', 'package.json']) {
    for (let current = start; ; current = dirname(current)) {
      if (existsSync(join(current, mark))) return current
      if (dirname(current) === current) break
    }
  }
  return start
}

/** The real path of a file, or `undefined` if it does not exist or is out of the root. */
async function within(root: string, path: string | undefined): Promise<string | undefined> {
  const found = path === undefined ? undefined : await realpath(path).catch(() => undefined)
  return found !== undefined && (found === root || found.startsWith(root + sep)) ? found : undefined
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
