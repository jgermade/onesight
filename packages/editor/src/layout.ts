import type { AppAct, CompiledProject, NodePath, Operation, ProjectSource } from '@onesight/core'
import { appOf, dataOf, isState, settingsOf, stateOf } from './apps'
import { layoutItems, type PaletteItem } from './palette'
import { countChildren } from './place'
import { nodeOf } from './tree'

const ROOT: NodePath = [0]

/** The component that the whole state is in, if it is one that others go inside. */
export function layoutOf(source: ProjectSource, project: CompiledProject, view: string): string | undefined {
  return layoutsOf(source, project, view)[0]?.name
}

/** `<app-layout …></app-layout>` with something else inside. */
export const around = ({ html, tag }: PaletteItem, content: string): string => html.replace(/>[^]*$/, `>${content}</${tag}>`)

/** The names that a state gives to the props and to the events of a component in it. */
function namesIn(html: string, component: string): { props: Map<string, string>; events: Map<string, string> } | undefined {
  const tag = new RegExp(`<${component}(\\s[^>]*)?>`).exec(html)
  if (!tag) return undefined
  const all = (pattern: RegExp): Map<string, string> => new Map([...(tag[1] ?? '').matchAll(pattern)].map(([, name, own]) => [name!, own!]))
  return { props: all(/\s([\w]+)="\{(\w+)\}"/g), events: all(/\son-(\w+)="(\w+)\(/g) }
}

/** What another state of the app in the same layout does with it, such as opening its menu, for a state that goes into it. */
function asOthers(source: ProjectSource, project: CompiledProject, view: string, { tag, html }: PaletteItem): Operation[] {
  const own = namesIn(html, tag)!
  const last = settingsOf(project, view)
  const data = dataOf(project, appOf(view)).map(({ name }) => name)
  /** Whether it only takes what this state has too. */
  const isPossible = (act: AppAct): boolean => [act.value, ...Object.values(act.with ?? {}), ...Object.values(act.keep ?? {})].every((value) => {
    const name = typeof value === 'string' ? /^\{(\w+)/.exec(value)?.[1] : undefined
    return name === undefined || data.includes(name)
  })
  for (const { name } of project.components.values()) {
    if (!isState(name) || appOf(name) !== appOf(view) || name === view) continue
    const names = namesIn(source.components[name]?.html ?? '', tag)
    const settings = settingsOf(project, name)
    if (!names || Object.keys(settings.on ?? {}).length === 0) continue
    /** The name in this state of a prop of the other one, if it is of the layout. */
    const here = (prop: string): string | undefined => {
      const found = [...names.props].find(([, given]) => given === prop)
      return found && own.props.get(found[0])
    }
    const state = Object.entries(settings.keeps ?? {}).flatMap(([prop, first]) => {
      const mine = here(prop)
      return mine === undefined ? [] : [[mine, first] as const]
    })
    const on = [...names.events].flatMap(([event, given]): [string, AppAct][] => {
      const [mine, action] = [own.events.get(event), settings.on?.[given]]
      if (mine === undefined || !action || !isPossible(action)) return []
      const there = (prop: string): string | undefined => here(prop) ?? (data.includes(prop) ? prop : undefined)
      const toggle = action.toggle === undefined ? undefined : there(action.toggle)
      const keep = Object.entries(action.keep ?? {}).map(([prop, value]) => [there(prop), value] as const)
      if ((action.toggle !== undefined && toggle === undefined) || keep.some(([prop]) => prop === undefined)) return []
      return [[mine, { ...action, ...(toggle !== undefined && { toggle }), ...(keep.length > 0 && { keep: Object.fromEntries(keep) }) }]]
    })
    if (on.length === 0) continue
    return [{ op: 'setState', settings: { keeps: { ...last.keeps, ...Object.fromEntries(state) }, on: { ...last.on, ...Object.fromEntries(on) } } }]
  }
  return []
}

/** What a new state begins with. */
export function newState(source: ProjectSource, project: CompiledProject, name: string, layout: string | undefined): Operation[] {
  const item = layoutItems(source, project).find(({ tag }) => tag === layout)
  const word = stateOf(name).split('-').at(-1)!
  if (!item) return [{ op: 'create', html: `<main class="${word}"></main>` }]
  return [{ op: 'create', html: around(item, `<div class="${word}"></div>`) }, ...item.before ?? [], ...asOthers(source, project, name, item)]
}

/** The ones that a state is in, from the outside: one can be inside another. */
export function layoutsOf(source: ProjectSource, project: CompiledProject, view: string): { name: string; canLeave: boolean }[] {
  const html = source.components[view]?.html ?? ''
  const found: { name: string; canLeave: boolean }[] = []
  for (let path = ROOT; ; path = [...path, 0]) {
    const node = nodeOf(html, path)
    if (node?.type !== 'element' || !project.components.get(node.name)?.slots.length) return found
    // What is inside takes its place, so it has to be one thing.
    const isAlone = countChildren(html, path) === 1
    found.push({ name: node.name, canLeave: isAlone && nodeOf(html, [...path, 0])?.type === 'element' })
    if (!isAlone) return found
  }
}

/** Puts all that a state has inside a layout. */
export function putInside(source: ProjectSource, project: CompiledProject, view: string, layout: string): Operation[] {
  const item = layoutItems(source, project, view).find(({ tag }) => tag === layout)
  return item ? [...item.before ?? [], { op: 'insert', parent: [], index: 0, html: around(item, '') }, { op: 'move', node: [1], parent: ROOT, index: 0 }, ...asOthers(source, project, view, item)] : []
}

/** Takes one of its layouts away, and leaves what is in it. */
export function takeOut(depth: number): Operation[] {
  const path = Array.from({ length: depth + 1 }, () => 0)
  const parent = path.slice(1)
  return [{ op: 'move', node: [...path, 0], parent, index: 1 }, { op: 'remove', node: path }]
}
