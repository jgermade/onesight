import { existsSync } from 'node:fs'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import type { ComponentSource } from '@onesight/core'
import {
  COMPONENT_NAME, FormatError, countUses, designValues, dropValue, renameComponentIn, renameValue, renameValueIn, setDesignValue, usesComponent, validateProject,
} from '@onesight/core'
import { findEntries, slashes } from './entries.js'
import type { Layers } from './files.js'
import { loadLayers, readBrandName } from './files.js'
import { loadSettings, nameOf } from './settings.js'
import { loadSite } from './site.js'
import type { Change, KnownValue } from './workspace.js'
import { SKIPPED, VALUES, knownValues, partsOf, saveTexts, variablesIn } from './workspace.js'

export type NamedKind = 'value' | 'component'
export type NameChange =
  | { readonly action: 'rename'; readonly kind: NamedKind; readonly name: string; readonly to: string }
  /** Uses another value instead, and deletes this one. */
  | { readonly action: 'replace'; readonly name: string; readonly to: string }
  | { readonly action: 'remove'; readonly kind: NamedKind; readonly name: string }

/** A project or a brand where a name can be used. */
interface Member {
  readonly name: string
  readonly directory: string
  readonly layers: Layers
  readonly sources: ReadonlyMap<string, string>
}

async function memberIn(directory: string): Promise<Member> {
  const [name, layers, { sources }] = await Promise.all([readBrandName(directory).then((brand) => brand ?? nameOf(directory)), loadLayers(directory), loadSite(directory)])
  return { name, directory: await realpath(directory), layers, sources }
}

const declares = (css: string, name: string): boolean => css.includes(name) && designValuesOrNone(css).has(name)
function designValuesOrNone(css: string): Set<string> {
  try {
    return new Set(designValues(css).map(({ name }) => name))
  } catch {
    return new Set()
  }
}

/** The project and, if what has the name is shared, everyone who can use it. The project is the first. */
async function membersFor(directory: string, kind: NamedKind, name: string): Promise<Member[]> {
  const here = await memberIn(directory)
  const { brand } = here.layers
  const isShared = brand && (kind === 'value' ? declares(brand.tokens, name) : Object.hasOwn(brand.components, name))
  const owner = await readBrandName(directory) !== undefined ? here.directory : isShared ? brand.directory : undefined
  const files = kind === 'value' ? [...here.sources].filter(([, css]) => declares(css, name)).map(([file]) => file) : []
  if (owner === undefined && files.length === 0) return [here]
  const { root } = await loadSettings(directory)
  const others = new Set((await findEntries(root, 6)).map(({ path }) => join(root, path)))
  if (owner !== undefined) others.add(owner)
  others.delete(here.directory)
  const found = await Promise.all([...others].map(memberIn))
  return [here, ...found.filter((member) => member.directory === owner || (owner !== undefined && member.layers.brand?.directory === owner) || files.some((file) => member.sources.has(file)))]
}

/** The texts of the members, by their path. */
function textsOf(members: readonly Member[]): Map<string, string> {
  const texts = new Map<string, string>()
  for (const { directory, layers: { own }, sources } of members) {
    if (own.tokens !== '') texts.set(join(directory, 'tokens.css'), own.tokens)
    sources.forEach((css, file) => texts.set(file, css))
    for (const [name, source] of Object.entries(own.components)) for (const [file, text] of partsOf(name, source)) texts.set(join(directory, file), text)
  }
  return texts
}

/** Where a name is used, before changing it. */
export interface Uses {
  readonly count: number
  /** Components that use a component. */
  readonly components: readonly string[]
  /** Whether it is the project's own one, over the one of the brand, which comes back without it. */
  readonly isCopy: boolean
  /** The projects that change with it, the brand included. */
  readonly projects: readonly string[]
  /** Files that onesight does not change, from the root of the repository. */
  readonly outside: readonly string[]
}

