import type { CompiledProject, NodePath, Operation, ProjectSource, ViewAction } from '@onesight/core'
import { settingsOf } from './flow'
import { layoutItems, type PaletteItem } from './palette'
import { countChildren } from './place'
import { nodeOf } from './tree'

const ROOT: NodePath = [0]

/** The component that the whole view is in, if it is one that others go inside. */
export function layoutOf(source: ProjectSource, project: CompiledProject, view: string): string | undefined {
  return layoutsOf(source, project, view)[0]?.name
}

/** `<app-layout …></app-layout>` with something else inside. */
export const around = ({ html, tag }: PaletteItem, content: string): string => html.replace(/>[^]*$/, `>${content}</${tag}>`)

/** The names that a view gives to the props and to the events of a component in it. */
function namesIn(html: string, component: string): { props: Map<string, string>; events: Map<string, string> } | undefined {
  const tag = new RegExp(`<${component}(\\s[^>]*)?>`).exec(html)
  if (!tag) return undefined
  const all = (pattern: RegExp): Map<string, string> => new Map([...(tag[1] ?? '').matchAll(pattern)].map(([, name, own]) => [name!, own!]))
  return { props: all(/\s([\w]+)="\{(\w+)\}"/g), events: all(/\son-(\w+)="(\w+)\(/g) }
}

/** What another view in the same layout does with it, such as opening its menu, for a view that goes into it. */
function asOthers(source: ProjectSource, project: CompiledProject, view: string, { tag, html }: PaletteItem): Operation[] {
  const own = namesIn(html, tag)!
  const last = settingsOf(project, view)
  for (const { name, isView } of project.components.values()) {
    if (!isView || name === view) continue
    const names = namesIn(source.components[name]?.html ?? '', tag)
    const settings = settingsOf(project, name)
    if (!names || Object.keys(settings.on ?? {}).length === 0) continue
    /** The name in this view of a prop of the other one, if it is of the layout. */
    const here = (prop: string): string | undefined => {
      const found = [...names.props].find(([, given]) => given === prop)
      return found && own.props.get(found[0])
    }
    const state = Object.entries(settings.state ?? {}).flatMap(([prop, first]) => {
      const mine = here(prop)
      return mine === undefined ? [] : [[mine, first] as const]
    })
    const on = [...names.events].flatMap(([event, given]): [string, ViewAction][] => {
      const [mine, action] = [own.events.get(event), settings.on?.[given]]
      if (mine === undefined || !action) return []
      if ('go' in action) return [[mine, action]]
      const changed = here('toggle' in action ? action.toggle : action.set)
      return changed === undefined ? [] : [[mine, 'toggle' in action ? { toggle: changed } : { ...action, set: changed }]]
    })
    if (on.length === 0) continue
    return [{ op: 'setView', settings: { state: { ...last.state, ...Object.fromEntries(state) }, on: { ...last.on, ...Object.fromEntries(on) } } }]
  }
  return []
}

/** What a new view begins with. */
export function newView(source: ProjectSource, project: CompiledProject, name: string, layout: string | undefined): Operation[] {
  const item = layoutItems(source, project).find(({ tag }) => tag === layout)
  const word = name.split('-').at(-1)!
  if (!item) return [{ op: 'create', view: true, html: `<main class="${word}"></main>` }]
  return [{ op: 'create', view: true, html: around(item, `<div class="${word}"></div>`) }, ...item.before ?? [], ...asOthers(source, project, name, item)]
}

/** The ones that a view is in, from the outside: one can be inside another. */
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

/** Puts all that a view has inside a layout. */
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
