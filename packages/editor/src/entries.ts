import type { CompiledProject, ProjectSource } from '@onesight/core'
import { compileProject, designValues, readFixtures, resolveFixture, walkModel } from '@onesight/core'
import { renderStyles } from '@onesight/render'
import { BASE, cssAt } from './address'
import { kindOf, resolveValue } from './design'
import type { Thumbs } from './thumbs'

/** An editor changes what is in a project, and an owner also its people. */
export type Role = 'editor' | 'owner'

/** What has brands and apps. */
export interface Project {
  /** Empty for the directory of the screen. */
  readonly path: string
  readonly name: string
  /** What this person can do in it, in a server. */
  readonly role: Role | null
}

/** An app or a brand in the first screen. */
export interface Entry {
  readonly path: string
  readonly name: string
  readonly isBrand: boolean
  /** The path of its project. */
  readonly project: string
  /** The path of the brand that an app uses. */
  readonly brand: string | null
  readonly components: number
  readonly changed: number
  /** Where its editor is, from this screen. */
  readonly url: string
  /** Of a brand. */
  readonly images: readonly string[]
}

/** How an entry looks. */
export interface Look {
  readonly colors: readonly string[]
  readonly font: string | undefined
  /** The component that shows best what it is, with what draws it. */
  readonly main: { readonly name: string; readonly thumbs: Thumbs } | undefined
}

/** Where the screen has the files that an app serves from `/`. */
export const filesOf = (path: string): string => `${BASE}/@files/${encodeURIComponent(path)}`

export async function lookOf({ path }: Entry): Promise<Look | undefined> {
  const response = await fetch(`api/home/design?${new URLSearchParams({ path })}`).catch(() => undefined)
  if (!response?.ok) return undefined
  const { project: source, styles } = (await response.json()) as { project: ProjectSource; styles: string }
  const values = valuesIn(`${styles}\n${source.tokens}`)
  const resolved = [...values].map(([name, value]) => ({ name, value: resolveValue(value, values) }))
  const ofKind = (kind: string): string[] => [...new Set(resolved.filter(({ name, value }) => kindOf(name, value) === kind).map(({ value }) => value))]
  const result = compileProject(source)
  return { colors: ofKind('color'), font: ofKind('font')[0], main: result.ok ? mainOf(source, result.project, styles, filesOf(path)) : undefined }
}

function valuesIn(css: string): Map<string, string> {
  try {
    return new Map(designValues(css).map(({ name, value }) => [name, value]))
  } catch {
    return new Map()
  }
}

function mainOf(source: ProjectSource, project: CompiledProject, siteStyles: string, files: string): Look['main'] {
  const name = mainName(project)
  if (name === undefined) return undefined
  const language = source.content?.languages[0]
  return {
    name,
    thumbs: {
      project, files, styles: cssAt(renderStyles(project), files), siteStyles: cssAt(siteStyles, files),
      fixtureOf: (component) => {
        const fixture = readFixtures(source, component).default
        return fixture && resolveFixture(source, fixture, language)
      },
    },
  }
}

const TELLING = [/(?:^|-)(?:home|index|landing)(?:-|$)/, /(?:^|-)page(?:-|$)/, /(?:^|-)hero(?:-|$)/, /(?:^|-)card(?:-|$)/]

/** The home page if there is one; if not, a page, or something that is not a part of others. */
function mainName({ components }: CompiledProject): string | undefined {
  // An app only shows one of its states.
  const shown = [...components.values()].filter(({ isApp }) => !isApp)
  const used = new Set(shown.flatMap(({ root }) => [...walkModel([root])].flatMap((node) => (node.kind === 'instance' ? [node.component] : []))))
  const score = (name: string): number => {
    const at = TELLING.findIndex((pattern) => pattern.test(name.split('/').at(-1)!))
    return (used.has(name) ? 0 : 10) + (at < 0 ? 0 : TELLING.length - at)
  }
  return shown.map(({ name }) => name).sort((a, b) => score(b) - score(a))[0]
}
