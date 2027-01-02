import type { ElementNode, Operation } from '@onesight/core'
import { type Members, type Place, type Source, broughtTo, everyKnown, keyOf, kindOfType, membersOf, newSource, scopeAt, singular, sourcesFor } from './data.js'
import { countUses, freeName } from './flow.js'
import { type Fitting, type Fittings, drawFit, fittingsAt } from './fitting.js'
import { eventsOf, type PaletteItem } from './palette.js'

/* Data that goes in already drawn: a title is a heading, a list is repeated, and a part of the texts has all that it says. */

const IMAGE = /^(?:src|image|img|photo|picture|logo|avatar|cover|thumbnail)(?:Url|Src)?$/i
const ADDRESS = /^(?:href|url|link|to)$|(?:Url|Href)$/
const FOR_IMAGE = ['alt', 'width', 'height', 'srcset'] as const
/** `alt`, and also `photoAlt` or `image_alt` of a `photo` or an `image`. */
const isOfImage = (name: string, image: string, wanted: string): boolean => [wanted, `${image}${wanted}`, `${image}_${wanted}`].some((one) => one.toLowerCase() === name.toLowerCase())
const TITLE = /(?:title|heading|headline)$/i
/** A thing of a list is called by its name. */
const NAME = /^(?:name|label|question|term)$/i
/** What tells things apart, and is not to be read. */
const HIDDEN = /^(?:id|slug|key|code|anchor|icon)$/i

interface Drawing {
  readonly types: Map<string, Members>
  /** The names that are taken, for the ones of the lists. */
  readonly names: string[]
  /** How many lists it is in. */
  readonly depth: number
  readonly place: Place
  /** The events that a state already hears. */
  readonly heard: string[]
  /** The component for something that is inside, and what was drawn with one. */
  readonly partFor?: ((type: string, isRepeated: boolean) => Fitting | undefined) | undefined
  readonly parts: Part[]
}
export interface Part {
  readonly name: string
  readonly component: string
  readonly isEach: boolean
  readonly isUsed: boolean
}
class CannotDraw extends Error {}

const around = (tag: string, attributes: string, parts: readonly string[]): string =>
  `<${tag}${attributes}>\n${parts.map((part) => part.replace(/^/gm, '  ')).join('\n')}\n</${tag}>`
const only = (path: string, isOptional: boolean, html: string): string => (isOptional ? around('template', ` if="${path}"`, [html]) : html)

function drawText(path: string, name: string, type: string, value: unknown, depth: number): string {
  if (IMAGE.test(name) || (typeof value === 'string' && /^\S+\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(value))) return `<img src="{${path}}" alt="">`
  if (type === 'string' && ADDRESS.test(name)) return `<a href="{${path}}">{${path}}</a>`
  if (type === 'RichBlocks') return `<div>{${path}}</div>`
  const tag = TITLE.test(name) || (depth > 0 && NAME.test(name)) ? (depth > 0 ? 'h3' : 'h2') : 'p'
  return `<${tag}>{${path}}</${tag}>`
}

/** All that a thing has, but what is already `shown`, one after another. An address is the link of its text, and an image has its description. */
function drawMembers(path: string, type: string, value: unknown, drawing: Drawing, shown: readonly string[] = []): string[] {
  const members = Object.entries(drawing.types.get(type) ?? {}).map(([name, of]) => ({ name: name.replace('?', ''), of, isOptional: name.endsWith('?') }))
  const given = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
  const texts = members.filter(({ name, of }) => kindOfType(of) === 'text' && !HIDDEN.test(name))
  const image = texts.find(({ name }) => IMAGE.test(name))
  const ofImage = image ? texts.filter(({ name }) => FOR_IMAGE.some((wanted) => isOfImage(name, image.name, wanted))) : []
  const address = texts.find(({ name }) => ADDRESS.test(name) && name !== image?.name)
  const isShown = ({ name }: { name: string }): boolean => shown.includes(name)
  const word = address && (texts.filter((one) => !isShown(one)).find(({ name }) => /^(?:label|text|title|name)$/i.test(name)) ?? texts.find((one) => !isShown(one) && one !== address && one !== image && !ofImage.includes(one)))
  return members.flatMap((member) => {
    const { name, of, isOptional } = member
    if (isShown(member) || kindOfType(of) === 'boolean' || HIDDEN.test(name) || ofImage.some((one) => one.name === name) || (word && name === address!.name)) return []
    const at = `${path}.${name}`
    if (image && name === image.name) {
      const has = (wanted: string): string => {
        const one = ofImage.find((other) => isOfImage(other.name, image.name, wanted))
        return one ? ` ${wanted}="{${path}.${one.name}}"` : wanted === 'alt' ? ' alt=""' : ''
      }
      return [only(at, isOptional, `<img src="{${at}}"${FOR_IMAGE.map(has).join('')}>`)]
    }
    if (word && name === word.name) {
      const link = `<a href="{${path}.${address!.name}}">{${at}}</a>`
      // Alone it is one more link of a menu, and with a text it is a card.
      const isTitle = drawing.depth > 0 && texts.some((one) => one !== word && one !== address)
      return [only(at, isOptional, isTitle ? `<h3>${link}</h3>` : link)]
    }
    return [only(at, isOptional, draw(at, of, given[name], drawing))]
  })
}