export async function usesOf(directory: string, kind: NamedKind, name: string): Promise<Uses> {
  const members = await membersFor(directory, kind, name)
  const texts = textsOf(members)
  const components = kind === 'value' ? [] : members.flatMap((member) => usersIn(member, name))
  return {
    count: kind === 'value' ? [...texts.values()].reduce((sum, text) => sum + countUses(text, name), 0) : components.length,
    components: [...new Set(components)],
    isCopy: isCopyIn(members[0]!, kind, name),
    projects: members.map((member) => member.name),
    outside: await usesOutside(directory, members, texts, kind, name),
  }
}

const isCopyIn = ({ layers: { own, brand } }: Member, kind: NamedKind, name: string): boolean =>
  kind === 'component' && brand !== undefined && Object.hasOwn(own.components, name) && Object.hasOwn(brand.components, name)
const usersIn = ({ layers: { own } }: Member, name: string): string[] =>
  Object.entries(own.components).filter(([other, source]) => other !== name && usesComponent(source, name)).map(([other]) => other)

const CODE = new Set(['.astro', '.vue', '.svelte', '.jsx', '.tsx', '.js', '.ts', '.mjs', '.html', '.mdx', '.css', '.scss', '.sass', '.less'])
const MAX_FILES = 5000

/** Other code of the repository that has the name. What onesight exports has it too, and changes on its own. */
async function usesOutside(directory: string, members: readonly Member[], texts: ReadonlyMap<string, string>, kind: NamedKind, name: string): Promise<string[]> {
  const { root } = await loadSettings(directory)
  const projects = (await findEntries(root, 6)).map(({ path }) => join(root, path))
  // Another package has its own names. A brand has no code around it.
  const isBrand = await Promise.all(members.map((member) => readBrandName(member.directory)))
  const bases = [...new Set(members.flatMap((member, index) => (isBrand[index] === undefined ? [packageOf(member.directory, root)] : [])))]
  const exported = await Promise.all(members.map(async (member) => Object.values((await loadSettings(member.directory)).settings.export ?? {}).map((path) => resolve(member.directory, path))))
  const skipped = new Set(exported.flat())
  const isDesign = (path: string): boolean => projects.some((project) => path === join(project, 'tokens.css') || /^([a-z\d-]+)[/\\]\1\.(?:html|css)$/.test(relative(project, path)))
  const pascal = name.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('')
  const pattern = kind === 'value' ? new RegExp(`(?<![\\w-])${name}(?![\\w-])`) : new RegExp(`<${name}(?=[\\s/>])|/${name}(?=["'/.])|\\b${pascal}\\b`)
  const files: string[] = []
  const look = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
      const path = join(current, entry.name)
      if (entry.name.startsWith('.') || files.length >= MAX_FILES) continue
      if (entry.isDirectory() && !SKIPPED.has(entry.name) && !skipped.has(path)) await look(path)
      else if (entry.isFile() && CODE.has(extname(entry.name)) && !texts.has(path) && !isDesign(path)) files.push(path)
    }
  }
  for (const base of bases) await look(base)
  const found = await Promise.all([...new Set(files)].map(async (path) => {
    const text = await readFile(path, 'utf8').catch(() => '')
    return pattern.test(text) && !text.slice(0, 200).includes('Generated from ') ? [slashes(relative(root, path))] : []
  }))
  return found.flat().sort()
}

/** The directory of the package that a project is in, or its own. */
function packageOf(directory: string, root: string): string {
  for (let current = directory; ; current = dirname(current)) {
    if (existsSync(join(current, 'package.json'))) return current
    if (current === root || dirname(current) === current) return directory
  }
}

/**
 * Changes a name everywhere, or takes it away, in one step. Call it inside the queue of the
 * directory.
 */
