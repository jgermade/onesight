/* How the design goes to a site: what `onesight.json` exports, as the server says it. */

export const TARGETS = { vue: 'Vue', react: 'React', svelte: 'Svelte', astro: 'Astro', jq79: 'jq79' } as const
export type Target = keyof typeof TARGETS
/** When the pages of a web are made. */
export type Render = 'build' | 'server'
/** Who follows the addresses of an application. */
export type Router = 'history' | 'vue-router'
export type Shape = 'components' | 'web' | 'application'

export interface ExportSettings {
  readonly to: string
  readonly as: Shape
  readonly pages: string | null
  readonly prefixFirst: boolean
  readonly endSlash: boolean
  readonly router: Router | null
  readonly render: Render
}
export interface CodeFile {
  readonly file: string
  readonly exists: boolean
  readonly is_unfinished: boolean
}
export interface ViewCode extends CodeFile {
  readonly view: string
  readonly data: readonly string[]
  readonly events: readonly string[]
  readonly missing: readonly string[]
  readonly needs_pages: boolean
}
export interface Exporting {
  readonly target: Target
  readonly settings: ExportSettings
  readonly notes: readonly string[]
  readonly views: readonly ViewCode[]
  readonly shared: CodeFile | null
}
export interface Integration {
  readonly targets: readonly Exporting[]
  readonly offered: { readonly target: Target; readonly to: string } | null
}

/** What each framework can take, from less to more. */
export const SHAPES: readonly { shape: Shape; name: string; what: string; targets: readonly Target[] }[] = [
  { shape: 'components', name: 'Components', what: 'The pieces, and your code puts them together.', targets: ['vue', 'react', 'svelte', 'astro', 'jq79'] },
  { shape: 'web', name: 'Web', what: 'A page for each view, with its address in each language.', targets: ['astro'] },
  { shape: 'application', name: 'Application', what: 'It goes from one view to another, with their state and their data.', targets: ['vue', 'react', 'svelte'] },
]
export const shapesOf = (target: Target): typeof SHAPES => SHAPES.filter(({ targets }) => targets.includes(target))

/** Whether an application has addresses, and who follows them. */
export const ROUTERS: readonly { router: Router | null; name: string; what: string; targets: readonly Target[] }[] = [
  { router: null, name: 'Without addresses', what: 'As an application of a phone, or a part of a page.', targets: ['vue', 'react', 'svelte'] },
  { router: 'history', name: 'With addresses', what: 'Each view has its own, in each language. Nothing to install.', targets: ['vue', 'react', 'svelte'] },
  { router: 'vue-router', name: 'Vue Router', what: 'The same, next to your other routes.', targets: ['vue'] },
]
export const RENDERS: readonly { render: Render; name: string; what: string }[] = [
  { render: 'build', name: 'Made with the site', what: 'Only files. The data is the one of that moment.' },
  { render: 'server', name: 'Made on each visit', what: 'With the data of now and of who asks. The site needs an adapter of Astro.' },
]
export const routersOf = (target: Target): typeof ROUTERS => ROUTERS.filter(({ targets }) => targets.includes(target))
export const hasAddresses = ({ as, router }: ExportSettings): boolean => as === 'web' || (as === 'application' && router !== null)
const slashIn = (as: Shape): boolean => as === 'web'

/** With another shape, whose addresses end in another way. */
export const reshaped = (settings: ExportSettings, as: Shape): ExportSettings => ({ ...settings, as, endSlash: slashIn(as) })

/** As `onesight.json` has it: only what is not the usual. */
export function written(settings: ExportSettings): unknown {
  const { to, as, pages, prefixFirst, endSlash, router, render } = settings
  if (as === 'components') return to
  return {
    to, as, ...(as === 'web' && { ...(pages && { pages }), ...(render === 'server' && { render }) }), ...(as === 'application' && router && { router }),
    ...(hasAddresses(settings) && { ...(prefixFirst && { prefixFirst }), ...(endSlash !== slashIn(as) && { endSlash }) }),
  }
}

export type CodeState = 'none' | 'missing' | 'started' | 'ready'
/** How the code of a view is: whether it asks for something, and whether somebody wrote it. */
export function stateOf({ exists, is_unfinished, missing, needs_pages, data, events }: ViewCode): CodeState {
  if (exists) return is_unfinished ? 'started' : missing.length > 0 ? 'missing' : 'ready'
  return needs_pages || missing.length > 0 ? 'missing' : data.length + events.length > 0 ? 'ready' : 'none'
}
export const STATES: Readonly<Record<CodeState, string>> = { none: 'Needs no code', missing: 'Needs code', started: 'Started', ready: 'Ready' }

export async function readIntegration(): Promise<Integration | undefined> {
  const response = await fetch('api/exports').catch(() => undefined)
  return response?.ok ? await response.json() as Integration : undefined
}

/** Begins a file of code, and says what went wrong. */
export async function beginCode(target: Target, view: string | undefined): Promise<string | undefined> {
  const response = await fetch('api/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, ...(view !== undefined && { view }) }) }).catch(() => undefined)
  if (!response) return 'The file was not written: there is no connection.'
  const answer = await response.json() as { file: string } | { error: string }
  return 'error' in answer ? answer.error : undefined
}
