// Generated from views.json. Do not edit.
import { address, type Language, type View } from './addresses'

/** What something in the page shows: a part of the state, what the user has just written, or a value that is known. */
export type Read = { state: string; steps?: readonly string[]; not?: true } | { event: 'value' | 'checked' } | { value: unknown }
/** The props of a component that change in the page. */
export type Live = Readonly<Record<string, Read | undefined>>
export type Action = { toggle: string } | { set: string; to: Read } | { go: string; with: readonly Read[] } | { send: string; value?: Read | undefined }
/** What each event of a component does. */
export type On = Readonly<Record<string, ((value?: Read) => Action | undefined) | undefined>>

/** A prop of a component, or its opposite, if it changes in the page. */
export function read(live: Live | undefined, prop: string, steps: readonly string[], isNegated: boolean): Read | undefined {
  const found = live?.[prop]
  if (!found || !('state' in found)) return undefined
  const isNot = isNegated !== (found.not === true)
  return { state: found.state, ...(found.steps || steps.length > 0 ? { steps: [...found.steps ?? [], ...steps] } : {}), ...(isNot && { not: true as const }) }
}

/** For an attribute, without what does not change. */
export function data(all: Readonly<Record<string, unknown>>): string | undefined {
  const known = Object.entries(all).filter(([, value]) => value !== undefined)
  return known.length > 0 ? JSON.stringify(Object.fromEntries(known)) : undefined
}
/** For a comment, where some characters would end it. */
export const inComment = (value: unknown): string => JSON.stringify(value).replace(/[<>-]/g, (one) => `\\u00${one.charCodeAt(0).toString(16)}`)
/** For a script. */
export const inScript = (value: unknown): string => JSON.stringify(value).replaceAll('<', '\\u003c')

const PLACE = 'onesight-value-'
/** Goes to a page. What is not known yet has a place in the address. */
export function go(view: View, language: Language, params: Readonly<Record<string, Read>>): Action {
  const later: Read[] = []
  const values = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, 'value' in value ? value.value : `${PLACE}${later.push(value) - 1}`]))
  return { go: address(view, language, values as never), with: later }
}
