import { existsSync } from 'node:fs'
import { readFile, readdir, realpath, rm, rmdir } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { CompiledProject } from '@onesight/core'
import { COMPONENT_NAME, compileProject } from '@onesight/core'
import { exportAstro } from '@onesight/export-astro'
import { exportJq79 } from '@onesight/export-jq79'
import { exportReact } from '@onesight/export-react'
import { exportSvelte } from '@onesight/export-svelte'
import { exportVue } from '@onesight/export-vue'
import { loadLayers, saveFiles } from './files.js'
import type { ExportTarget } from './settings.js'
import { SETTINGS, loadSettings, within } from './settings.js'

export const EXPORTERS = { vue: exportVue, react: exportReact, svelte: exportSvelte, jq79: exportJq79, astro: exportAstro }

export interface Exported {
  /** Paths of the files that changed. */
  readonly changed: readonly string[]
  readonly warnings: readonly string[]
  /** What is wrong with the directories to write to. */
  readonly problems: readonly string[]
  /** Errors of the project or of its settings, which stop the export. */
  readonly errors: readonly string[]
}

/**
 * Writes the code of every component where `onesight.json` says. With errors in the project
 * nothing is written: the site keeps the last version that worked.
 */
export async function exportToSite(directory: string): Promise<Exported> {
  const { settings, root, problems: found } = await loadSettings(directory)
  const outputs = Object.entries(settings.export ?? {}) as [ExportTarget, string][]
  if (outputs.length === 0) return { changed: [], warnings: [], problems: [], errors: found }
  const { project, brand } = await loadLayers(directory)
  const result = compileProject(project)
  if (!result.ok) return { changed: [], warnings: [], problems: [], errors: result.diagnostics.map(({ file, message }) => `${file}: ${message}`) }
  const changed: string[] = []
  const warnings: string[] = []
  const problems: string[] = []
  for (const [target, path] of outputs) {
    const output = resolve(directory, path)
    const problem = await problemWith(output, directory, root) ?? (brand && await problemWith(output, brand.directory, root))
    if (problem !== undefined) {
      problems.push(`${SETTINGS}: "${path}" ${problem}.`)
      continue
    }
    const { files, warnings: own } = EXPORTERS[target](result.project)
    changed.push(...(await saveFiles(output, files)).map((file) => join(output, file)), ...await removeGone(output, result.project))
    warnings.push(...own)
  }
  return { changed, warnings, problems, errors: [] }
}

async function problemWith(output: string, directory: string, root: string): Promise<string | undefined> {
  let existing = output
  while (!existsSync(existing)) existing = dirname(existing)
  const real = await within(root, existing)
  if (real === undefined) return `is outside ${root}`
  // Exported files among the components would be read as components.
  const [target, source] = [join(real, relative(existing, output)), await realpath(directory)]
  return target === root || `${source}${sep}`.startsWith(`${target}${sep}`) || target.startsWith(`${source}${sep}`)
    ? 'needs a directory of its own' : undefined
}

/** Deletes what was exported for components that are no longer there, and nothing else. */
async function removeGone(output: string, project: CompiledProject): Promise<string[]> {
  const removed: string[] = []
  for (const entry of await readdir(output, { withFileTypes: true })) {
    if (!entry.isDirectory() || !COMPONENT_NAME.test(entry.name) || project.components.has(entry.name)) continue
    const parent = join(output, entry.name)
    for (const file of await readdir(parent, { withFileTypes: true })) {
      const path = join(parent, file.name)
      if (!file.isFile() || !(await readFile(path, 'utf8')).slice(0, 200).includes(`Generated from ${entry.name}.`)) continue
      await rm(path)
      removed.push(path)
    }
    await rmdir(parent).catch(() => undefined)
  }
  return removed
}