function drawItems(path: string, type: string, value: unknown, drawing: Drawing, drawOne?: (variable: string, first: unknown, inside: Drawing) => string): string {
  const item = type.slice(0, -2)
  const variable = freeName(singular(path.split('.').at(-1)!), drawing.names)
  const isObject = drawing.types.has(item)
  const key = isObject ? keyOf(item, value, drawing.types) : undefined
  if (isObject && key === undefined) throw new CannotDraw(`Nothing tells the items of "${path}" apart: they need an id, or a text that is not repeated.`)
  const head = ` each="${variable} of ${path}" key="${variable}${key === undefined ? '' : `.${key}`}"`
  const first = Array.isArray(value) ? value[0] as unknown : undefined
  const inside = { ...drawing, names: [...drawing.names, variable], depth: drawing.depth + 1 }
  if (drawOne) return around('template', head, [drawOne(variable, first, inside)])
  const content = isObject ? drawMembers(variable, item, first, inside) : kindOfType(item) === 'list' ? [draw(variable, item, first, inside)] : undefined
  return around('template', head, [content ? around('li', '', content) : `<li>{${variable}}</li>`])
}

/** With a component of the project, and next to it, `withRest`, what it does not show. */
function drawWith(fitting: Fitting, path: string, type: string, value: unknown, drawing: Drawing, { isInList = false, withRest = false } = {}): string {
  const { place, heard } = drawing
  const events = place.project.components.get(place.component)?.isView ? eventsOf(place.project, place.component, fitting.component, heard) : ''
  const drawOne = (at: string): string => drawFit(place, fitting, at, events)
  const given = [...fitting.given.values()]
  const restOf = (at: string, of: string, one: unknown, inside: Drawing): string[] => (withRest && !given.includes('') ? drawMembers(at, of, one, inside, given) : [])
  if (!fitting.isEach) {
    const rest = restOf(path, type, value, drawing)
    return rest.length === 0 ? drawOne(path) : around('div', '', [drawOne(path), ...rest])
  }
  const isLine = fitting.isItem
  const items = drawItems(path, type, value, drawing, (variable, first, inside) => (isLine ? drawOne(variable) : around('li', '', [drawOne(variable), ...restOf(variable, type.slice(0, -2), first, inside)])))
  return isInList ? items : around('ul', '', [items])
}

/** `isWhole` for what was chosen, and not for what is inside. */
function draw(path: string, type: string, value: unknown, drawing: Drawing, isWhole = false): string {
  const kind = kindOfType(type)
  const fitting = isWhole || (kind !== 'list' && kind !== 'object') ? undefined : drawing.partFor?.(type, drawing.depth > 0)
  if (fitting) {
    const { component, isEach, isUsed } = fitting
    drawing.parts.push({ name: path.split('.').at(-1)!, component, isEach, isUsed })
    return drawWith(fitting, path, type, value, drawing, { withRest: true })
  }
  if (kind === 'list') return around('ul', '', [drawItems(path, type, value, drawing)])
  if (kind === 'object') return around('div', '', drawMembers(path, type, value, drawing))
  return drawText(path, path.split('.').at(-1)!, type, value, drawing.depth)
}

const isEmpty = ({ children }: ElementNode): boolean => children.every((child) => child.type === 'text' && child.value.trim() === '')

