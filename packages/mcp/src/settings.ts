import { existsSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { z } from 'zod'

export const SETTINGS = 'onesight.json'
const LANGUAGE = '{language}'
const EXPORT_TARGETS = ['vue', 'react', 'svelte', 'jq79', 'astro'] as const
export type ExportTarget = (typeof EXPORT_TARGETS)[number]

const settingsSchema = z.strictObject({
  $schema: z.string().optional(),
  /** How people call the project. */
  name: z.string().trim().min(1).max(80).optional(),
  public: z.string().optional(),
  styles: z.array(z.string()).optional(),
  /** The brand whose values, components and images it shares. */
  brand: z.string().optional(),
  /** Where the code of each target goes after every change. */
  export: z.partialRecord(z.enum(EXPORT_TARGETS), z.string()).optional(),
  margin: z.number().int().min(0).max(200).optional(),
  content: z.strictObject({
    path: z.string().refine((path) => path.split('/').filter((part) => part === LANGUAGE).length === 1,
      `It is a directory with "${LANGUAGE}" as one of its parts.`),
    languages: z.array(z.string().regex(/^[A-Za-z0-9_-]+$/)).min(1),
  }).optional(),
})
export type Settings = z.infer<typeof settingsSchema>

export interface LoadedSettings {
  readonly settings: Settings
  readonly problems: readonly string[]
  /** Nothing outside this directory is read or written. */
  readonly root: string
  /** The real path of something in the settings, or why it cannot be used. */
  locate(path: string): Promise<{ readonly path: string } | { readonly problem: string }>
}

/** Reads the `onesight.json` of a components directory. What is wrong in it goes to `problems`. */
export async function loadSettings(directory: string): Promise<LoadedSettings> {
  const root = await repositoryOf(directory)
  const locate: LoadedSettings['locate'] = async (path) => {
    if (isAbsolute(path)) return { problem: `${SETTINGS}: "${path}" must be relative to the components.` }
    const wanted = resolve(directory, path)
    const found = await within(root, wanted)
    if (found !== undefined) return { path: found }
    return { problem: `${SETTINGS}: ${existsSync(wanted) ? `"${path}" is outside ${root}` : `there is no "${path}"`}.` }
  }
  const text = await readFile(join(directory, SETTINGS), 'utf8').catch(() => undefined)
  if (text === undefined) return { settings: {}, problems: [], root, locate }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    return { settings: {}, problems: [`${SETTINGS}: ${(error as Error).message}`], root, locate }
  }
  const parsed = settingsSchema.safeParse(json)
  if (parsed.success) return { settings: parsed.data, problems: [], root, locate }
  const problems = parsed.error.issues.map(({ path, message }) => `${[SETTINGS, ...path].join(' ')}: ${message}`)
  return { settings: {}, problems, root, locate }
}

/** Marks a directory whose projects share brands, when they are not in one repository. */
export const WORKSPACE = 'onesight.workspace.json'
const MARKS = [WORKSPACE, '.git', 'package.json']

/** Whether something says how far a project in this directory may reach. */
export const hasRoot = async (directory: string): Promise<boolean> => MARKS.some((mark) => existsSync(join(directory, mark))) || await repositoryOf(directory) !== await realpath(directory)

/** The closest directory above with a workspace, a repository or a package: what the settings can reach. */
async function repositoryOf(directory: string): Promise<string> {
  const start = await realpath(directory)
  for (const mark of MARKS) {
    for (let current = start; ; current = dirname(current)) {
      if (existsSync(join(current, mark))) return current
      if (dirname(current) === current) break
    }
  }
  return start
}

/** The real path of a file, or `undefined` if it does not exist or is out of the root. */
export async function within(root: string, path: string | undefined): Promise<string | undefined> {
  const found = path === undefined ? undefined : await realpath(path).catch(() => undefined)
  return found !== undefined && (found === root || found.startsWith(root + sep)) ? found : undefined
}

/** Directories that say what is in them, and not of what project it is. */
const PLAIN_NAMES = new Set(['design', 'components', 'onesight', 'src', 'ui'])

/** The name of a project: its own, or the one of its directory. */
export async function nameOf(directory: string): Promise<string> {
  const { settings } = await loadSettings(directory)
  if (settings.name !== undefined) return settings.name
  let path = await realpath(directory)
  while (PLAIN_NAMES.has(basename(path)) && dirname(path) !== path) path = dirname(path)
  return basename(path)
}
