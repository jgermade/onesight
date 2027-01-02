import type { CompiledProject, Node as TemplateNode, Operation, ProjectSource } from '@onesight/core'
import { DEFAULT_SLOT, VOID_ELEMENTS, isAssignable } from '@onesight/core'
import { above, appNames, appOf, fixturesOf, isState, statesOf } from './apps.js'
import { EVENT_VALUE, freeName, printType } from './flow.js'
import type { Dragged } from './place.js'
import { type Holder, type Taken, takeNew } from './sections.js'
import { rootOf } from './tree.js'

export interface PaletteItem extends Dragged {
  readonly html: string
  /** One of the project: `componentItem` says what goes in, with its texts. */
  readonly isComponent?: boolean
  /** Whether others go inside it. */
  readonly isNestable?: boolean
  /** What has to change before in the component that it goes in: the data that it brings. */
  readonly before?: readonly Operation[]
  /** Why it cannot be inserted. */
  readonly problem?: string
}

export const IMAGE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='90'%3E%3Crect width='160' height='90' fill='%23d5d9de'/%3E%3C/svg%3E"

export const ELEMENTS: readonly PaletteItem[] = [
  { label: 'Box', tag: 'div', html: '<div></div>' },
  { label: 'Heading', tag: 'h2', html: '<h2>Heading</h2>' },
  { label: 'Text', tag: 'p', html: '<p>Text</p>' },
  { label: 'Button', tag: 'button', html: '<button type="button">Button</button>' },
  { label: 'Link', tag: 'a', html: '<a href="#">Link</a>' },
  { label: 'List', tag: 'ul', html: '<ul>\n  <li>Item</li>\n</ul>' },
  { label: 'Field', tag: 'label', html: '<label>Label <input type="text"></label>' },
  { label: 'Input', tag: 'input', html: '<input type="text">' },
  { label: 'Area', tag: 'textarea', html: '<textarea rows="4"></textarea>' },
  { label: 'Choices', tag: 'select', html: '<select>\n  <option>One</option>\n  <option>Two</option>\n</select>' },
  { label: 'Break', tag: 'br', html: '<br>' },
  { label: 'Image', tag: 'img', html: `<img src="${IMAGE}" alt="">` },
  // `chartItem` says what it shows.
  { label: 'Chart', tag: 'chart', html: '<chart kind="area"></chart>' },
  { label: 'Slot', tag: 'slot', html: '<slot></slot>' },
]

export const sentence = (name: string): string => {
  const words = name.replace(/([A-Z])/g, ' $1').replaceAll('-', ' ').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** `texts` of `solution-cards` → `solutionCardsTexts`, where there is another `texts`. */
const nameIn = (component: string, prop: string): string =>
  `${component}-${prop.charAt(0).toUpperCase()}${prop.slice(1)}`.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())

/** What an example has, as an attribute. */
const written = (value: unknown): string | undefined =>
  (typeof value === 'number' || typeof value === 'boolean' ? String(value) : typeof value === 'string' ? value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('{', '&#123;').replaceAll('}', '&#125;') : undefined)

/**
 * The other components, with a value for each prop that they require. What contains one takes the data that it
 * lacks, with its example, and a state also hears its events.
 */
export function componentItem(source: ProjectSource, project: CompiledProject, current: string, name: string): PaletteItem {
  const holder: Holder = { source, project, component: current }
  // The texts that it shows are of the site: here too, or the ones of this page.
  return itemFor(holder, name, false, project.components.has(current) ? takeNew(holder, name) : undefined)
}

/** The components that can be inserted, and in a state the other apps too. The texts of each one take a while to find, and only the one that goes in needs them. */
export function componentItems(source: ProjectSource, project: CompiledProject, current: string): PaletteItem[] {
  return itemsFor({ source, project, component: current }, false).map((item) => (item.problem === undefined ? { ...item, isComponent: true } : item))
}

/** The components that a state can be in, or a new one. All that they show is data of the state: it is not of the layout. */
export function layoutItems(source: ProjectSource, project: CompiledProject, view = ''): PaletteItem[] {
  return itemsFor({ source, project, component: view }, true).filter((item) => item.isNestable && !item.problem)
}

