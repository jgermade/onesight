// Generated from views.json. Do not edit.
// What Vue draws from the navigation.
import { shallowRef } from 'vue'
import { current, linkIn, subscribe, type ParamsOf, type View } from './navigation'

export const snapshot = shallowRef(current())
subscribe(() => { snapshot.value = current() })

/** The attributes of a link to a view. */
export function linkTo<V extends View>(view: V, ...[params]: ParamsOf<V>): { href: string; 'aria-current': 'page' | undefined; onClick: (event: MouseEvent) => void } {
  const { follow, ...others } = linkIn(snapshot.value, view, { ...params })
  return { ...others, onClick: follow }
}
