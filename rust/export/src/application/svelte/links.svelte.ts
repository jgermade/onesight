// Generated from views.json. Do not edit.
// What Svelte draws from the navigation.
import { current, linkIn, subscribe, type ParamsOf, type Snapshot, type View } from './navigation'

let snapshot = $state.raw(current())
subscribe(() => { snapshot = current() })
export const snapshotNow = (): Snapshot => snapshot

export interface Link { href: string; 'aria-current': 'page' | undefined; onclick: (event: MouseEvent) => void }
/** The attributes of a link to a view. */
export function linkTo<V extends View>(view: V, ...[params]: ParamsOf<V>): Link {
  const { follow, ...others } = linkIn(snapshot, view, { ...params })
  return { ...others, onclick: follow }
}
/** A link that does something else too. */
export const also = (link: Link, heard: () => void): Link => ({ ...link, onclick: (event) => { heard(); link.onclick(event) } })
