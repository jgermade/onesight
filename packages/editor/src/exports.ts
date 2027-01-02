/* How the design goes to a site: what `onesight.json` exports, as the server says it. */

export const TARGETS = { vue: 'Vue', react: 'React', svelte: 'Svelte', astro: 'Astro', jq79: 'jq79' } as const
export type Target = keyof typeof TARGETS
/** When the pages of a web are made. */
export type Render = 'build' | 'server'
/** Who follows the addresses of an application. */
export type Router = 'history' | 'vue-router'
export type Shape = 'components' | 'web' | 'application'

export interface ExportSettings {
  /** Without it, the code is only downloaded or published. */
  readonly to: string | null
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
  /** It goes with the next pull request. */
  readonly is_waiting: boolean
}
export interface ViewCode extends CodeFile {
  readonly view: string
  readonly data: readonly string[]
  readonly events: readonly string[]
  readonly missing: readonly string[]
  readonly needs_pages: boolean
  /** Events that nothing in the design hears, nor its code. */
  readonly outside: readonly string[]
}
export interface Exporting {
  readonly target: Target
  readonly settings: ExportSettings
  /** Whether there is a place for the code of the views. */
  readonly has_place: boolean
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
  { shape: 'web', name: 'Web', what: 'A page for each state, with its address in each language.', targets: ['astro'] },
  { shape: 'application', name: 'Application', what: 'It goes from one state to another, with what each one keeps and its data.', targets: ['vue', 'react', 'svelte'] },
]
export const shapesOf = (target: Target): typeof SHAPES => SHAPES.filter(({ targets }) => targets.includes(target))

/** Whether an application has addresses, and who follows them. */
export const ROUTERS: readonly { router: Router | null; name: string; what: string; targets: readonly Target[] }[] = [
  { router: null, name: 'Without addresses', what: 'As an application of a phone, or a part of a page.', targets: ['vue', 'react', 'svelte'] },
  { router: 'history', name: 'With addresses', what: 'Each state has its own, in each language. Nothing to install.', targets: ['vue', 'react', 'svelte'] },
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
  if (as === 'components') return to ?? {}
  return {
    ...(to && { to }), as, ...(as === 'web' && { ...(to && pages && { pages }), ...(render === 'server' && { render }) }), ...(as === 'application' && router && { router }),
    ...(hasAddresses(settings) && { ...(prefixFirst && { prefixFirst }), ...(endSlash !== slashIn(as) && { endSlash }) }),
  }
}

export type CodeState = 'none' | 'waiting' | 'missing' | 'started' | 'ready'
/** How the code of a state is: whether it asks for something, and whether somebody wrote it. */
export function stateOf({ exists, is_unfinished, is_waiting, missing, needs_pages, data, events }: ViewCode): CodeState {
  if (exists) return is_unfinished ? 'started' : missing.length > 0 ? 'missing' : 'ready'
  if (is_waiting) return 'waiting'
  return needs_pages || missing.length > 0 ? 'missing' : data.length + events.length > 0 ? 'ready' : 'none'
}
export const STATES: Readonly<Record<CodeState, string>> = { none: 'Needs no code', waiting: 'In the next Publish', missing: 'Needs code', started: 'Started', ready: 'Ready' }

/** Whether somebody still has to do something for it. */
export const isLeft = (view: ViewCode): boolean => ['missing', 'started', 'waiting'].includes(stateOf(view)) || view.outside.length > 0
const listOf = (names: readonly string[]): string => new Intl.ListFormat('en').format(names.map((name) => `"${name}"`))
/** What that is, in words. */
export function tasksOf(view: ViewCode): string[] {
  const { missing, data, events, needs_pages, outside, exists, is_waiting } = view
  const [facts, acts] = [missing.filter((name) => data.includes(name)), missing.filter((name) => events.includes(name))]
  const isBegun = is_waiting || (exists && view.is_unfinished)
  return [
    ...(needs_pages && !exists && !is_waiting ? ['Say which pages there are: its address changes.'] : []),
    ...(facts.length > 0 ? [`Bring ${listOf(facts)}: now it shows the example.`] : []),
    ...(acts.length > 0 ? [`Say what ${listOf(acts)} ${acts.length === 1 ? 'does' : 'do'}.`] : []),
    ...(isBegun ? ['Its code is started. Finish it, and delete its first line.'] : []),
    ...outside.map((event) => `Say what "${event}" does. A script of your site can also hear it, as "onesight:${event}", but 1sight cannot see whether it is there.`),
  ]
}

/** With the code that is in GitHub, if the design is published there: it takes longer, and it can fail. */
export async function readIntegration(withCode = false): Promise<{ found?: Integration; problem?: string }> {
  const response = await fetch(withCode ? 'api/exports?code' : 'api/exports').catch(() => undefined)
  if (response?.ok) return { found: await response.json() as Integration }
  if (!withCode || !response) return {}
  const { error } = await response.json().catch(() => ({})) as { error?: string }
  return { ...await readIntegration(), ...(error && { problem: error }) }
}

/** The code of an export and its images, in one file that the browser saves. Gives what went wrong. */
export async function download(target: Target, name: string): Promise<string | undefined> {
  const response = await fetch(`api/download?target=${target}`).catch(() => undefined)
  if (!response) return 'It was not downloaded: there is no connection.'
  if (!response.ok) return (await response.json().catch(() => undefined) as { error: string } | undefined)?.error ?? 'It could not be downloaded.'
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await response.blob()), download: `${name}-${target}.zip` })
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  return undefined
}

/** Begins a file of code, and says what went wrong. */
export async function beginCode(target: Target, view: string | undefined): Promise<string | undefined> {
  const response = await fetch('api/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, ...(view !== undefined && { view }) }) }).catch(() => undefined)
  if (!response) return 'The file was not written: there is no connection.'
  const answer = await response.json() as { file: string } | { error: string }
  return 'error' in answer ? answer.error : undefined
}
