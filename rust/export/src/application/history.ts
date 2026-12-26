// Generated from views.json. Do not edit.
// The addresses of the browser, without a router.
import { follow, markIn, type Place } from './navigation'

export const place: Place = {
  read: () => ({ address: location.pathname + location.search, mark: markIn(history.state) }),
  mark: (mark) => history.replaceState({ ...history.state, ...mark }, ''),
  write: (address, mark, isNew) => history[isNew ? 'pushState' : 'replaceState'](mark, '', address),
  back: () => history.back(),
}
history.scrollRestoration = 'manual'
window.addEventListener('popstate', () => follow())
