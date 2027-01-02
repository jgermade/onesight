import type { CompiledProject, ElementNode, NodePath, Operation, ProjectSource, Type } from '@onesight/core'
import { getAttribute, isAssignable, readFixtures, sourceOf } from '@onesight/core'
import { camel, connectAttribute, everyKnown, everyText, fileOf, firstText, inside, keyOfText, kindOfType, kindOfValue, type Members, membersOf, type Place, scopeAt, shorten, type Source, textsOf, typeOfValues } from './data.js'
import { appOf, firstOf, fixturesOf, settingsOf, stateOf } from './apps.js'
import { countUses, freeName, parseType, printType } from './flow.js'

/*
 * Where the instance of a component takes its texts from. A component that is in several pages shows other texts in
 * each one, and they are together there too: `pages/team.yml#hero` in one, and `pages/contact.yml#hero` in another.
 */

type Key = readonly string[]
/** A prop, and the text of the section that it takes. */
interface Part { readonly prop: string; readonly key: Key; readonly type: Type; readonly isRequired: boolean }
/** The props that take their texts from the same place. */
export interface Section { readonly file: string; readonly key: Key; readonly parts: readonly Part[] }

/** What contains the instance. */
export interface Holder {
  readonly source: ProjectSource
  readonly project: CompiledProject
  readonly component: string
  /** The shared types, if they are about to change. */
  readonly types?: Map<string, Members>
}

const typesOf = ({ project, types }: Holder): Map<string, Members> => new Map(types ?? membersOf(project.types))
export const keyText = (file: string, key: Key): string => (key.length > 0 ? `${file}#${key.join('.')}` : file)

/** The text of the site that a path of some props is. */
function referenceOf(props: unknown, path: Key): { file: string; key: Key } | undefined {
  const source = sourceOf(props, path)
  return source?.kind === 'content' ? source : undefined
}

/** `node` is `undefined` for one that is not there yet, which has what its own example has. */
export function sectionsOf({ source, project, component }: Holder, name: string, node?: ElementNode): Section[] {
  const model = project.components.get(name)
  if (!model) return []
  const own = fixturesOf(source, project, name).default?.props ?? {}
  const given = readFixtures(source, component).default?.props ?? {}
  const files = new Map<string, Part[]>()
  for (const { name: prop, type, optional, default: first } of model.props) {
    const value = node && getAttribute(node, prop)?.value
    // What is written in the attribute is what the component had when it was inserted.
    const at = value?.kind === 'expression' ? referenceOf(given, value.condition.path) : referenceOf(own, [prop])
    if (!at) continue
    files.set(at.file, [...files.get(at.file) ?? [], { prop, key: at.key, type, isRequired: !optional && first === undefined }])
  }
  return [...files].map(([file, parts]) => {
    const [head, ...others] = parts.map(({ key }) => key)
    const length = head!.findIndex((word, index) => others.some((key) => key[index] !== word))
    const shared = length < 0 ? head!.length : length
    return { file, key: head!.slice(0, shared), parts: parts.map((part) => ({ ...part, key: part.key.slice(shared) })) }
  })
}

/** One text alone is chosen as any other. */
export const isGroup = ({ parts }: Section): boolean => parts.length > 1 || (parts[0]?.type.kind === 'named')

/**
 * Whether a value is of a type. What is missing or is more in an object is not a problem if the type can say it:
 * `types` gets those changes.
 */
export function fits(value: unknown, type: Type, types: Map<string, Members>, parse: (type: string) => Type): boolean {
  const kind = kindOfValue(value)
  switch (type.kind) {
    case 'string': return kind === 'text' && typeof value === 'string'
    case 'number': return typeof value === 'number'
    case 'boolean': return kind === 'boolean'
    case 'union': return typeof value === 'string' && type.values.includes(value)
    case 'rich': return typeof value === 'string' && (type.holds === 'blocks' || kind !== 'blocks')
    case 'array': return Array.isArray(value) && value.every((item) => fits(item, type.of, types, parse))
    case 'named': {
      if (kind !== 'object' || value === null) return false
      const object = value as Record<string, unknown>
      const members: Record<string, string> = { ...types.get(type.name) }
      const names = Object.keys(members)
      const has = (name: string): boolean => object[name.replace('?', '')] !== undefined && object[name.replace('?', '')] !== null
      // Two things that only have a title are not the same.
      if (names.filter(has).length * 2 < names.length) return false
      const next: Record<string, string> = {}
      for (const name of names) {
        const plain = name.replace('?', '')
        if (has(name) && !fits(object[plain], parse(members[name]!), types, parse)) return false
        next[has(name) || name.endsWith('?') ? name : `${plain}?`] = members[name]!
      }
      for (const [name, inside] of Object.entries(object)) {
        if (Object.hasOwn(next, name) || Object.hasOwn(next, `${name}?`)) continue
        const found = inside === null ? undefined : typeOfValues([inside], name, types)
        if (!found) return false
        next[`${name}?`] = found.type
      }
      types.set(type.name, next)
      return true
    }
  }
}

