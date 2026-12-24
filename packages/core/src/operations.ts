import type { AtRule, ChildNode, Container, Root, Rule } from 'postcss'
import postcss from 'postcss'
import { widthLimit } from './css.js'
import type { Attribute, AttributeValue, ElementNode, Node } from './ast.js'
import { getAttribute } from './ast.js'
import { FormatError } from './diagnostics.js'
import { isCamelCase, parseCondition } from './expression.js'
import { printJson } from './json.js'
import { parse } from './parser.js'
import type { Edit } from './project.js'
import { diffProjects } from './project.js'
import { serialize } from './serializer.js'
import type { NodePath } from './tree.js'
import { TreeError, elementAt, indexedChildren, insertAt, moveNode, nodeAt, printNodePath, removeAt, replaceAt, requireContent } from './tree.js'
import type { Literal, Prop } from './types.js'
import { interfaceSpans, isRecord, parseProps, printProp } from './types.js'
import type { ComponentSource, ProjectDiagnostic, ProjectSource } from './validate.js'
import { COMPONENT_NAME, validateProject } from './validate.js'

/**
 * Changes to a component. In a list, every path refers to the document as the
 * previous operations left it.
 */
export type Operation =
  /** Creates the component. `html` is its root element. */
  | { readonly op: 'create'; readonly html: string }
  /** Inserts markup before the child at `index`; at the end when it is omitted. */
  | { readonly op: 'insert'; readonly parent: NodePath; readonly index?: number | undefined; readonly html: string }
  /** `parent` and `index` refer to the document before the move. */
  | { readonly op: 'move'; readonly node: NodePath; readonly parent: NodePath; readonly index?: number | undefined }
  | { readonly op: 'remove'; readonly node: NodePath }
  /** `"{path}"` binds an expression, `true` writes the bare name and `null` removes it. */
  | { readonly op: 'setAttr'; readonly node: NodePath; readonly name: string; readonly value: string | true | null }
  /** Replaces a text or expression node, or the whole text of an element. */
  | { readonly op: 'setText'; readonly node: NodePath; readonly text: string }
  /** `null` removes the declaration. `media` is the query of an `@media` rule. */
  | {
      readonly op: 'setStyle'
      readonly selector: string
      readonly media?: string | undefined
      readonly declarations: Readonly<Record<string, string | null>>
    }
  /** `fixture` is the value given to the cases that lack a required prop. */
  | {
      readonly op: 'addProp'
      readonly name: string
      readonly type: string
      readonly optional?: boolean | undefined
      readonly default?: Literal | undefined
      readonly fixture?: unknown
    }
  /**
   * Adds a value to a string union prop, creating the prop (which then needs
   * `default`) and its `data-*` attribute on `node`, the root by default.
   */
  | {
      readonly op: 'addVariant'
      readonly prop: string
      readonly value: string
      readonly default?: string | undefined
      readonly node?: NodePath | undefined
      readonly declarations?: Readonly<Record<string, string | null>> | undefined
    }
  /** Creates or replaces a fixture case; `null` removes it. */
  | {
      readonly op: 'setFixture'
      readonly name: string
      readonly fixture: {
        readonly props: Readonly<Record<string, unknown>>
        readonly slots?: Readonly<Record<string, string>> | undefined
      } | null
    }
  /** Creates or replaces a shared type. A member name ending in `?` is optional. */
  | { readonly op: 'setType'; readonly name: string; readonly members: Readonly<Record<string, string>> }

export class OperationError extends Error {
  constructor(readonly index: number, message: string) {
    super(message)
    this.name = 'OperationError'
  }
}

export interface OperationResult {
  readonly project: ProjectSource
  /** What changed, file by file. `invertEdits` gives the undo. */
  readonly edits: readonly Edit[]
  /** Problems that the operations introduced. A caller should not save when there are any. */
  readonly introduced: readonly ProjectDiagnostic[]
}

/** Applies operations to one component. Throws `OperationError` if one cannot be applied. */
export function applyOperations(project: ProjectSource, component: string, operations: readonly Operation[]): OperationResult {
  let current = project
  operations.forEach((operation, index) => {
    try {
      current = applyOne(current, component, operation)
    } catch (error) {
      if (error instanceof FormatError || error instanceof TreeError || error instanceof postcss.CssSyntaxError) {
        throw new OperationError(index, error.message)
      }
      throw error
    }
  })
  return { project: current, edits: diffProjects(project, current), introduced: introducedProblems(project, current) }
}

