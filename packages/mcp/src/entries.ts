import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { COMPONENT_NAME } from '@onesight/core'
import { BRAND, readBrandName } from './files.js'
import { SETTINGS, loadSettings, nameOf } from './settings.js'
import { SKIPPED } from './workspace.js'

/** A project or a brand under the directory of the first screen. */
export interface Entry {
  /** From that directory, with `/`. It is empty for the directory itself. */
  readonly path: string
  readonly name: string
  readonly isBrand: boolean
  /** The path of the brand that a project uses. */
  readonly brand: string | null
  readonly components: number
  /** When something in it changed for the last time. */
  readonly changed: number
}

const DEPTH = 4
export const slashes = (path: string): string => path.split(sep).join('/')

/** The projects and brands under a directory. */
export async function findEntries(folder: string, levels = DEPTH): Promise<Entry[]> {
  const root = await realpath(folder)
  const entries: Entry[] = []
  const look = async (directory: string, depth: number): Promise<void> => {
    const children = await readdir(directory, { withFileTypes: true }).catch(() => [])
    const names = children.filter((child) => child.isDirectory() && !child.name.startsWith('.') && !SKIPPED.has(child.name)).map(({ name }) => name)
    const brandName = children.some(({ name }) => name === BRAND) ? await readBrandName(directory) : undefined
    const components = await componentsIn(directory, names)
    const isProject = brandName === undefined && (components.length > 0 || children.some(({ name }) => name === SETTINGS))
    if (brandName !== undefined || isProject) {
      const [{ settings, locate }, name] = await Promise.all([loadSettings(directory), nameOf(directory)])
      const brand = isProject && settings.brand !== undefined ? await locate(settings.brand) : undefined
      entries.push({
        path: slashes(relative(root, directory)), name: brandName ?? name, isBrand: brandName !== undefined,
        brand: brand && 'path' in brand ? slashes(relative(root, brand.path)) : null,
        components: components.length, changed: await lastChange(directory, components),
      })
      // Only the directory that was asked for can have others inside.
      if (directory !== root) return
    }
    if (depth > 0) await Promise.all(names.filter((name) => !components.includes(name)).map((name) => look(join(directory, name), depth - 1)))
  }
  await look(root, levels)
  return entries.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
}

/** The exported code has the same files: only the ones of the format say `<template component>`. */
export async function componentsIn(directory: string, names: readonly string[]): Promise<string[]> {
  const found = await Promise.all(names.filter((name) => COMPONENT_NAME.test(name)).map(async (name) => {
    const html = await readFile(join(directory, name, `${name}.html`), 'utf8').catch(() => '')
    return new RegExp(`<template\\s[^>]*\\bcomponent="${name}"`).test(html) ? [name] : []
  }))
  return found.flat()
}

async function lastChange(directory: string, components: readonly string[]): Promise<number> {
  const paths = [SETTINGS, BRAND, 'tokens.css', ...components.flatMap((name) => ['html', 'css', 'fixtures.json'].map((end) => join(name, `${name}.${end}`)))]
  const times = await Promise.all(paths.map((path) => stat(join(directory, path)).then(({ mtimeMs }) => mtimeMs, () => 0)))
  return Math.round(Math.max(...times))
}
