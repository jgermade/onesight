import type { ProjectSource } from '@onesight/core'
import { compileProject } from '@onesight/core'
import { renderComponent, renderStyles } from '@onesight/render'

export interface Shot {
  readonly component: string
  readonly props: Readonly<Record<string, unknown>>
  readonly slots: Readonly<Record<string, string>>
}

/** Shows a component in the page and returns the size it needs, overlays included. */
export function show(source: ProjectSource, { component, props, slots }: Shot): { width: number; height: number } {
  const result = compileProject(source)
  if (!result.ok) throw new Error('The project has errors.')
  const style = document.createElement('style')
  style.textContent = renderStyles(result.project)
  document.head.replaceChildren(style)
  document.body.replaceChildren(renderComponent(result.project, component, { props, slots }, document))
  const boxes = [...document.body.querySelectorAll('*')].map((element) => element.getBoundingClientRect())
  return {
    width: Math.max(...boxes.map(({ right }) => right)),
    height: Math.max(...boxes.map(({ bottom }) => bottom)),
  }
}