/** Problems of a project that another version of it did not have. */
export function introducedProblems(before: ProjectSource, after: ProjectSource): ProjectDiagnostic[] {
  const identify = ({ file, code, message }: ProjectDiagnostic): string => `${file}\n${code}\n${message}`
  const known = new Set(validateProject(before).diagnostics.map(identify))
  return validateProject(after).diagnostics.filter((diagnostic) => !known.has(identify(diagnostic)))
}

function applyOne(project: ProjectSource, name: string, operation: Operation): ProjectSource {
  if (operation.op === 'setType') return { ...project, types: setType(project.types, operation.name, operation.members) }
  const exists = Object.hasOwn(project.components, name)
  const save = (component: ComponentSource): ProjectSource => ({
    ...project, components: { ...project.components, [name]: component },
  })
  if (operation.op === 'create') {
    if (exists) throw new TreeError(`The component "${name}" already exists.`)
    if (!COMPONENT_NAME.test(name)) throw new TreeError(`"${name}" must be kebab-case with a hyphen.`)
    const empty = parse(`<template component="${name}"></template>`)[0] as ElementNode
    const html = `${serialize([insertAt(empty, [], 0, parse(operation.html))])}\n`
    return save({ html, css: '', fixtures: printJson({ default: { props: {} } }) })
  }
  if (!exists) throw new TreeError(`There is no component "${name}". Start with the operation "create".`)
  const source = project.components[name]!
  return save(changeComponent(source, operation))
}

function changeComponent(source: ComponentSource, operation: Exclude<Operation, { op: 'create' | 'setType' }>): ComponentSource {
  const change = (update: (root: ElementNode) => ElementNode): ComponentSource => ({ ...source, html: updateRoot(source.html, update) })
  switch (operation.op) {
    case 'insert':
      return change((root) => {
        const nodes = parse(operation.html)
        const index = operation.index ?? indexedChildren(elementAt(root, operation.parent)).length
        return insertAt(root, operation.parent, index, nodes)
      })
    case 'move':
      return change((root) => {
        const index = operation.index ?? indexedChildren(elementAt(root, operation.parent)).length
        return moveNode(root, operation.node, operation.parent, index)
      })
    case 'remove':
      return change((root) => removeAt(root, operation.node))
    case 'setAttr':
      return change((root) => {
        const element = elementAt(root, operation.node)
        return replaceAt(root, operation.node, setAttribute(element, operation.name, operation.value))
      })
    case 'setText':
      return change((root) => setText(root, operation.node, operation.text))
    case 'setStyle':
      return { ...source, css: setStyle(source.css, operation.selector, operation.media, operation.declarations) }
    case 'addProp':
      return addProp(source, operation)
    case 'addVariant':
      return addVariant(source, operation)
    case 'setFixture':
      return { ...source, fixtures: updateFixtures(source.fixtures, (cases) => {
        const { [operation.name]: _, ...others } = cases
        if (operation.fixture === null) return others
        const { props, slots } = operation.fixture
        return { ...cases, [operation.name]: slots ? { props, slots } : { props } }
      }) }
  }
}

function updateRoot(html: string, update: (root: ElementNode) => ElementNode): string {
  const nodes = parse(html)
  const root = findRoot(nodes)
  return serialize(nodes.map((node) => (node === root ? update(root) : node)))
}

function findRoot(nodes: readonly Node[]): ElementNode {
  const root = nodes.find((node): node is ElementNode => node.type === 'element' && getAttribute(node, 'component') !== undefined)
  if (!root) throw new TreeError('The file has no <template component="…">.')
  return root
}