/** The types that are not as they were. */
const changedTypes = (before: Map<string, Members>, after: Map<string, Members>): Operation[] =>
  [...after].flatMap(([name, members]) => (JSON.stringify(before.get(name)) === JSON.stringify(members) ? [] : [{ op: 'setType', name, members } as const]))

/** A value in every language, or nothing if it is not in all of them. */
export function inLanguages({ content }: ProjectSource, file: string, key: Key): unknown[] | undefined {
  const values = (content?.languages ?? []).map((language) => inside(content!.files[language]?.[file], key))
  return values.length === 0 || values.some((value) => value === undefined || value === null) ? undefined : values
}

/** What an instance would have from another place: its props with a text there, and the types as they have to be. */
function tryAt(holder: Holder, { parts }: Section, file: string, key: Key): { parts: readonly Part[]; types: Map<string, Members> } | undefined {
  const types = typesOf(holder)
  const values = inLanguages(holder.source, file, key)
  if (!values) return undefined
  const found: Part[] = []
  for (const part of parts) {
    const own = values.map((value) => inside(value, part.key))
    if (own.every((value) => value === undefined || value === null) && !part.isRequired) continue
    if (!own.every((value) => value !== undefined && value !== null && fits(value, part.type, types, parseType))) return undefined
    found.push(part)
  }
  // With only half of its texts, it is another thing.
  return found.length > 0 && found.length * 2 >= parts.length ? { parts: found, types } : undefined
}

