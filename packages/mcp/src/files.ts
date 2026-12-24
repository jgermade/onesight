import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ComponentSource, Edit, ProjectSource } from '@onesight/core'
import { COMPONENT_NAME, projectFiles } from '@onesight/core'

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
  return { types: await read('types.ts'), tokens: await read('tokens.css'), components }
}

/** Writes the files that the edits touched, as they are in `project`. */
export async function saveEdits(directory: string, project: ProjectSource, edits: readonly Edit[]): Promise<void> {
  const files = projectFiles(project)
  for (const file of new Set(edits.map((edit) => edit.file))) {
    const path = join(directory, file)
    const text = files.get(file)
    if (text === undefined) {
      await rm(path)
      continue
    }
    await mkdir(dirname(path), { recursive: true })
    // Written aside and renamed, so that nobody reads half a file.
    const temporary = `${path}.${process.pid}.tmp`
    await writeFile(temporary, text)
    await rename(temporary, path)
  }
}
