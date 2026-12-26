import type { CompiledProject, Operation, ProjectSource } from '@onesight/core'
import { DEFAULT_SLOT, isAssignable, readFixtures } from '@onesight/core'
import { EVENT_VALUE, freeName, printType } from './flow.js'
import type { Dragged } from './place.js'

export interface PaletteItem extends Dragged {
  readonly html: string
  /** Whether others go inside it. */
  readonly isNestable?: boolean
  /** What has to change before in the view that it goes in: the data that it brings. */
  readonly before?: readonly Operation[]
  /** Why it cannot be inserted. */
  readonly problem?: string
}

const IMAGE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='90'%3E%3Crect width='160' height='90' fill='%23d5d9de'/%3E%3C/svg%3E"

export const ELEMENTS: readonly PaletteItem[] = [
  { label: 'Box', tag: 'div', html: '<div></div>' },
  { label: 'Heading', tag: 'h2', html: '<h2>Heading</h2>' },
  { label: 'Text', tag: 'p', html: '<p>Text</p>' },
  { label: 'Button', tag: 'button', html: '<button type="button">Button</button>' },
  { label: 'Link', tag: 'a', html: '<a href="#">Link</a>' },
  { label: 'List', tag: 'ul', html: '<ul>\n  <li>Item</li>\n</ul>' },
  { label: 'Field', tag: 'label', html: '<label>Label <input type="text"></label>' },
  { label: 'Image', tag: 'img', html: `<img src="${IMAGE}" alt="">` },
]

const sentence = (name: string): string => {
  const words = name.replace(/([A-Z])/g, ' $1').replaceAll('-', ' ').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * The other components, with a value for each prop that they require. A view takes their data, with their
 * example, and hears their events.
 */
export function componentItems(source: ProjectSource, project: CompiledProject, current: string): PaletteItem[] {
  const holder = project.components.get(current)
  const isView = holder?.isView === true
  const scope = holder?.props ?? []
  return Object.keys(source.components).sort().filter((name) => name !== current && !project.components.get(name)?.isView).map((name) => {
    const model = project.components.get(name)
    if (!model) return { label: name, tag: name, html: '', problem: 'It has errors.' }
    const attributes: string[] = []
    const before: Operation[] = []
    const taken = scope.map((prop) => prop.name)
    const example = isView ? readFixtures(source, name).default : undefined
    for (const prop of model.props) {
      if (prop.optional || prop.default !== undefined) continue
      const bound = scope.find((own) => !own.optional && own.type.kind !== 'union' && isAssignable(own.type, prop.type))
      const { type } = prop
      const value = type.kind === 'string' ? sentence(prop.name)
        : type.kind === 'number' ? '0'
          : type.kind === 'boolean' ? 'false'
            : type.kind === 'union' ? type.values[0]
              : bound && `{${bound.name}}`
      if (value === undefined && example && Object.hasOwn(example.props, prop.name)) {
        const own = freeName(prop.name, taken)
        taken.push(own)
        before.push({ op: 'addProp', name: own, type: printType(type), fixture: example.props[prop.name] })
        attributes.push(` ${prop.name}="{${own}}"`)
        continue
      }
      if (value === undefined) {
        return { label: name, tag: name, html: '', problem: `It needs data for "${prop.name}", and this component has none of that type.` }
      }
      attributes.push(` ${prop.name}="${value}"`)
    }
    if (isView) {
      const heard = [...holder.events.keys()]
      for (const [event, argument] of model.events) {
        const own = freeName(event, heard)
        heard.push(own)
        attributes.push(` on-${event}="${own}(${argument ? EVENT_VALUE : ''})"`)
      }
    }
    const content = model.slots.includes(DEFAULT_SLOT) ? sentence(name) : ''
    return { label: name, tag: name, html: `<${name}${attributes.join('')}>${content}</${name}>`, isNestable: model.slots.length > 0, ...(before.length > 0 && { before }) }
  })
}