function setAttribute(element: ElementNode, name: string, value: string | true | null): ElementNode {
  const index = element.attributes.findIndex((attribute) => attribute.name === name)
  if (value === null) {
    if (index === -1) throw new TreeError(`<${element.name}> has no attribute "${name}".`)
    return { ...element, attributes: element.attributes.filter((_, at) => at !== index) }
  }
  if (!/^[A-Za-z_][A-Za-z0-9_:.-]*$/.test(name)) throw new TreeError(`"${name}" is not a valid attribute name.`)
  // Keep the attribute on its line, or put it where the last one is.
  const neighbor = element.attributes[index] ?? element.attributes.at(-1)
  const lead = /^\s+/.exec(neighbor?.raw ?? '')?.[0] ?? ' '
  const canonical: Attribute = { name, value: attributeValue(value) }
  const printed = serialize([{ type: 'element', name: 'br', attributes: [canonical], children: [] }]).slice('<br '.length, -1)
  const attribute = { ...canonical, raw: lead + printed }
  const attributes = [...element.attributes]
  if (index === -1) attributes.push(attribute)
  else attributes[index] = attribute
  return { ...element, attributes }
}

function attributeValue(value: string | true): AttributeValue {
  if (value === true) return { kind: 'bare' }
  if (!/^\{[^{}]*\}$/.test(value)) return { kind: 'static', value }
  const condition = parseCondition(value.slice(1, -1))
  if (!condition) throw new TreeError(`${value} is not a property path, optionally negated.`)
  return { kind: 'expression', condition }
}

function setText(root: ElementNode, path: NodePath, text: string): ElementNode {
  const nodes = parse(text)
  if (nodes.some((node) => node.type !== 'text' && node.type !== 'expression')) {
    throw new TreeError('setText only takes text and {expressions}. Use insert for markup.')
  }
  const node = nodeAt(root, path)
  if (node.type === 'element') {
    if (path.length === 0) throw new TreeError('The component needs a root element, not text.')
    requireContent(node)
    if (node.children.some((child) => child.type === 'element')) {
      throw new TreeError(`Node ${printNodePath(path)} contains elements. Set the text of one of its children, or remove them.`)
    }
    return replaceAt(root, path, { ...node, children: nodes })
  }
  if (node.type === 'comment') throw new TreeError(`Node ${printNodePath(path)} is a comment.`)
  const parentPath = path.slice(0, -1)
  const parent = elementAt(root, parentPath)
  const raw = node.type === 'text' ? node.raw ?? '' : ''
  const edge = (pattern: RegExp): Node[] => {
    const found = pattern.exec(raw)?.[0]
    return found ? [{ type: 'text', value: found, raw: found }] : []
  }
  const replacement = [...edge(/^\s+/), ...nodes, ...edge(/\s+$/)]
  return replaceAt(root, parentPath, {
    ...parent, children: parent.children.flatMap((child) => (child === node ? replacement : [child])),
  })
}

