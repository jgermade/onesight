import type { NodePath, ProjectSource } from '@onesight/core'
import { compileProject } from '@onesight/core'
import { renderComponent, renderStyles } from '@onesight/render'

/** A component with the data of one example. */
export interface Shot {
  readonly component: string
  readonly props: Readonly<Record<string, unknown>>
  readonly slots: Readonly<Record<string, string>>
}

/** Puts a component in the page, and returns where each rendered node comes from. */
export function mount(source: ProjectSource, { component, props, slots }: Shot): Map<Node, NodePath> {
  const result = compileProject(source)
  if (!result.ok) throw new Error('The project has errors.')
  const origins = new Map<Node, NodePath>()
  const style = document.createElement('style')
  style.textContent = renderStyles(result.project)
  document.head.querySelector('style')?.remove()
  document.head.append(style)
  document.body.replaceChildren(renderComponent(result.project, component, {
    props, slots, onNode: (node, at) => origins.set(node, at),
  }, document))
  return origins
}

/** Shows a component and returns the size it needs, overlays included. */
export function show(source: ProjectSource, shot: Shot): { width: number; height: number } {
  mount(source, shot)
  const boxes = [...document.body.querySelectorAll('*')].map((element) => element.getBoundingClientRect())
  return {
    width: Math.max(...boxes.map(({ right }) => right)),
    height: Math.max(...boxes.map(({ bottom }) => bottom)),
  }
}
