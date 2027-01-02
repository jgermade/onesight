import type { NodePath, ProjectSource } from '@onesight/core'
import { compileProject } from '@onesight/core'
import { renderComponent, renderStyles } from './index.js'

/** A component with the data of one example. */
export interface Shot {
  readonly component: string
  readonly props: Readonly<Record<string, unknown>>
  readonly slots: Readonly<Record<string, string>>
  readonly remembers?: Readonly<Record<string, unknown>> | null
}

/** Puts a component in the page, and returns where each rendered node comes from. */
export function mount(source: ProjectSource, siteStyles: string, { component, props, slots, remembers }: Shot): Map<Node, NodePath> {
  const result = compileProject(source)
  if (!result.ok) throw new Error('The project has errors.')
  const origins = new Map<Node, NodePath>()
  const styles = [siteStyles, renderStyles(result.project)].map((css) => {
    const style = document.createElement('style')
    style.textContent = css
    return style
  })
  document.head.querySelectorAll('style').forEach((style) => style.remove())
  document.head.append(...styles)
  document.body.replaceChildren(renderComponent(result.project, component, {
    props, slots, remembers: remembers ?? undefined, onNode: (node, at) => origins.set(node, at),
  }, document))
  return origins
}

/** Shows a component and returns the size it needs, overlays included. */
export async function show(source: ProjectSource, siteStyles: string, shot: Shot): Promise<{ width: number; height: number }> {
  mount(source, siteStyles, shot)
  await Promise.all([...document.images].map((image) => {
    image.loading = 'eager'
    return image.decode().catch(() => {})
  }))
  await document.fonts.ready
  const boxes = [...document.body.querySelectorAll('*')].map((element) => element.getBoundingClientRect())
  return {
    width: Math.max(...boxes.map(({ right }) => right)),
    height: Math.max(...boxes.map(({ bottom }) => bottom)),
  }
}
