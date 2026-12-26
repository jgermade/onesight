import type { CompiledProject, ElementNode, Fixture, NodePath, Operation, ProjectSource } from '@onesight/core'
import { BOOLEAN_ATTRIBUTES, getAttribute, indexedChildren, nodeAt, readContent, readFixtures, serialize } from '@onesight/core'
import { countUses, freeName, printType } from './flow.js'
import { rootOf, textOf } from './tree.js'

/** Something that a node can show: a value that the component already has, or a text of the site that it does not have yet. */
export interface Source {
  readonly key: string
  /** As it is written: `user.name`. For a text of the site, its key. */
  readonly label: string
  readonly file?: string
  readonly kind: 'text' | 'rich' | 'blocks' | 'boolean' | 'list' | 'object'
  /** What it has now, to recognize it. */
  readonly sample: string
  readonly optional: boolean
  /** A property that does not exist yet, with the value that the node has now. */
  readonly isNew?: boolean
}
export type Use = 'text' | 'more' | 'section' | 'attribute' | 'flag' | 'repeat' | 'condition'

const NAME = /^[A-Za-z_]\w*$/
const DEPTH = 5

const TYPES = /export interface (\w+) \{([^}]*)\}/g
export type Members = Readonly<Record<string, string>>
/** The shared types, as `setType` takes them. */
export const membersOf = (types: string): Map<string, Members> => new Map([...types.matchAll(TYPES)].map(([, name, body]) =>
  [name!, Object.fromEntries([...body!.matchAll(/^\s*(\w+\??)\s*:\s*(.+?);?\s*$/gm)].map(([, key, type]) => [key!, type!]))]))

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1)
export const camel = (text: string): string => text.split(/[^A-Za-z0-9]+/).filter(Boolean).map((word, index) => (index ? capitalize(word) : word.charAt(0).toLowerCase() + word.slice(1))).join('')
/** The name of one thing of a list: `facts` → `fact`. */
const IRREGULAR: Record<string, string> = { people: 'person', children: 'child', men: 'man', women: 'woman' }
export function singular(name: string): string {
  if (Object.hasOwn(IRREGULAR, name)) return IRREGULAR[name]!
  if (/ies$/i.test(name)) return `${name.slice(0, -3)}y`
  if (/(?:ch|sh|x|ss)es$/i.test(name)) return name.slice(0, -2)
  return /[^s]s$/i.test(name) ? name.slice(0, -1) : 'item'
}

/** The first text in something, to recognize it. */
export function firstText(value: unknown): string {
  if (typeof value === 'string') return value.replace(/<[^>]*>/g, '')
  if (value === null || typeof value !== 'object') return ''
  for (const one of Object.values(value)) {
    const found = firstText(one)
    if (found) return found
  }
  return ''
}

