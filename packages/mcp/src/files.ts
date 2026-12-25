import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { ComponentSource, ProjectSource } from '@onesight/core'
import { COMPONENT_NAME } from '@onesight/core'
import { z } from 'zod'
import { loadContent } from './content.js'
import { SETTINGS, loadSettings } from './settings.js'

/** The brand of a project: what it shares with others. */
export interface Brand {
  readonly name: string
  readonly directory: string
  readonly types: string
  readonly tokens: string
  readonly components: Readonly<Record<string, ComponentSource>>
}

/** A project, and the layers that it is made of. */
export interface Layers {
  /** All together: what is of the project goes over what is of the brand. */
  readonly project: ProjectSource
  /** Only what is in its own directory. */
  readonly own: Omit<ProjectSource, 'content'>
  readonly brand: Brand | undefined
}

/** Marks a directory as a brand, and gives its name. */
export const BRAND = 'brand.json'
const brandSchema = z.object({ name: z.string().trim().min(1).max(80) })

/** Reads a components directory with its brand. A missing file reads as empty text. */
export async function loadLayers(directory: string): Promise<Layers> {
  const [own, { data }, { brand }] = await Promise.all([readLayer(directory), loadContent(directory), loadBrand(directory)])
  const project = brand
    ? { types: withLayer(brand.types, own.types), tokens: withLayer(brand.tokens, own.tokens), components: { ...brand.components, ...own.components } } : own
  return { project: { ...project, ...(data && { content: data }) }, own, brand }
}
export const loadProject = async (directory: string): Promise<ProjectSource> => (await loadLayers(directory)).project

/** One text over another one, each in its own lines. */
export function withLayer(under: string, over: string): string {
  return under === '' || over === '' ? under + over : `${startOf(under)}${over}`
}
const startOf = (under: string): string => (under.endsWith('\n') || under === '' ? under : `${under}\n`)

/** The two texts of `withLayer` after a change in one of them, or `undefined` if both changed. */
export function splitLayers(text: string, under: string, over: string): { under: string; over: string } | undefined {
  if (text === withLayer(under, over)) return { under, over }
  if (text.startsWith(startOf(under))) return { under, over: over === '' ? text.slice(startOf(under).length).trimStart() : text.slice(startOf(under).length) }
  return over !== '' && text.endsWith(over) ? { under: text.slice(0, -over.length), over } : undefined
}

/** The brand that `onesight.json` names. What is wrong with it goes to `problems`. */
export async function loadBrand(directory: string): Promise<{ brand: Brand | undefined; problems: string[] }> {
  const { settings, locate } = await loadSettings(directory)
  if (settings.brand === undefined) return { brand: undefined, problems: [] }
  const found = await locate(settings.brand)
  if ('problem' in found) return { brand: undefined, problems: [found.problem] }
  if (found.path === await realpath(directory)) return { brand: undefined, problems: [`${SETTINGS}: a project cannot be its own brand.`] }
  const name = await readBrandName(found.path)
  if (name === undefined) return { brand: undefined, problems: [`${SETTINGS}: "${settings.brand}" has no ${BRAND} with a "name".`] }
  return { brand: { name, directory: found.path, ...(await readLayer(found.path)) }, problems: [] }
}

/** The name of a brand, if the directory has one. */
export async function readBrandName(directory: string): Promise<string | undefined> {
  try {
    return brandSchema.parse(JSON.parse(await readFile(join(directory, BRAND), 'utf8'))).name
  } catch {
    return undefined
  }
}

export async function readLayer(directory: string): Promise<Layers['own']> {
  const read = async (path: string): Promise<string> => {
    try {
      return await readFile(join(directory, path), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
      throw error
    }
  }
  const components: Record<string, ComponentSource> = {}
  const entries = await readdir(directory, { withFileTypes: true })
  const names = entries.filter((entry) => entry.isDirectory() && COMPONENT_NAME.test(entry.name)).map(({ name }) => name).sort()
  for (const name of names) {
    const html = await read(`${name}/${name}.html`)
    if (html === '') continue
    components[name] = { html, css: await read(`${name}/${name}.css`), fixtures: await read(`${name}/${name}.fixtures.json`) }
  }
  return { types: await read('types.ts'), tokens: await read('tokens.css'), components }
}

/** Writes generated files, and returns the paths of the ones that changed. */
export async function saveFiles(directory: string, files: Readonly<Record<string, string>>): Promise<string[]> {
  const changed: string[] = []
  for (const [file, text] of Object.entries(files)) {
    const path = join(directory, file)
    const current = await readFile(path, 'utf8').catch(() => undefined)
    if (current === text) continue
    await write(path, text)
    changed.push(file)
  }
  return changed
}

/** Writes files by their path, absolute or in the directory. `null` deletes one. */
export async function writeFiles(directory: string, files: ReadonlyMap<string, string | null>): Promise<void> {
  for (const [file, text] of files) {
    if (text === null) await rm(resolve(directory, file), { force: true })
    else await write(resolve(directory, file), text)
  }
}

/** Writes aside and renames, so that nobody reads half a file. */
async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, text)
  await rename(temporary, path)
}
