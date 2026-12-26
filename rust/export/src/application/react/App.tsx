// Generated from views.json. Do not edit.
import { useEffect, useLayoutEffect, type ComponentType } from 'react'
import './tokens.css'
import { useSnapshot } from './links'
import { arrive, begin, codeOf, contextOf, listenersOf, propsOf, type View, type Visit } from './navigation'
__PLACE_IMPORT____IMPORTS__
const views: Record<View, ComponentType<any>> = {
__VIEWS__}

/** A view with what it shows, and what its code uses of React. There is another one for each visit, so its hooks are always the same. */
function Page({ visit }: { visit: Visit }) {
  const used = codeOf(visit.view).use?.(contextOf(visit)) ?? {}
  const View = views[visit.view]
  return <View {...propsOf(visit)} {...used} {...listenersOf(visit)} />
}

export default function App() {
  const { now } = useSnapshot()
  useEffect(() => begin(__PLACE__), [])
  useLayoutEffect(arrive, [now?.id])
  return now ? <Page key={now.id} visit={now} /> : null
}