/** Sets declarations of one rule, and creates it if needed. `null` removes one. Throws `TreeError`. */
export function setStyle(
  css: string,
  selector: string,
  media: string | undefined,
  declarations: Readonly<Record<string, string | null>>,
): string {
  const only = postcss.parse(`${selector}{}`)
  if (only.nodes.length !== 1 || only.first?.type !== 'rule' || only.first.nodes.length > 0) {
    throw new TreeError(`"${selector}" is not one selector.`)
  }
  if (media !== undefined && /[{};]/.test(media)) throw new TreeError(`"${media}" is not a media query.`)
  const root = postcss.parse(css)
  const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim()
  let container: Root | AtRule = root
  let atRule: AtRule | undefined
  if (media !== undefined) {
    const isRule = (node: ChildNode): boolean => node.type === 'rule' && normalize(node.selector) === normalize(selector)
    const blocks = root.nodes.filter((node): node is AtRule =>
      node.type === 'atrule' && node.name === 'media' && normalize(node.params) === normalize(media))
    // A new rule only wins over the one for every width if it goes after it.
    const plain = root.nodes.findLastIndex(isRule)
    atRule = blocks.find((block) => block.nodes?.some(isRule)) ?? blocks.findLast((block) => root.index(block) > plain)
    if (!atRule) {
      atRule = postcss.atRule({ name: 'media', params: normalize(media), nodes: [], raws: { before: '\n', between: ' ', after: '\n' } })
      const limit = widthLimit(media)
      // And before the ones for narrower screens, which have to win over it.
      const narrower = limit === undefined ? undefined : root.nodes.find((node, index) =>
        index > plain && node.type === 'atrule' && node.name === 'media' && (widthLimit(node.params) ?? Infinity) < limit)
      if (narrower) root.insertBefore(narrower, atRule)
      else append(root, atRule)
    }
    container = atRule
  }
  let rule = container.nodes?.findLast((node): node is Rule =>
    node.type === 'rule' && normalize(node.selector) === normalize(selector))

  let isNew = false
  for (const [property, value] of Object.entries(declarations)) {
    const existing = rule?.nodes.findLast((node) => node.type === 'decl' && node.prop === property)
    if (value === null) {
      if (!existing) throw new TreeError(`"${selector}" does not set "${property}".`)
      existing.remove()
      continue
    }
    const text = /^(.*?)\s*(!important)?$/s.exec(value.trim())!
    if (existing?.type === 'decl') {
      existing.value = text[1]!
      existing.important = text[2] !== undefined
    } else {
      if (!rule) {
        isNew = true
        const indent = atRule ? '\n  ' : '\n'
        rule = postcss.rule({ selector: normalize(selector), raws: { before: indent, between: ' ', semicolon: true, after: indent } })
        append(container, rule)
      }
      const declaration = postcss.decl({ prop: property, value: text[1]!, important: text[2] !== undefined })
      if (isNew) declaration.raws.before = `${rule.raws.after}  `
      rule.append(declaration)
    }
  }
  if (rule?.nodes.length === 0) rule.remove()
  if (atRule?.nodes?.length === 0) atRule.remove()

  const result = root.toString()
  // Values are printed as given: make sure that none of them closed the rule.
  checkDeclarations(result, declarations)
  return result === '' || result.endsWith('\n') ? result : `${result}\n`
}

function append(container: Container, node: Rule | AtRule): void {
  container.append(node)
  if (container.type === 'root' && container.nodes!.length === 1) node.raws.before = ''
}

function checkDeclarations(css: string, declarations: Readonly<Record<string, string | null>>): void {
  for (const [property, value] of Object.entries(declarations)) {
    if (value === null) continue
    const parsed = postcss.parse(`a{${property}:${value}}`)
    const rule = parsed.first
    const isOne = parsed.nodes.length === 1 && rule?.type === 'rule' && rule.nodes.length === 1
    const declaration = isOne ? rule.first : undefined
    if (declaration?.type !== 'decl' || declaration.prop !== property || value.trim() === '') {
      throw new TreeError(`"${property}: ${value}" is not one CSS declaration.`)
    }
  }
  postcss.parse(css)
}

function addProp(source: ComponentSource, operation: Extract<Operation, { op: 'addProp' }>): ComponentSource {
  const text = `${operation.name}${operation.optional ? '?' : ''}: ${operation.type}${
    operation.default === undefined ? '' : ` = ${typeof operation.default === 'string' ? `'${operation.default}'` : operation.default}`
  }`
  const [prop, ...rest] = parseProps(text)
  if (!prop || rest.length > 0) throw new TreeError(`"${text}" is not one prop.`)
  const result = { ...source, html: updateProps(source.html, (props) => [...props, prop]) }
  if (prop.optional || prop.default !== undefined) return result
  if (operation.fixture === undefined) {
    throw new TreeError(`"${prop.name}" is required: give "fixture", its value in the existing fixtures.`)
  }
  return {
    ...result,
    fixtures: updateFixtures(source.fixtures, (cases) =>
      Object.fromEntries(Object.entries(cases).map(([name, fixture]) => {
        if (!isRecord(fixture) || !isRecord(fixture.props) || Object.hasOwn(fixture.props, prop.name)) return [name, fixture]
        return [name, { ...fixture, props: { ...fixture.props, [prop.name]: operation.fixture } }]
      })),
    ),
  }
}

