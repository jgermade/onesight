// Generated from views.json. Do not edit.
// What React draws from the navigation.
import { useSyncExternalStore, type MouseEvent as ReactMouseEvent } from 'react'
import { current, linkIn, subscribe, type ParamsOf, type Snapshot, type View } from './navigation'

export const useSnapshot = (): Snapshot => useSyncExternalStore(subscribe, current, current)

type Click = (event: ReactMouseEvent<Element>) => void
export interface Link { href: string; 'aria-current': 'page' | undefined; onClick: Click }
/** The attributes of the links to the views. */
export function useLinks(): <V extends View>(view: V, ...given: ParamsOf<V>) => Link {
  const snapshot = useSnapshot()
  return (view, ...[params]) => {
    const { follow, ...others } = linkIn(snapshot, view, { ...params })
    return { ...others, onClick: (event) => follow(event.nativeEvent) }
  }
}
/** A link that does something else too. */
export const also = (link: Link, heard: () => void): Link => ({ ...link, onClick: (event) => { heard(); link.onClick(event) } })