/** `pages/team-page.yml` → `teamPage`. */
export const fileOf = (file: string): string => camel(file.replace(/^.*\//, '').replace(/\.\w+$/, ''))

export const shorten = (value: unknown): string => {
  const text = typeof value === 'string' ? value.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : Array.isArray(value) ? `${value.length} items` : firstText(value) || (value === undefined || value === null || typeof value === 'object' ? '' : String(value))
  return text.length > 60 ? `${text.slice(0, 59)}…` : text
}

/* What the component has where the node is. */

export interface Known { readonly path: string; readonly type: string; readonly optional: boolean; readonly value: unknown }

/** The names that can be used in a node: the props, and the variables of the lists around it. */
export function scopeAt(project: CompiledProject, html: string, component: string, path: NodePath, example: Fixture | undefined): Known[] {
  const types = membersOf(project.types)
  const scope: Known[] = (project.components.get(component)?.props ?? []).map((prop) =>
    ({ path: prop.name, type: printType(prop.type), optional: prop.optional, value: example?.props[prop.name] ?? prop.default }))
  const root = rootOf(html)
  if (!root) return scope
  for (let depth = 1; depth < path.length; depth++) {
    const around = nodeAt(root, path.slice(0, depth))
    const loop = around.type === 'element' && around.name === 'template' ? getAttribute(around, 'each')?.value : undefined
    const [, name, of] = (loop?.kind === 'static' && /^\s*([\w$]+)\s+of\s+(\S+)\s*$/.exec(loop.value)) || []
    const list = of === undefined ? undefined : find(scope, types, of)
    if (name !== undefined && list?.type.endsWith('[]')) scope.push({ path: name, type: list.type.slice(0, -2), optional: false, value: (list.value as unknown[] | undefined)?.[0] })
  }
  return scope
}

const step = (known: Known, types: Map<string, Members>, name: string): Known | undefined => {
  const members = types.get(known.type)
  const type = members?.[name] ?? members?.[`${name}?`]
  if (type === undefined) return undefined
  return { path: `${known.path}.${name}`, type, optional: known.optional || members![name] === undefined, value: (known.value as Record<string, unknown> | undefined)?.[name] }
}
function find(scope: readonly Known[], types: Map<string, Members>, path: string): Known | undefined {
  const [first, ...rest] = path.split('.')
  return rest.reduce<Known | undefined>((known, name) => known && step(known, types, name), scope.findLast((known) => known.path === first))
}

export function* everyKnown(scope: readonly Known[], types: Map<string, Members>, depth = 0): Generator<Known> {
  for (const known of scope) {
    yield known
    const members = types.get(known.type)
    if (members && depth < DEPTH) yield* everyKnown(Object.keys(members).map((name) => step(known, types, name.replace('?', ''))!), types, depth + 1)
  }
}

export const kindOfType = (type: string): Source['kind'] =>
  (type.endsWith('[]') ? 'list' : type === 'RichText' ? 'rich' : type === 'RichBlocks' ? 'blocks' : type === 'boolean' ? 'boolean' : type === 'string' || type === 'number' || type.includes("'") ? 'text' : 'object')

/* The texts of the site. */

const BLOCKS = /<(?:p|h[2-4]|ul|ol|li|blockquote|pre|dl)\b/i
export const kindOfValue = (value: unknown): Source['kind'] => {
  if (Array.isArray(value)) return 'list'
  if (typeof value === 'string') return BLOCKS.test(value) ? 'blocks' : /<[a-z]/i.test(value) ? 'rich' : 'text'
  return typeof value === 'number' ? 'text' : typeof value === 'boolean' ? 'boolean' : 'object'
}

export function* everyText(value: unknown, file: string, key: readonly string[] = []): Generator<Source> {
  if (value === null || value === undefined) return
  const kind = kindOfValue(value)
  if (key.length > 0) yield { key: `${file}#${key.join('.')}`, label: key.join('.'), file, kind, sample: shorten(value), optional: false }
  if (kind === 'object' && key.length < DEPTH) {
    for (const [name, inside] of Object.entries(value)) if (NAME.test(name)) yield* everyText(inside, file, [...key, name])
  }
}

const fits: Readonly<Record<Use, (source: Source) => boolean>> = {
  text: ({ kind }) => kind === 'text' || kind === 'rich' || kind === 'blocks',
  more: ({ kind }) => kind === 'text',
  section: ({ kind }) => kind === 'object',
  attribute: ({ kind }) => kind === 'text',
  flag: ({ kind }) => kind === 'boolean',
  repeat: ({ kind }) => kind === 'list',
  condition: ({ kind, optional }) => kind === 'boolean' || kind === 'text' || kind === 'list' || optional,
}

export interface Place {
  readonly source: ProjectSource
  readonly project: CompiledProject
  readonly component: string
  readonly path: NodePath
  readonly node: ElementNode
  /** The example that is shown, with its texts in the language of the canvas. */
  readonly example: Fixture | undefined
  readonly language: string | undefined
}

/** Where the props of the example take their texts: `Hero.yml#title` → `title`. */
const taken = ({ source, component }: Place): Map<string, string> => new Map(Object.entries(readFixtures(source, component).default?.props ?? {}).flatMap(([name, value]) => {
  const reference = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).$content : undefined
  return typeof reference === 'string' ? [[reference, name] as const] : []
}))

/** Every text of the site, in a language. */
export function textsOf({ content }: ProjectSource, language = content?.languages[0]): Source[] {
  const files = content && language !== undefined ? content.files[language] ?? {} : {}
  return Object.entries(files).flatMap(([file, value]) => [...everyText(value, file)])
}

/** Each file as a whole, as one more part. */
const filesOfTexts = ({ content }: ProjectSource, language = content?.languages[0]): Source[] =>
  Object.entries(language === undefined ? {} : content?.files[language] ?? {}).filter(([, value]) => kindOfValue(value) === 'object')
    .map(([file, value]) => ({ key: file, label: fileOf(file), file, kind: 'object', sample: shorten(value), optional: false }))

/** The keys to a text of the site. */
export const keyOfText = ({ key }: Source): string[] => key.split('#')[1]?.split('.') ?? []

/** What the node can show, first what the component has. */
export function sourcesFor(place: Place, use: Use): { here: Source[]; texts: Source[] } {
  const { project, component, path, example, source } = place
  const known = [...everyKnown(scopeAt(project, source.components[component]!.html, component, path, example), membersOf(project.types))]
  const here = known.map(({ path: label, type, optional, value }): Source => ({ key: label, label, kind: kindOfType(type), sample: shorten(value), optional })).filter(fits[use])
  const had = [...taken(place).keys()]
  const isHad = (key: string): boolean => had.some((reference) => key === reference || key.startsWith(reference.includes('#') ? `${reference}.` : `${reference}#`))
  // A condition of a text that is always there says nothing.
  const texts = use === 'condition' ? [] : [...use === 'section' ? filesOfTexts(source, place.language) : [], ...textsOf(source, place.language)].filter((text) => fits[use](text) && !isHad(text.key))
  return { here: use === 'section' ? [] : here, texts }
}

/** The type of the values that a text has in each language, and the types that it needs. `wanted` has the ones that are known, by their key inside. */
export function typeOfValues(values: readonly unknown[], name: string, types: Map<string, Members>, wanted?: ReadonlyMap<string, string>, key = ''): { type: string; ops: Operation[] } | undefined {
  const known = wanted?.get(key)
  if (known !== undefined) return { type: known, ops: [] }
  const kinds = new Set(values.map(kindOfValue))
  if (values.length === 0) return undefined
  if (kinds.has('list')) {
    if (kinds.size > 1) return undefined
    const inside = typeOfValues((values as unknown[][]).flat(), singular(name), types)
    return inside && { type: `${inside.type}[]`, ops: inside.ops }
  }
  if (!kinds.has('object')) {
    if (kinds.has('boolean')) return kinds.size > 1 ? undefined : { type: 'boolean', ops: [] }
    if (values.every((value) => typeof value === 'number')) return { type: 'number', ops: [] }
    if (values.some((value) => typeof value === 'number')) return undefined
    return { type: kinds.has('blocks') ? 'RichBlocks' : kinds.has('rich') ? 'RichText' : 'string', ops: [] }
  }
  if (kinds.size > 1 || values.includes(null)) return undefined
  const objects = values as Record<string, unknown>[]
  const members: Record<string, string> = {}
  const ops: Operation[] = []
  for (const member of new Set(objects.flatMap((object) => Object.keys(object)))) {
    const present = objects.filter((object) => object[member] !== undefined && object[member] !== null).map((object) => object[member])
    const inside = NAME.test(member) ? typeOfValues(present, member, types, wanted, key === '' ? member : `${key}.${member}`) : undefined
    if (!inside) return undefined
    ops.push(...inside.ops)
    members[present.length < objects.length ? `${member}?` : member] = inside.type
  }
  const same = [...types].find(([, known]) => JSON.stringify(known) === JSON.stringify(members))
  if (same) return { type: same[0], ops }
  // `HTMLElement` and the like are not there, but `String` would be another thing.
  const type = freeName(capitalize(camel(name)), [...types.keys(), 'String', 'Number', 'Boolean', 'RichText', 'RichBlocks'])
  types.set(type, members)
  return { type, ops: [...ops, { op: 'setType', name: type, members }] }
}

/** The path of a source, and what has to change before it can be used. A string says why it cannot be. */
function bring(place: Place, source: Source): { path: string; type: string; value: unknown; ops: Operation[] } | string {
  const { source: { content, components }, project, component, path, example } = place
  const types = membersOf(project.types)
  const scope = scopeAt(project, components[component]!.html, component, path, example)
  if (source.isNew && source.kind === 'list') {
    const type = freeName(capitalize(singular(source.key)), [...types.keys()])
    const value = ['1', '2', '3'].map((id) => ({ id, title: source.sample }))
    return { path: source.key, type: `${type}[]`, value, ops: [{ op: 'setType', name: type, members: { id: 'string', title: 'string' } }, { op: 'addProp', name: source.key, type: `${type}[]`, fixture: value }] }
  }
  const [holder, member] = source.isNew ? split(source.key) : []
  const owner = holder === undefined ? undefined : find(scope, types, holder)
  if (owner && member !== undefined) {
    // The texts of the site may not have it, so it can be missing.
    const type = source.kind === 'boolean' ? 'boolean' : 'string'
    return { path: source.key, type, value: undefined, ops: [{ op: 'setType', name: owner.type, members: { ...types.get(owner.type), [`${member}?`]: type } }] }
  }
  if (source.isNew) {
    const type = source.kind === 'boolean' ? 'boolean' : 'string'
    const value = type === 'boolean' ? true : source.sample
    return { path: source.key, type, value, ops: [{ op: 'addProp', name: source.key, type, fixture: value }] }
  }
  if (source.file === undefined) {
    const known = find(scope, types, source.key)
    return known ? { path: known.path, type: known.type, value: known.value, ops: [] } : `There is no "${source.key}" here.`
  }
  const key = keyOfText(source)
  const word = key.at(-1) ?? fileOf(source.file)
  const values = content!.languages.map((language) => {
    try { return readContent({ file: source.file!, key }, content, language) } catch { return undefined }
  })
  const without = content!.languages.filter((_, index) => values[index] === undefined)
  if (without.length > 0) return `It is not in ${without.join(', ')}.`
  const found = typeOfValues(values, word, types)
  if (!found) return 'Its values are not all of the same kind.'
  const name = freeName(camel(word), scope.map((known) => known.path))
  const shown = values[Math.max(0, content!.languages.indexOf(place.language ?? ''))]
  return { path: name, type: found.type, value: shown, ops: [...found.ops, { op: 'addProp', name, type: found.type, fixture: { $content: source.key } }] }
}

export function connectText(place: Place, source: Source): Operation[] | string {
  const brought = bring(place, source)
  if (typeof brought === 'string') return brought
  // Blocks do not go inside a paragraph.
  const isBox = ['div', 'section', 'article', 'li', 'dd', 'td', 'blockquote', 'aside', 'main'].includes(place.node.name)
  const tag: Operation[] = brought.type === 'RichBlocks' && !isBox ? [{ op: 'setTag', node: place.path, tag: 'div' }] : []
  return [...brought.ops, ...tag, { op: 'setText', node: place.path, text: `{${brought.path}}` }]
}
/** One more thing in a line that already says something: `{city}, {country}`. */
export function addText(place: Place, source: Source): Operation[] | string {
  const brought = bring(place, source)
  if (typeof brought === 'string') return brought
  const now = textOf(place.node) ?? ''
  return [...brought.ops, { op: 'setText', node: place.path, text: `${now}${now === '' ? '' : ' '}{${brought.path}}` }]
}
/** A prop with a whole part of the texts of the site, such as all the ones of a header. */
export function addSection(place: Place, source: Source): Operation[] | string {
  const brought = bring(place, source)
  return typeof brought === 'string' ? brought : brought.ops
}
export function connectAttribute(place: Place, name: string, source: Source): Operation[] | string {
  const brought = bring(place, source)
  return typeof brought === 'string' ? brought : [...brought.ops, { op: 'setAttr', node: place.path, name, value: `{${brought.path}}` }]
}

/** The node inside a `<template>`: where it was, or alone again. */
const replace = ({ path }: Place, html: string): Operation[] => [{ op: 'remove', node: path }, { op: 'insert', parent: path.slice(0, -1), index: path.at(-1)!, html }]
const indented = (node: ElementNode): string => serialize([node])

const KEYS = ['id', 'slug', 'key', 'code', 'url', 'href', 'name', 'title', 'label']
/** The member that tells the items apart. */
function keyOf(type: string, value: unknown, types: Map<string, Members>): string | undefined {
  const items = Array.isArray(value) ? value as Record<string, unknown>[] : []
  const names = Object.entries(types.get(type) ?? {}).filter(([name, of]) => !name.endsWith('?') && (of === 'string' || of === 'number')).map(([name]) => name)
  const isUnique = (name: string): boolean => new Set(items.map((item) => item[name])).size === items.length
  const order = (name: string): number => (KEYS.includes(name) ? KEYS.indexOf(name) : KEYS.length)
  return names.filter(isUnique).sort((a, b) => order(a) - order(b))[0]
}

export function repeat(place: Place, source: Source): Operation[] | string {
  const brought = bring(place, source)
  if (typeof brought === 'string') return brought
  const { project, component, source: { components }, path, example, node } = place
  const types = membersOf(project.types)
  for (const operation of brought.ops) if (operation.op === 'setType') types.set(operation.name, operation.members)
  const item = brought.type.slice(0, -2)
  const names = [...scopeAt(project, components[component]!.html, component, path, example).map((known) => known.path), brought.path]
  const variable = freeName(singular(brought.path.split('.').at(-1)!), names)
  const member = types.has(item) ? keyOf(item, brought.value, types) : undefined
  if (types.has(item) && member === undefined) return 'Nothing tells its items apart: they need an id, or a text that is not repeated.'
  const ops = [...brought.ops, ...replace(place, `<template each="${variable} of ${brought.path}" key="${variable}${member === undefined ? '' : `.${member}`}">${indented(node)}</template>`)]
  const shown = source.isNew ? textIn(node) : undefined
  return shown ? [...ops, { op: 'setText', node: [...path, 0, ...shown.path], text: `{${variable}.title}` }] : ops
}

/** The first text that is written in a node or inside it. */
export function textIn(node: ElementNode, path: NodePath = []): { path: NodePath; text: string } | undefined {
  const text = node.name.includes('-') ? undefined : textOf(node)?.trim()
  if (text) return text.includes('{') ? undefined : { path, text }
  for (const [index, child] of indexedChildren(node).entries()) {
    const found = child.type === 'element' ? textIn(child, [...path, index]) : undefined
    if (found) return found
  }
  return undefined
}

/** Writing `{name}`, or `{user.phone}` for something more of each user, creates what does not exist yet. */
export function withNewProps(place: Place, operations: readonly Operation[]): Operation[] {
  const { project, source, component, path, example } = place
  const types = membersOf(project.types)
  const scope = scopeAt(project, source.components[component]!.html, component, path, example)
  const added: Operation[] = []
  const add = (name: string, type: 'string' | 'boolean'): void => {
    const [holder, member] = split(name)
    if (holder === undefined || member === undefined) {
      if (scope.some((known) => known.path === name)) return
      scope.push({ path: name, type, optional: false, value: undefined })
      added.push({ op: 'addProp', name, type, fixture: type === 'boolean' ? true : name })
      return
    }
    const owner = find(scope, types, holder)
    const members = owner && types.get(owner.type)
    if (!owner || !members || step(owner, types, member)) return
    types.set(owner.type, { ...members, [`${member}?`]: type })
    added.push({ op: 'setType', name: owner.type, members: types.get(owner.type)! })
  }
  for (const operation of operations) {
    if (operation.op === 'setText') for (const [, name] of operation.text.matchAll(/\{\s*([A-Za-z_]\w*(?:\.\w+)*)\s*\}/g)) add(name!, 'string')
    if (operation.op !== 'setAttr' || typeof operation.value !== 'string' || operation.name.startsWith('on-')) continue
    const name = /^\s*\{\s*!?([A-Za-z_]\w*(?:\.\w+)*)\s*\}\s*$/.exec(operation.value)?.[1]
    // What a component takes has its own type, which is not always one of these.
    if (name !== undefined && !place.node.name.includes('-')) add(name, BOOLEAN_ATTRIBUTES.has(operation.name) ? 'boolean' : 'string')
  }
  return added
}

const split = (path: string): [string, string] | [] => (path.includes('.') ? [path.slice(0, path.lastIndexOf('.')), path.slice(path.lastIndexOf('.') + 1)] : [])

/**
 * What someone types as the name of a property: `Button text` → `buttonText`, or `user.phone` for something more
 * of each user. `undefined` if it is taken, or is not one.
 */
export function newSource(place: Place, typed: string, use: Use, value: string): Source | undefined {
  const { project, component, source, path, example } = place
  const [holder, member] = split(typed.trim())
  if (holder !== undefined && member !== undefined) {
    const types = membersOf(project.types)
    const owner = find(scopeAt(project, source.components[component]!.html, component, path, example), types, holder)
    if (!owner || !types.has(owner.type) || !NAME.test(member) || use === 'repeat' || step(owner, types, member)) return undefined
    return { key: typed.trim(), label: typed.trim(), kind: use === 'condition' || use === 'flag' ? 'boolean' : 'text', sample: '', optional: true, isNew: true }
  }
  if (use === 'section') return undefined
  const key = /\s/.test(typed.trim()) ? camel(typed) : typed.trim()
  if (!NAME.test(key) || project.components.get(component)?.props.some(({ name }) => name === key)) return undefined
  const isFlag = use === 'condition' || use === 'flag'
  return { key, label: key, kind: use === 'repeat' ? 'list' : isFlag ? 'boolean' : 'text', sample: isFlag ? '' : value || key, optional: false, isNew: true }
}

/** What is only shown when there is one can be missing, unless something else in the component needs it. */
function canBeMissing(place: Place, { key, kind, optional, isNew }: Source): Operation[] {
  const { project, component, source: { components }, path, example, node } = place
  if (isNew || optional || kind === 'boolean' || kind === 'list') return []
  const html = components[component]!.html
  if (countUses(html, key) !== countUses(serialize([node]), key)) return []
  const [holder, member] = split(key)
  if (holder === undefined || member === undefined) {
    return project.components.get(component)?.props.some(({ name, default: first }) => name === key && first === undefined) ? [{ op: 'setProp', name: key, optional: true }] : []
  }
  const types = membersOf(project.types)
  const owner = find(scopeAt(project, html, component, path, example), types, holder)
  const members = owner && types.get(owner.type)
  if (!members || !Object.hasOwn(members, member)) return []
  return [{ op: 'setType', name: owner.type, members: Object.fromEntries(Object.entries(members).map(([name, type]) => [name === member ? `${name}?` : name, type])) }]
}

export function showIf(place: Place, source: Source, isNegated: boolean): Operation[] | string {
  const brought = bring(place, source)
  if (typeof brought === 'string') return brought
  const path = source.kind === 'list' ? `${source.key}.length` : source.key
  return [...brought.ops, ...(isNegated ? [] : canBeMissing(place, source)), ...replace(place, `<template if="${isNegated ? '!' : ''}${path}">${indented(place.node)}</template>`)]
}

/** What is around the node alone: that it is repeated, or shown only sometimes. */
export function aroundOf({ source, component, path }: Pick<Place, 'source' | 'component' | 'path'>): { kind: 'each' | 'if'; text: string; path: NodePath }[] {
  const root = rootOf(source.components[component]!.html)
  const found: { kind: 'each' | 'if'; text: string; path: NodePath }[] = []
  for (let at = path.slice(0, -1); root && at.length > 0; at = at.slice(0, -1)) {
    const node = nodeAt(root, at)
    if (node.type !== 'element' || node.name !== 'template' || node.children.filter(({ type }) => type === 'element').length !== 1) break
    const kind = (['each', 'if'] as const).find((name) => getAttribute(node, name))
    const value = kind && getAttribute(node, kind)!.value
    if (!kind || value?.kind !== 'static') break
    found.push({ kind, text: value.value, path: at })
  }
  return found
}
/** What was of each item is what the first one had: there are no items any more. */
export function unwrap(place: Place, path: NodePath): Operation[] {
  const { project, source, component, example } = place
  const node = nodeAt(rootOf(source.components[component]!.html)!, path) as ElementNode
  const each = getAttribute(node, 'each')?.value
  const variable = each?.kind === 'static' ? each.value.split(' of ')[0]!.trim() : undefined
  const types = membersOf(project.types)
  const scope = scopeAt(project, source.components[component]!.html, component, place.path, example)
  const html = serialize(node.children).trim().replace(/\{\s*(\w+)((?:\.\w+)*)\s*\}/g, (whole, first: string, rest: string) => {
    const value = first === variable ? find(scope, types, `${first}${rest}`)?.value : undefined
    return typeof value === 'string' || typeof value === 'number' ? escapeText(String(value)) : whole
  })
  return [{ op: 'remove', node: path }, { op: 'insert', parent: path.slice(0, -1), index: path.at(-1)!, html }]
}
const escapeText = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('{', '&#123;').replaceAll('"', '&quot;')

/* What an element is, for who reads the page without seeing it. */

export const TEXT_TAGS = ['h1', 'h2', 'h3', 'h4', 'p', 'span', 'strong', 'small', 'li', 'dt', 'dd', 'figcaption', 'blockquote', 'label', 'summary', 'legend', 'time', 'cite', 'code', 'th', 'td', 'div'] as const
export const BOX_TAGS = ['div', 'section', 'header', 'footer', 'main', 'nav', 'article', 'aside', 'figure', 'figcaption', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'form', 'fieldset', 'address', 'details', 'summary', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'p', 'span'] as const
export function tagsFor(node: ElementNode): readonly string[] {
  const tags: readonly string[] = node.children.some(({ type }) => type === 'element') ? BOX_TAGS : [...new Set([...TEXT_TAGS, ...BOX_TAGS])]
  return tags.includes(node.name) ? tags : []
}