function addVariant(source: ComponentSource, operation: Extract<Operation, { op: 'addVariant' }>): ComponentSource {
  const { prop: name, value } = operation
  if (!isCamelCase(name)) throw new TreeError(`"${name}" must be camelCase.`)
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new TreeError(`"${value}" must be letters, digits, "-" or "_".`)
  let html = updateProps(source.html, (props) => {
    const existing = props.find((prop) => prop.name === name)
    if (!existing) {
      if (operation.default === undefined) throw new TreeError(`There is no prop "${name}": give "default" to create it.`)
      const type = { kind: 'union', values: [...new Set([operation.default, value])] } as const
      return [...props, { name, type, optional: false, default: operation.default }]
    }
    if (existing.type.kind !== 'union') throw new TreeError(`"${name}" is not a union of strings.`)
    if (existing.type.values.includes(value)) throw new TreeError(`"${name}" already has the value "${value}".`)
    const type = { kind: 'union', values: [...existing.type.values, value] } as const
    return props.map((prop) => (prop === existing ? { ...prop, type, ...(operation.default !== undefined && { default: operation.default }) } : prop))
  })

  const root = findRoot(parse(html))
  const isBound = (attribute: Attribute): boolean =>
    attribute.name.startsWith('data-') && attribute.value.kind === 'expression' &&
    !attribute.value.condition.negated && attribute.value.condition.path.join('.') === name
  let carrier = operation.node ? elementAt(root, operation.node) : findElement(root, (element) => element.attributes.some(isBound))
  if (!carrier) {
    carrier = root.children.find((node): node is ElementNode => node.type === 'element')
    if (!carrier) throw new TreeError('The component has no root element.')
  }
  let attributeName = carrier.attributes.find(isBound)?.name
  if (!attributeName) {
    attributeName = `data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`
    const path = operation.node ?? [indexedChildren(root).indexOf(carrier)]
    html = updateRoot(html, (current) => replaceAt(current, path, setAttribute(elementAt(current, path), attributeName!, `{${name}}`)))
  }
  if (!operation.declarations) return { ...source, html }
  const className = getAttribute(carrier, 'class')?.value
  const first = className?.kind === 'static' ? className.value.trim().split(/\s+/)[0] : ''
  const selector = `${first ? `.${first}` : carrier.name}[${attributeName}='${value}']`
  return { ...source, html, css: setStyle(source.css, selector, undefined, operation.declarations) }
}

function findElement(root: ElementNode, test: (element: ElementNode) => boolean): ElementNode | undefined {
  for (const child of root.children) {
    if (child.type !== 'element') continue
    const found = test(child) ? child : findElement(child, test)
    if (found) return found
  }
  return undefined
}

function updateProps(html: string, update: (props: readonly Prop[]) => readonly Prop[]): string {
  return updateRoot(html, (root) => {
    const value = getAttribute(root, 'props')?.value
    const props = update(parseProps(value?.kind === 'static' ? value.value : ''))
    return setAttribute(root, 'props', props.map(printProp).join('; '))
  })
}

function updateFixtures(source: string, update: (cases: Record<string, unknown>) => Record<string, unknown>): string {
  let cases: unknown
  try {
    cases = JSON.parse(source)
  } catch (error) {
    throw new TreeError(`The fixtures are not valid JSON: ${(error as Error).message}`)
  }
  if (!isRecord(cases)) throw new TreeError('The fixtures are not an object of named cases.')
  return printJson(update(cases))
}

function setType(source: string, name: string, members: Readonly<Record<string, string>>): string {
  const lines = Object.entries(members).map(([member, type]) => `  ${member}: ${type}\n`)
  const text = `export interface ${name} {\n${lines.join('')}}`
  if (interfaceSpans(text).size !== 1) throw new TreeError(`"${name}" is not one interface.`)
  const span = interfaceSpans(source).get(name)
  if (span) return source.slice(0, span.start) + text + source.slice(span.end)
  return `${source.trimEnd()}${source.trim() === '' ? '' : '\n\n'}${text}\n`
}

/** One line per node with its path, for tools and people that need to address nodes. */
export function outline(html: string): string {
  const root = findRoot(parse(html))
  const lines: string[] = []
  const visit = (node: Node, path: NodePath): void => {
    const text = node.type === 'element' ? serialize([{ ...node, children: [], rawClose: '' }]) : serialize([node])
    lines.push(`${'  '.repeat(path.length)}${printNodePath(path)}  ${text.replace(/\s+/g, ' ').trim()}`)
    if (node.type === 'element') indexedChildren(node).forEach((child, index) => visit(child, [...path, index]))
  }
  visit(root, [])
  return lines.join('\n')
}
