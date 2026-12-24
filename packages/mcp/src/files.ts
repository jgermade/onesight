import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { ComponentSource, ProjectSource } from '@onesight/core'
import { COMPONENT_NAME } from '@onesight/core'
import { loadContent } from './content.js'

/** Reads a components directory. A missing file reads as empty text. */
export async function loadProject(directory: string): Promise<ProjectSource> {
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
  const { data } = await loadContent(directory)
  return { types: await read('types.ts'), tokens: await read('tokens.css'), components, ...(data && { content: data }) }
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