function itemsFor(holder: Holder, isLayout: boolean): PaletteItem[] {
  const { source, project, component } = holder
  const apps = isLayout || !isState(component) ? [] : appNames(source).filter((name) => !above(project, appOf(component)).has(name) && statesOf(project, name).length > 0)
  const components = Object.keys(source.components).filter((name) => name !== component && !isState(name))
  return [...components, ...apps].sort().map((name) => (name.includes('-') ? itemFor(holder, name, isLayout)
    : { label: name, tag: name, html: '', problem: 'To go inside of another app, its name needs a hyphen.' }))
}

/** An empty box, or one with only a `<slot>`, is not. */
const isSeen = (node: TemplateNode): boolean => {
  if (node.type === 'text') return node.value.trim() !== ''
  if (node.type !== 'element') return node.type === 'expression'
  return SEEN.has(node.name) || node.name.includes('-') || (node.name !== 'slot' && node.children.some(isSeen))
}
const SEEN = new Set(['img', 'svg', 'chart', 'input', 'select', 'textarea', 'video', 'iframe'])

/** A state hears the events of a component. The names go to `heard`, for the next one. */
export function eventsOf(project: CompiledProject, view: string, name: string, heard = [...project.components.get(view)?.events.keys() ?? []]): string {
  return [...project.components.get(name)?.events ?? []].map(([event, argument]) => {
    const own = freeName(event, heard)
    heard.push(own)
    return ` on-${event}="${own}(${argument ? EVENT_VALUE : ''})"`
  }).join('')
}

function itemFor({ source, project, component: current }: Holder, name: string, isLayout: boolean, texts?: Taken): PaletteItem {
  const holder = project.components.get(current)
  const isView = holder?.isView === true || isLayout
  const scope = holder?.props ?? []
  const model = project.components.get(name)
  if (!model) return { label: name, tag: name, html: '', problem: 'It has errors.' }
  const attributes: string[] = []
  const before: Operation[] = [...texts?.before ?? []]
  const taken = [...scope.map((prop) => prop.name), ...before.flatMap((operation) => (operation.op === 'addProp' ? [operation.name] : []))]
  const example = holder || isLayout ? fixturesOf(source, project, name).default : undefined
  for (const prop of model.props) {
    const text = texts?.attributes.get(prop.name)
    if (typeof text === 'string') {
      attributes.push(` ${prop.name}="${text}"`)
      continue
    }
    if (prop.optional || prop.default !== undefined) continue
    const bound = scope.find((own) => !own.optional && (!isLayout || own.name === prop.name) && own.type.kind !== 'union' && isAssignable(own.type, prop.type))
    const { type } = prop
    const shown = example && !isLayout ? written(example.props[prop.name]) : undefined
    const value = isLayout ? bound && `{${bound.name}}` : ['string', 'number', 'boolean', 'union'].includes(type.kind) && shown !== undefined ? shown
      : type.kind === 'string' ? sentence(prop.name)
      : type.kind === 'number' ? '0'
        : type.kind === 'boolean' ? 'false'
          : type.kind === 'union' ? type.values[0]
            : bound && `{${bound.name}}`
    if (value === undefined && example && Object.hasOwn(example.props, prop.name)) {
      const own = freeName(taken.includes(prop.name) ? nameIn(name, prop.name) : prop.name, taken)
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
  if (isView) attributes.push(eventsOf(project, current, name))
  // With something of its own to see, as a header or a layout, a text would only be in the way.
  const root = model.slots.includes(DEFAULT_SLOT) ? rootOf(source.components[name]!.html) : undefined
  const content = root && !root.children.some(isSeen) ? sentence(name) : ''
  return { label: name, tag: name, html: `<${name}${attributes.join('')}>${content}</${name}>`, isNestable: model.slots.length > 0, ...(before.length > 0 && { before }) }
}

/** HTML that was copied somewhere else, such as an icon, as the format writes it. */
export function pastedItem(text: string): PaletteItem | undefined {
  const html = text.replace(/<!--[^]*?-->|<\?xml[^>]*>|<!doctype[^>]*>/gi, '').replace(/\sxmlns(?::\w+)?="[^"]*"/g, '')
    // Drawings come with `<path />`.
    .replace(/<([\w-]+)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*\/>/g, (_, name: string, attributes: string) => `<${name}${attributes}>${VOID_ELEMENTS.has(name) ? '' : `</${name}>`}`).trim()
  const tag = /^<([a-z][\w-]*)[^]*>$/i.exec(html)?.[1]
  return tag === undefined ? undefined : { label: `<${tag}>`, tag, html }
}