/** What can be added: `here` is of the component and is not shown yet. */
export function dataToAdd(place: Place): { here: Source[]; shown: Source[]; texts: Source[] } {
  const found = (['text', 'repeat'] as const).map((use) => sourcesFor(place, use))
  const parts = sourcesFor(place, 'section').texts
  const html = place.source.components[place.component]!.html
  const known = scopeAt(place.project, html, place.component, place.path, place.example)
  const types = membersOf(place.project.types)
  const groups = [...everyKnown(known, types)].flatMap(({ path, type, optional }): Source[] => {
    const members = types.get(type)
    return members ? [{ key: path, label: path, kind: 'object', sample: Object.keys(members).join(', ').replaceAll('?', ''), optional }] : []
  })
  const here = [...groups, ...found.flatMap((one) => one.here)]
  const order = known.map(({ path }) => path)
  const byProp = (a: Source, b: Source): number => order.indexOf(a.key.split('.')[0]!) - order.indexOf(b.key.split('.')[0]!)
  return {
    here: here.filter(({ key }) => countUses(html, key) === 0).sort(byProp),
    shown: here.filter(({ key }) => countUses(html, key) > 0).sort(byProp),
    texts: [...parts, ...found.flatMap((one) => one.texts)],
  }
}

/** The element that it will be, more or less: which one depends on where it goes. */
export const drawnAs = ({ key, kind }: Source): string => {
  const name = key.split(/[.#]/).at(-1)!
  return kind === 'list' ? 'ul' : kind === 'object' || kind === 'blocks' ? 'div' : IMAGE.test(name) ? 'img' : TITLE.test(name) ? 'h2' : 'p'
}

/** A text that does not exist yet, by the name that someone types. */
export const newText = (place: Place, typed: string): Source | undefined => newSource(place, typed.trim().replace(/^[A-Z](?![A-Z])/, (letter) => letter.toLowerCase()), 'text', typed.trim())

/**
 * `place` is where it goes, and `parent` what it goes in, which can be a line of text. `as` is the component that shows
 * it, if it is not drawn with elements. A string says why it cannot.
 */
export function dataItem(place: Place, parent: ElementNode, source: Source, isInText = false, as?: string, fittings?: Fittings): PaletteItem | string {
  const drawn = drawData(place, parent, source, isInText, as, fittings)
  return typeof drawn === 'string' ? drawn : drawn.item
}

/** What is inside a data that the components of the project can show. */
export function partsOf(place: Place, source: Source, fittings: Fittings): readonly Part[] {
  if (source.kind !== 'object' && source.kind !== 'list') return []
  const drawn = drawData(place, NOTHING, source, false, undefined, fittings)
  return typeof drawn === 'string' ? [] : drawn.parts
}
const NOTHING = { type: 'element', name: 'div', attributes: [], children: [] } as unknown as ElementNode

/** With `fittings`, the components show the parts that they can. */
function drawData(place: Place, parent: ElementNode, source: Source, isInText: boolean, as: string | undefined, fittings: Fittings | undefined): { item: PaletteItem; parts: readonly Part[] } | string {
  const { names: known, found: brought } = broughtTo(place, source)
  if (typeof brought === 'string') return brought
  const { project, component } = place
  const types = membersOf(project.types)
  for (const operation of brought.ops) if (operation.op === 'setType') types.set(operation.name, operation.members)
  const names = [...known, brought.path]
  const drawing: Drawing = {
    types, names, depth: 0, place, heard: [...project.components.get(component)?.events.keys() ?? []], parts: [],
    partFor: fittings && ((type, isRepeated) => fittings.part(source, type, isRepeated)),
  }
  const kind = kindOfType(brought.type)
  const before: readonly Operation[] = brought.ops
  const label = source.label
  try {
    let html: string
    let count = 1
    const fitting = as === undefined ? undefined : fittingsAt(place).whole(source).find((one) => one.component === as)
    if (as !== undefined && !fitting) return `"${label}" does not have all that ${as} needs.`
    if (fitting) html = drawWith(fitting, brought.path, brought.type, brought.value, drawing, { isInList: ['ul', 'ol'].includes(parent.name) })
    else if (kind === 'object' && isEmpty(parent)) {
      const parts = drawMembers(brought.path, brought.type, brought.value, drawing)
      count = parts.length
      html = parts.join('\n')
    } else if (kind === 'list' && ['ul', 'ol'].includes(parent.name)) html = drawItems(brought.path, brought.type, brought.value, drawing)
    else if (isInText && kind !== 'list' && kind !== 'object') html = draw(brought.path, brought.type, brought.value, drawing).replace(/^<(?:p|h2)>([^]*)<\/\w+>$/, '<span>$1</span>')
    else html = draw(brought.path, brought.type, brought.value, drawing, true)
    if (count === 0) return `"${label}" has nothing to show.`
    const isOptional = source.optional && !source.isNew
    const item = { label, tag: count > 1 ? 'div' : /<(?!template)([a-z][\w-]*)/.exec(html)?.[1] ?? 'div', html: count > 1 ? html : only(brought.path, isOptional, html), before, count }
    return { item, parts: drawing.parts }
  } catch (error) {
    if (error instanceof CannotDraw) return error.message
    throw error
  }
}