/** The files with the texts of a state: the one of its title, or the one with its name. */
export function filesOf({ source, project, component }: Holder): string[] {
  if (!project.components.get(component)?.isView) return []
  const { title, description } = settingsOf(project, component)
  const files = Object.keys(source.content?.files[source.content.languages[0] ?? ''] ?? {})
  const named = (name: string): string[] => files.filter((file) => file.replace(/^.*\//, '').replace(/\.\w+$/, '').replaceAll('_', '-').toLowerCase() === name)
  const said = [title, description].flatMap((words) => (typeof words === 'object' ? [words.$content.split('#')[0]!] : []))
  return [...new Set([...said, ...named(stateOf(component)), ...(firstOf(project, appOf(component)) === stateOf(component) ? named('index') : [])])]
}

/** The texts of the site where an instance could take its own from: first the ones of its page. */
export function choicesFor(holder: Holder, section: Section, language: string | undefined): { page: Source[]; others: Source[] } {
  const { source } = holder
  const content = source.content?.files[language ?? source.content.languages[0] ?? ''] ?? {}
  const before = typesOf(holder)
  const choices = Object.entries(content).flatMap(([file, value]) => [
    { key: file, label: '', file, kind: 'object', sample: '', optional: false } satisfies Source,
    ...[...everyText(value, file)].filter(({ kind }) => kind === 'object').map((source) => ({ ...source, file })),
  ]).flatMap((choice) => {
    const key = keyOfText(choice)
    const found = tryAt(holder, section, choice.file, key)
    if (!found) return []
    const changes = changedTypes(before, found.types).length + section.parts.length - found.parts.length
    const isSameKey = key.join('.') === section.key.join('.')
    return [{ choice: { ...choice, label: choice.label || fileOf(choice.file), sample: `${choice.file} · ${firstText(inside(content[choice.file], key))}` }, order: changes * 2 + (isSameKey ? 0 : 1) }]
  }).sort((a, b) => a.order - b.order).map(({ choice }) => choice)
  const files = filesOf(holder)
  return { page: choices.filter(({ file }) => files.includes(file)), others: choices.filter(({ file }) => !files.includes(file)) }
}

/** What an instance gets from a section, and what its holder needs before. */
export interface Taken { readonly before: Operation[]; readonly attributes: ReadonlyMap<string, string | null> }

/** Above this, a type with all that is in a section says more than what it is for. */
const MOST_TEXTS = 30
const countOf = (value: unknown): number => (value !== null && typeof value === 'object' ? Object.values(value).reduce<number>((sum, one) => sum + countOf(one), 0) : 1)

/**
 * Takes the texts of an instance from a place. One prop of the holder has them all, `hero`, and the instance gets
 * `{hero.title}`. The props that nothing else uses leave with the texts that were there.
 */
export function take(holder: Holder, name: string, section: Section, file: string, key: Key, path?: NodePath, node?: ElementNode, reserved: readonly string[] = []): Taken | undefined {
  const { source, project, component } = holder
  const found = tryAt(holder, section, file, key)
  const model = project.components.get(component)
  if (!found || !model) return undefined
  const before = typesOf(holder)
  const { types } = found
  const given = readFixtures(source, component).default?.props ?? {}
  const html = source.components[component]!.html

  // The names that only this instance uses, which can be used again.
  const freed = !node ? [] : [...new Set(section.parts.flatMap(({ prop }) => {
    const now = getAttribute(node, prop)?.value
    return now?.kind === 'expression' ? [now.condition.path[0]!] : []
  }))].filter((own) => {
    const attributes = section.parts.filter(({ prop }) => {
      const now = getAttribute(node, prop)?.value
      return now?.kind === 'expression' && now.condition.path[0] === own
    }).length
    return model.props.some((prop) => prop.name === own) && referenceOf(given, [own]) !== undefined && countUses(html, own) === attributes
  })
  const kept = model.props.filter((prop) => !freed.includes(prop.name))
  const names = [...kept.map((prop) => prop.name), ...reserved]
  const added: Operation[] = []
  const props: { name: string; key: string; type: string }[] = kept.flatMap((prop) => {
    const reference = (given[prop.name] as { $content?: unknown } | undefined)?.$content
    return typeof reference === 'string' ? [{ name: prop.name, key: reference, type: printType(prop.type) }] : []
  })
  const bring = (rest: Key, type: string): string => {
    const full = keyText(file, [...key, ...rest])
    const had = props.find((prop) => prop.key === full && prop.type === type)
    if (had) return had.name
    // It can be inside what another one has: `{section.header}`.
    for (const prop of props) {
      const more = full.startsWith(prop.key) ? full.slice(prop.key.length) : ''
      const path = /^[#.]/.test(more) ? more.slice(1).split('.') : []
      if (path.length > 0 && typeAt(prop.type, path, types) === type) return [prop.name, ...path].join('.')
    }
    const word = [...key, ...rest].at(-1) ?? fileOf(file)
    const own = freeName(camel(word), names)
    names.push(own)
    props.push({ name: own, key: full, type })
    added.push({ op: 'addProp', name: own, type, fixture: { $content: full } })
    return own
  }

  const attributes = new Map<string, string | null>()
  // What the section is as a whole: the type of the component that takes it all, or a new one with what each prop needs.
  const whole = found.parts.find((part) => part.key.length === 0)
  const values = inLanguages(source, file, key)!
  let holderType = whole && printType(whole.type)
  if (!whole && found.parts.length > 1 && countOf(values[0]) <= MOST_TEXTS) {
    const wanted = new Map(found.parts.map((part) => [part.key.join('.'), printType(part.type)]))
    holderType = typeOfValues(values, key.at(-1) ?? fileOf(file), types, wanted)?.type
  }
  for (const part of found.parts) {
    const isInside = holderType !== undefined && typeAt(holderType, part.key, types) === printType(part.type)
    attributes.set(part.prop, isInside ? `{${[bring([], holderType!), ...part.key].join('.')}}` : `{${bring(part.key, printType(part.type))}}`)
  }
  for (const { prop } of section.parts) if (!attributes.has(prop) && node && getAttribute(node, prop)) attributes.set(prop, null)

  const set = path === undefined ? [] : [...attributes].map(([prop, now]): Operation => ({ op: 'setAttr', node: path, name: prop, value: now }))
  return { before: [...freed.map((own): Operation => ({ op: 'removeProp', name: own })), ...changedTypes(before, types), ...added, ...set], attributes }
}

/** The type of something inside another, if it is always there. */
function typeAt(type: string, key: Key, types: Map<string, Members>): string | undefined {
  return key.reduce<string | undefined>((now, name) => (now === undefined ? undefined : types.get(now)?.[name]), type)
}

/** The parts of the texts that a component is about. A page has several, so none of them says what goes next. */
function partsOf({ source, project, component }: Holder): { file: string; key: Key }[] {
  const model = project.components.get(component)
  if (!model || model.isView) return []
  const given = readFixtures(source, component).default?.props ?? {}
  return model.props.flatMap(({ name, type }) => {
    const found = type.kind === 'named' ? referenceOf(given, [name]) : undefined
    if (!found) return []
    // What it needs can be further inside: the `header` of a section with a list.
    const value = inLanguages(source, found.file, found.key)?.[0] ?? {}
    const parts = Object.entries(value).filter(([, part]) => kindOfValue(part) === 'object')
    return [found, ...parts.map(([part]) => ({ file: found.file, key: [...found.key, part] }))]
  })
}

/** What a component that is inserted takes: the texts of its example, or the same ones of the page or part where it goes. */
export function takeNew(holder: Holder, name: string): Taken {
  const before: Operation[] = []
  const attributes = new Map<string, string | null>()
  const types = typesOf(holder)
  const reserved: string[] = []
  for (const section of sectionsOf(holder, name)) {
    const { file, key } = section
    const isList = section.parts.length === 1 && section.parts[0]!.type.kind === 'array'
    const places = isGroup(section) ? [...partsOf(holder), ...filesOf(holder).map((file) => ({ file, key })), { file, key }]
      // A list of questions, in a section that has its own ones.
      : isList && key.length > 0 ? [...partsOf(holder).map((part) => ({ file: part.file, key: [...part.key, key.at(-1)!] })), { file, key }]
        : [{ file, key }]
    let taken: Taken | undefined
    for (const at of places) taken ??= take({ ...holder, types }, name, section, at.file, at.key, undefined, undefined, reserved)
    if (!taken) continue
    before.push(...taken.before)
    for (const operation of taken.before) {
      if (operation.op === 'addProp') reserved.push(operation.name)
      if (operation.op === 'setType' && operation.members) types.set(operation.name, operation.members)
    }
    for (const [prop, text] of taken.attributes) attributes.set(prop, text)
  }
  return { before, attributes }
}

/* One property of an instance. */

/** What a prop of an instance can take, by its type: a list and a section too. */
export function sourcesOfType(place: Place, type: Type): { here: Source[]; texts: Source[] } {
  const { source, project, component, path, example, language } = place
  const wanted = printType(type)
  const known = [...everyKnown(scopeAt(project, source.components[component]!.html, component, path, example), membersOf(project.types))]
  const here = known.filter((one) => one.type === wanted || isAssignable(parseType(one.type), type))
    .map(({ path: label, type: own, optional, value }): Source => ({ key: label, label, kind: kindOfType(own), sample: shorten(value), optional }))
  const texts = textsOf(source, language).filter((text) => {
    const values = inLanguages(source, text.file!, keyOfText(text))
    const types = membersOf(project.types)
    return values?.every((value) => fits(value, type, types, parseType)) === true
  })
  return { here, texts }
}

/**
 * What can be missing in its type cannot go where something is needed, as the `crumb` of a hero that other pages do not
 * have. If this page has it, its text is taken as a property of its own.
 */
function alwaysThere(place: Place, prop: string, source: Source): Source {
  const { project, component, node } = place
  const wanted = project.components.get(node.name)?.props.find(({ name }) => name === prop)
  if (!source.optional || source.isNew || source.file !== undefined || !wanted || wanted.optional || wanted.default !== undefined) return source
  const at = referenceOf(readFixtures(place.source, component).default?.props ?? {}, source.key.split('.'))
  if (!at || at.key.length === 0 || !inLanguages(place.source, at.file, at.key)) return source
  return { ...source, key: keyText(at.file, at.key), file: at.file, optional: false }
}

export function connectProp(place: Place, prop: string, type: Type, chosen: Source): Operation[] | string {
  const source = alwaysThere(place, prop, chosen)
  if (source.isNew || source.file === undefined) return connectAttribute(place, prop, source)
  const key = keyOfText(source)
  const section: Section = { file: source.file, key, parts: [{ prop, key: [], type, isRequired: true }] }
  const taken = take(place, place.node.name, section, source.file, key, place.path, place.node)
  return taken ? taken.before : 'Its values are not of the same kind in every language.'
}