export async function applyName(directory: string, change: NameChange): Promise<Change> {
  const { name } = change
  const kind = change.action === 'replace' ? 'value' : change.kind
  const members = await membersFor(directory, kind, name)
  const { project, brand } = members[0]!.layers
  const refuse = (reason: 'missing' | 'invalid', message: string): Change => ({ ok: false, reason, project, message })
  const before = textsOf(members)
  const after = new Map<string, string | null>(before)
  const save = (component: string, previous?: string): Promise<Change> => saveTexts(directory, project, component, before, after, previous)
  const isIn = (member: Member): string => (member === members[0] ? '' : ` in "${member.name}"`)

  if (kind === 'component') {
    if (!Object.hasOwn(project.components, name)) return refuse('missing', `There is no component "${name}".`)
    if (change.action === 'remove') {
      const isCopy = isCopyIn(members[0]!, kind, name)
      const users = isCopy ? [] : members.flatMap((member) => usersIn(member, name).map((user) => `"${user}"${isIn(member)}`))
      if (users.length > 0) return refuse('invalid', `"${name}" is used in ${users.join(', ')}. Take it out of there first.`)
      // Of one of the brand, a project may have its own, which stays.
      const holder = isCopy ? members[0]! : members.find(({ directory: path }) => path === brand?.directory) ?? members[0]!
      for (const [file] of partsOf(name, holder.layers.own.components[name]!)) after.set(join(holder.directory, file), null)
      return save(name)
    }
    const { to } = change
    if (!COMPONENT_NAME.test(to)) return refuse('invalid', `"${to}" is not a name for a component: it has two words or more, as price-card.`)
    const taken = members.find((member) => Object.hasOwn(member.layers.project.components, to))
    if (taken) return refuse('invalid', `There is already a "${to}"${isIn(taken)}.`)
    for (const member of members) {
      const renamed = (components: Readonly<Record<string, ComponentSource>>): Record<string, ComponentSource> =>
        Object.fromEntries(Object.entries(components).map(([key, source]) => [key === name ? to : key, renameComponentIn(source, name, to)]))
      const whole = member.layers.project
      const problems = validateProject({ ...whole, components: renamed(whole.components) }).diagnostics
      if (problems.length > validateProject(whole).diagnostics.length) return refuse('invalid', `The new name leaves errors${isIn(member)}: ${problems[0]!.message}`)
      for (const [key, source] of Object.entries(member.layers.own.components)) for (const [file] of partsOf(key, source)) if (key === name) after.set(join(member.directory, file), null)
      for (const [key, source] of Object.entries(renamed(member.layers.own.components))) for (const [file, text] of partsOf(key, source)) after.set(join(member.directory, file), text)
    }
    return save(to, name)
  }

  const known = members.map((member) => new Map(knownValues(member.layers, member.sources).map((value) => [value.name, value])))
  if (!known[0]!.has(name)) return refuse('missing', `There is no value "${name}".`)
  if (change.action === 'remove') {
    const uses = [...before.values()].reduce((sum, text) => sum + countUses(text, name), 0)
    if (uses > 0) return refuse('invalid', `"${name}" is used ${uses} ${uses === 1 ? 'time' : 'times'}. Choose which one goes in its place.`)
  } else {
    const { to } = change
    if (to === name) return refuse('invalid', 'It is the same name.')
    for (const [index, member] of members.entries()) {
      const values = known[index]!
      if (change.action === 'rename' && values.has(to)) return refuse('invalid', `There is already a "${to}"${isIn(member)}.`)
      if (change.action === 'replace') {
        if (!values.has(to)) return refuse('invalid', `There is no "${to}"${isIn(member)}, where "${name}" is too.`)
        if (needs(values, to, name)) return refuse('invalid', `"${to}" takes its value from "${name}"${isIn(member)}. Give it one of its own first.`)
      }
    }
  }
  try {
    // Only to know that it is a good name.
    if (change.action === 'rename') setDesignValue('', change.to, '0')
    for (const [file, text] of before) {
      if (!file.endsWith('.css')) continue
      const kept = change.action === 'rename' ? text : dropValue(text, name)
      after.set(file, change.action === 'remove' ? kept : renameValue(kept, name, change.to))
    }
  } catch (error) {
    if (error instanceof FormatError) return refuse('invalid', error.message)
    throw error
  }
  if (change.action !== 'remove') {
    for (const [file, text] of before) if (!file.endsWith('.css')) after.set(file, renameValueIn({ html: text, css: '', fixtures: '' }, name, change.to).html)
  }
  return save(VALUES)
}

/** Whether a value takes its own from another one, through any others. */
function needs(values: ReadonlyMap<string, KnownValue>, from: string, name: string): boolean {
  const seen = new Set([from])
  for (const current of seen) variablesIn(values.get(current)?.value ?? '').forEach((other) => seen.add(other))
  return seen.has(name)
}
