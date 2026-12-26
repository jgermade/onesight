import type { CompiledProject, NodePath, Operation, ProjectSource } from '@onesight/core'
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

/** What a new view begins with. */
export function newView(source: ProjectSource, project: CompiledProject, name: string, layout: string | undefined): Operation[] {
  const item = layoutItems(source, project).find(({ tag }) => tag === layout)
  const word = name.split('-').at(-1)!
  if (!item) return [{ op: 'create', view: true, html: `<main class="${word}"></main>` }]
  return [{ op: 'create', view: true, html: around(item, `<div class="${word}"></div>`) }, ...item.before ?? []]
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
  return item ? [...item.before ?? [], { op: 'insert', parent: [], index: 0, html: around(item, '') }, { op: 'move', node: [1], parent: ROOT, index: 0 }] : []
}

/** Takes one of its layouts away, and leaves what is in it. */
export function takeOut(depth: number): Operation[] {
  const path = Array.from({ length: depth + 1 }, () => 0)
  const parent = path.slice(1)
  return [{ op: 'move', node: [...path, 0], parent, index: 1 }, { op: 'remove', node: path }]
}
