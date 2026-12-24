import type { ProjectSource } from './validate.js'

/** A replacement in one file. `null` stands for a file that does not exist. */
export interface Edit {
  readonly file: string
  readonly start: number
  readonly before: string | null
  readonly after: string | null
}

const COMPONENT_FILE = /^([^/]+)\/\1\.(html|css|fixtures\.json)$/

type Part = 'html' | 'css' | 'fixtures'

/** Every file of a project by its path from the components directory. */
export function projectFiles(project: ProjectSource): Map<string, string> {
  const files = new Map([['types.ts', project.types], ['tokens.css', project.tokens]])
  for (const [name, { html, css, fixtures }] of Object.entries(project.components)) {
    files.set(`${name}/${name}.html`, html).set(`${name}/${name}.css`, css).set(`${name}/${name}.fixtures.json`, fixtures)
  }
  return files
}

function projectFrom(files: ReadonlyMap<string, string>): ProjectSource {
  const components: Record<string, Record<Part, string>> = {}
  for (const [file, text] of files) {
    const match = COMPONENT_FILE.exec(file)
    if (!match) continue
    const component = (components[match[1]!] ??= { html: '', css: '', fixtures: '' })
    component[match[2] === 'fixtures.json' ? 'fixtures' : (match[2] as Part)] = text
  }
  return { types: files.get('types.ts') ?? '', tokens: files.get('tokens.css') ?? '', components }
}

/** The smallest replacement per file that turns one project into the other. */
export function diffProjects(from: ProjectSource, to: ProjectSource): Edit[] {
  const old = projectFiles(from)
  const current = projectFiles(to)
  const edits: Edit[] = []
  for (const file of new Set([...old.keys(), ...current.keys()])) {
    const before = old.get(file) ?? null
    const after = current.get(file) ?? null
    if (before === after) continue
    if (before === null || after === null) {
      edits.push({ file, start: 0, before, after })
      continue
    }
    let start = 0
    while (start < before.length && before[start] === after[start]) start++
    let end = 0
    const limit = Math.min(before.length, after.length) - start
    while (end < limit && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
    edits.push({ file, start, before: before.slice(start, before.length - end), after: after.slice(start, after.length - end) })
  }
  return edits
}

/** Edits that undo the given ones. */
export function invertEdits(edits: readonly Edit[]): Edit[] {
  return edits.map(({ file, start, before, after }) => ({ file, start, before: after, after: before })).reverse()
}

/** Applies edits to the project they were made for. Throws if a file has changed since. */
export function applyEdits(project: ProjectSource, edits: readonly Edit[]): ProjectSource {
  const files = projectFiles(project)
  for (const { file, start, before, after } of edits) {
    const text = files.get(file)
    const matches = before === null ? text === undefined : after === null ? text === before : text?.startsWith(before, start)
    if (!matches) throw new Error(`"${file}" is not in the state this edit expects.`)
    if (after === null) files.delete(file)
    else if (before === null) files.set(file, after)
    else files.set(file, text!.slice(0, start) + after + text!.slice(start + before.length))
  }
  return { ...projectFrom(files), ...(project.content && { content: project.content }) }
}
