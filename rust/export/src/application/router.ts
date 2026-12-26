// Generated from views.json. Do not edit.
// The views in Vue Router, next to the other routes of the application:
// createRouter({ history: createWebHistory(import.meta.env.BASE_URL), routes: [...routes, ...yours] })
import type { RouteLocationPathRaw, Router, RouteRecordRaw } from 'vue-router'
import App from './App.vue'
import { routePaths } from './addresses'
import { follow, markIn, type Mark, type Place } from './navigation'

/** All of them show the application, which stays from one to another. */
export const routes: RouteRecordRaw[] = routePaths.map(({ name, path, view, language }) => ({ name, path, component: App, meta: { view, language } }))

let connected: Router | undefined
/** What the application does with the router that it is in. */
export function placeOf(router: Router): Place {
  if (connected !== router) {
    connected = router
    history.scrollRestoration = 'manual'
    // Someone else can also go to a view, with a <RouterLink> or `router.push`.
    router.afterEach((to, _, failure) => {
      if (!failure && to.meta.view) follow()
    })
  }
  /** An object with a path does not read what goes after it. */
  const to = (address: string, mark: Mark): RouteLocationPathRaw => {
    const { path, query } = router.resolve(address)
    return { path, query, state: { ...mark }, force: true }
  }
  return {
    read: () => ({ address: router.currentRoute.value.fullPath.replace(/#.*/, ''), mark: markIn(history.state) }),
    mark: (mark) => history.replaceState({ ...history.state, ...mark }, ''),
    write: (address, mark) => void router.replace(to(address, mark)),
    travel: (address, mark, isNew) => router.push({ ...to(address, mark), replace: !isNew }),
    href: (address) => router.resolve(address).href,
    back: () => router.back(),
  }
}
