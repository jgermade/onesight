/* How the design goes to a site: what `onesight.json` exports, as the server says it. */

export const TARGETS = { vue: 'Vue', react: 'React', svelte: 'Svelte', astro: 'Astro', jq79: 'jq79' } as const
export type Target = keyof typeof TARGETS
export type Shape = 'components' | 'web' | 'application'

export interface ExportSettings {
  readonly to: string
  readonly as: Shape
  readonly pages: string | null
  readonly prefixFirst: boolean
  readonly endSlash: boolean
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
  { shape: 'application', name: 'Application', what: 'It goes from one view to another, without addresses.', targets: ['vue'] },
]
export const shapesOf = (target: Target): typeof SHAPES => SHAPES.filter(({ targets }) => targets.includes(target))

/** As `onesight.json` has it: only what is not the usual. */
export function written({ to, as, pages, prefixFirst, endSlash }: ExportSettings): unknown {
  if (as === 'components') return to
  return { to, as, ...(as === 'web' && { ...(pages && { pages }), ...(prefixFirst && { prefixFirst }), ...(!endSlash && { endSlash }) }) }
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
