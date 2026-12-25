import type { ProjectContent } from './content.js'
import { ContentError, hasContent, resolveContent } from './content.js'
import type { Attribute, ElementNode, Node, Span } from './ast.js'
import { getAttribute, isBlank } from './ast.js'
import { checkCss } from './css.js'
import type { Diagnostic } from './diagnostics.js'
import { FormatError } from './diagnostics.js'
import type { Condition, Path } from './expression.js'
import { parseHandler, printCondition, printPath } from './expression.js'
import { parse } from './parser.js'
import type { RichKind } from './rich-text.js'
import { BLOCK_HOLDERS, richTextProblem } from './rich-text.js'
import { DEFAULT_SLOT, meaningOf, staticValue } from './semantics.js'
import type { Member, Members, Prop, Type, TypeTable } from './types.js'
import {
  BOOLEAN, STRING, isAssignable, isRecord, matchesType, parseProps, parseTypes, printType, resolvePath, unknownType,
} from './types.js'

export interface ComponentSource {
  readonly html: string
  readonly css: string
  /** Text of the fixtures JSON. */
  readonly fixtures: string
}

export interface ProjectSource {
  /** Text of `types.ts`. */
  readonly types: string
  /** Text of `tokens.css`. */
  readonly tokens: string
  readonly components: Readonly<Record<string, ComponentSource>>
  /** What `$content` in the fixtures refers to. */
  readonly content?: ProjectContent | undefined
}

export interface ProjectDiagnostic extends Diagnostic {
  readonly file: string
}

/** What other components can see. */
export interface Signature {
  readonly name: string
  readonly props: ReadonlyMap<string, Prop>
  readonly slots: ReadonlySet<string>
  /** Type of the argument of each event, or `undefined` when it has none. */
  readonly events: ReadonlyMap<string, Member | undefined>
}

export interface ProjectAnalysis {
  readonly diagnostics: readonly ProjectDiagnostic[]
  readonly types: TypeTable
  /** Components whose syntax and props could be read. */
  readonly signatures: ReadonlyMap<string, Signature>
}

export const COMPONENT_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/

export const BOOLEAN_ATTRIBUTES: ReadonlySet<string> = new Set([
  'allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'controls', 'default', 'defer', 'disabled',
  'formnovalidate', 'hidden', 'inert', 'ismap', 'itemscope', 'loop', 'multiple', 'muted', 'nomodule', 'novalidate',
  'open', 'playsinline', 'readonly', 'required', 'reversed', 'selected',
])

const TEMPLATE_ATTRIBUTES: ReadonlySet<string> = new Set(['component', 'props', 'if', 'each', 'key', 'slot'])

/** Names that a framework or JavaScript keeps for itself. */
const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'children', 'class', 'key', 'ref', 'style',
  'arguments', 'await', 'break', 'case', 'catch', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else',
  'enum', 'eval', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'implements', 'import', 'in',
  'instanceof', 'interface', 'let', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'static',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
])

/** Checks every component against the format, the shared types and each other. */
export function validateProject(project: ProjectSource): ProjectAnalysis {
  const diagnostics: ProjectDiagnostic[] = []
  const signatures = new Map<string, Signature>()
  const state = new Map<string, 'visiting' | 'done'>()
  let types: TypeTable = new Map()
  try {
    types = parseTypes(project.types)
  } catch (error) {
    diagnostics.push({ ...diagnosticOf(error), file: 'types.ts' })
    return { diagnostics, types, signatures }
  }
  reportCss('tokens.css', project.tokens)

  const lookup: Lookup = (name) => {
    if (!Object.hasOwn(project.components, name)) return 'unknown'
    if (state.get(name) === 'visiting') return 'cycle'
    if (!state.has(name)) visit(name)
    return signatures.get(name) ?? 'invalid'
  }
  const visit = (name: string): void => {
    state.set(name, 'visiting')
    const { html, css, fixtures } = project.components[name]!
    const { signature, diagnostics: found } = validateComponent(name, html, types, lookup)
    diagnostics.push(...found.map((diagnostic) => ({ ...diagnostic, file: `${name}/${name}.html` })))
    reportCss(`${name}/${name}.css`, css)
    if (signature) {
      signatures.set(name, signature)
      const problems = validateFixtures(fixtures, signature, types, project.content)
      diagnostics.push(...problems.map((diagnostic) => ({ ...diagnostic, file: `${name}/${name}.fixtures.json` })))
    }
    state.set(name, 'done')
  }
  for (const name of Object.keys(project.components)) if (!state.has(name)) visit(name)
  return { diagnostics, types, signatures }

  function reportCss(file: string, css: string): void {
    try {
      checkCss(css)
    } catch (error) {
      diagnostics.push({ ...diagnosticOf(error), file })
    }
  }
}

type Lookup = (name: string) => Signature | 'unknown' | 'cycle' | 'invalid'

interface Context {
  readonly scope: Members
  readonly insideEach: boolean
  readonly insideDrawing?: boolean
}

function validateComponent(
  name: string,
  html: string,
  types: TypeTable,
  lookup: Lookup,
): { signature?: Signature; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = []
  const report = (code: string, message: string, span?: Span): void => {
    diagnostics.push(span ? { code, message, span } : { code, message })
  }
  /** Runs a check that reports by throwing. */
  const attempt = <T>(check: () => T): T | undefined => {
    try {
      return check()
    } catch (error) {
      diagnostics.push(diagnosticOf(error))
      return undefined
    }
  }

  const nodes = attempt(() => parse(html))
  if (!nodes) return { diagnostics }
  const content = nodes.filter((node) => !isBlank(node))
  const root = content[0]
  if (content.length !== 1 || root?.type !== 'element' || root.name !== 'template' || !getAttribute(root, 'component')) {
    report('invalid-document', 'A file holds exactly one <template component="…">.', content[1]?.span ?? root?.span)
    return { diagnostics }
  }

  const props = attempt(() => {
    meaningOf(root)
    const nameAttribute = getAttribute(root, 'component')!
    const declared = staticValue(nameAttribute)
    if (!COMPONENT_NAME.test(declared)) {
      report('invalid-component-name', `"${declared}" must be kebab-case with a hyphen.`, nameAttribute.span)
    } else if (declared !== name) {
      report('component-name-mismatch', `The component is "${declared}" but its file is "${name}".`, nameAttribute.span)
    }
    const propsAttribute = getAttribute(root, 'props')
    if (!propsAttribute) return []
    const value = staticValue(propsAttribute)
    try {
      return parseProps(value)
    } catch (error) {
      const { code, message } = diagnosticOf(error)
      throw new FormatError(code, message, propsAttribute.span)
    }
  })
  if (!props) return { diagnostics }

  const signature = {
    name,
    props: new Map(props.map((prop) => [prop.name, prop])),
    slots: new Set<string>(),
    events: new Map<string, Member | undefined>(),
  }
  for (const prop of props) {
    const span = getAttribute(root, 'props')?.span
    const unknown = unknownType(prop.type, types)
    if (unknown) report('unknown-type', `Prop "${prop.name}" uses "${unknown}", which types.ts does not declare.`, span)
    if (RESERVED_NAMES.has(prop.name)) report('reserved-name', `"${prop.name}" cannot be a prop name.`, span)
  }

  const rootContent = root.children.filter((node) => !isBlank(node))
  const rootElement = rootContent[0]
  if (
    rootContent.length !== 1 || rootElement?.type !== 'element' ||
    rootElement.name === 'template' || rootElement.name === 'slot' || rootElement.name.includes('-')
  ) {
    report('invalid-root', 'A component has exactly one root, and it is an HTML element.', rootContent[1]?.span ?? rootElement?.span ?? root.span)
  }

  // A prop with a default is never missing inside the component.
  const scope: Members = new Map(props.map(({ name, type, optional }) => [name, { type, optional }]))
  visitAll(root.children, { scope, insideEach: false })

  for (const slot of signature.slots) {
    if (signature.props.has(slot)) report('name-collision', `"${slot}" is both a prop and a slot.`, root.span)
  }
  for (const event of signature.events.keys()) {
    const handler = `on${event[0]!.toUpperCase()}${event.slice(1)}`
    if (signature.props.has(handler) || signature.slots.has(handler)) {
      report('name-collision', `"${handler}" collides with the handler of the event "${event}".`, root.span)
    }
  }
  return { signature, diagnostics }

  function visitAll(children: readonly Node[], context: Context): void {
    for (const node of children) visit(node, context)
  }

  function visit(node: Node, context: Context): void {
    if (node.type === 'expression') {
      const type = typeOfCondition(node.condition, context, node.span)?.type
      if (type?.kind === 'rich') {
        report('misplaced-rich-text', `{${printCondition(node.condition)}} has markup, so it must be the only content of an HTML element.`, node.span)
      } else if (type && !isPrintable(type)) {
        report('invalid-text', `{${printCondition(node.condition)}} is ${describe(type)}; text prints strings and numbers.`, node.span)
      }
    }
    if (node.type !== 'element') return
    const meaning = attempt(() => meaningOf(node))
    switch (meaning?.kind) {
      case undefined:
        return
      case 'component':
        report('invalid-template', 'A component cannot be declared inside another.', node.span)
        return
      case 'fill':
        report('misplaced-fill', '<template slot> must be a direct child of a component instance.', node.span)
        return
      case 'if':
        typeOfCondition(meaning.condition, context, node.span)
        return visitAll(node.children, context)
      case 'each': {
        const { variable, path } = meaning.loop
        const list = typeOfPath(path, context, node.span)
        if (list && list.type.kind !== 'array') {
          report('invalid-list', `"${printPath(path)}" is ${describe(list.type)}, not a list.`, node.span)
        }
        if (context.scope.has(variable)) report('shadowed-name', `"${variable}" is already in scope.`, node.span)
        if (RESERVED_NAMES.has(variable) || /^on[A-Z]/.test(variable)) report('reserved-name', `"${variable}" cannot be a loop variable.`, node.span)
        // Without the item type every use of the variable would be a false error.
        if (list?.type.kind !== 'array') return
        const item: Member = { type: list.type.of, optional: false }
        const inner: Context = { ...context, scope: new Map(context.scope).set(variable, item), insideEach: true }
        const key = typeOfPath(meaning.key, inner, node.span)
        if (key && (key.optional || !isPrintable(key.type))) {
          report('invalid-key', 'A key must be a string or number that is always present.', node.span)
        }
        return visitAll(node.children, inner)
      }
      case 'slot':
        if (context.insideEach) report('slot-in-list', 'A slot cannot be inside a list.', node.span)
        if (signature.slots.has(meaning.slot)) report('duplicate-slot', `Slot "${meaning.slot}" is repeated.`, node.span)
        signature.slots.add(meaning.slot)
        return visitAll(node.children, context)
      case 'instance':
        return visitInstance(node, context)
      case 'element': {
        if (node.name === 'textarea' && node.children.length > 0) {
          report('textarea-content', 'Set the text of a <textarea> with its value attribute.', node.span)
        }
        for (const attribute of node.attributes) attempt(() => checkAttribute(node, attribute, context))
        const isDrawing = context.insideDrawing || node.name === 'svg' || node.name === 'math'
        const rich = isDrawing || node.name === 'pre' ? undefined : richKindIn(node, context)
        if (rich === 'blocks' && !BLOCK_HOLDERS.has(node.name)) {
          report('misplaced-rich-text', `A <${node.name}> cannot hold paragraphs or lists. Put the RichBlocks in a <div>.`, node.span)
        }
        if (rich) return
        return visitAll(node.children, isDrawing ? { ...context, insideDrawing: true } : context)
      }
    }
  }

  /** The kind of rich text that an element holds, if it is all that it holds. */
  function richKindIn({ children }: ElementNode, { scope }: Context): RichKind | undefined {
    const [only, ...rest] = children.filter((node) => !isBlank(node))
    if (only?.type !== 'expression' || only.condition.negated || rest.length > 0) return undefined
    const type = resolvePath(only.condition.path, scope, types)?.type
    return type?.kind === 'rich' ? type.holds : undefined
  }

  function checkAttribute(element: ElementNode, attribute: Attribute, context: Context): void {
    const { name, value, span } = attribute
    if (name.startsWith('on-')) return checkHandler(attribute, context, name.slice(3), elementEvent(element))
    if (/^on/i.test(name)) return report('native-handler', `Write events as on-<event>, not "${name}".`, span)
    if (name.toLowerCase() === 'style') return report('inline-style', 'Styles belong in the component CSS.', span)
    if (TEMPLATE_ATTRIBUTES.has(name)) {
      return report('unexpected-attribute', `"${name}" is only allowed on <template>.`, span)
    }
    if (name === 'ref' || name.startsWith('v-') || name.startsWith('data-c-')) {
      return report('reserved-name', `"${name}" is reserved for the frameworks or for scoped styles.`, span)
    }
    const isBoolean = BOOLEAN_ATTRIBUTES.has(name)
    if (value.kind !== 'expression') {
      if (isBoolean && value.kind === 'static' && value.value !== '' && value.value !== name) {
        report('invalid-attribute', `"${name}" is a boolean attribute: write it without a value, or leave it out.`, span)
      }
      return
    }
    const type = typeOfCondition(value.condition, context, span)?.type
    if (!type) return
    const isData = /^(?:data|aria)-/.test(name)
    const valid = isBoolean ? type.kind === 'boolean' : isPrintable(type) || (isData && type.kind === 'boolean')
    if (!valid) report('invalid-attribute', `"${name}" cannot take ${describe(type)}.`, span)
  }

  type EventValues = { readonly value?: Member | undefined; readonly checked?: Member | undefined }

  function checkHandler(attribute: Attribute, context: Context, source: string, values: EventValues): void {
    if (source === '') return report('invalid-handler', 'The event name is missing.', attribute.span)
    const handler = parseHandler(staticValue(attribute))
    if (!handler) {
      return report('invalid-handler', `"${attribute.name}" must be event(), event(path), event($value) or event($checked).`, attribute.span)
    }
    let argument: Member | undefined
    if (handler.argument?.kind === 'path') {
      argument = typeOfPath(handler.argument.path, context, attribute.span)
      if (!argument) return
    } else if (handler.argument) {
      argument = values[handler.argument.kind]
      if (!argument) {
        return report('invalid-event-value', `$${handler.argument.kind} is not available in "${attribute.name}" here.`, attribute.span)
      }
    }
    if (!signature.events.has(handler.event)) {
      signature.events.set(handler.event, argument)
    } else if (!sameMember(signature.events.get(handler.event), argument)) {
      report('event-mismatch', `"${handler.event}" is emitted with different arguments.`, attribute.span)
    }
  }

  function visitInstance(node: ElementNode, context: Context): void {
    const found = lookup(node.name)
    if (found === 'unknown') report('unknown-component', `There is no component "${node.name}".`, node.span)
    if (found === 'cycle') report('component-cycle', `"${node.name}" ends up containing itself.`, node.span)
    const target = typeof found === 'string' ? undefined : found

    for (const attribute of node.attributes) {
      attempt(() => {
        if (attribute.name.startsWith('on-')) {
          const event = attribute.name.slice(3)
          if (target && !target.events.has(event)) {
            return report('unknown-event', `"${node.name}" does not emit "${event}".`, attribute.span)
          }
          // The arguments of a component that could not be read are unknown.
          if (target) checkHandler(attribute, context, event, { value: target.events.get(event) })
        } else {
          checkInstanceProp(node, attribute, context, target)
        }
      })
    }
    for (const prop of target?.props.values() ?? []) {
      if (!prop.optional && prop.default === undefined && !getAttribute(node, prop.name)) {
        report('missing-prop', `"${node.name}" needs the prop "${prop.name}".`, node.span)
      }
    }

    const filled = new Set<string>()
    for (const child of node.children) {
      const isFill = child.type === 'element' && child.name === 'template' && getAttribute(child, 'slot')
      if (!isFill) {
        if (target && !target.slots.has(DEFAULT_SLOT) && !filled.has(DEFAULT_SLOT) && !isBlank(child)) {
          report('unknown-slot', `"${node.name}" has no default slot.`, child.span)
          filled.add(DEFAULT_SLOT)
        }
        visit(child, context)
        continue
      }
      const meaning = attempt(() => meaningOf(child))
      if (meaning?.kind !== 'fill') continue
      if (target && !target.slots.has(meaning.slot)) {
        report('unknown-slot', `"${node.name}" has no slot "${meaning.slot}".`, child.span)
      }
      if (filled.has(meaning.slot)) report('duplicate-fill', `Slot "${meaning.slot}" is filled twice.`, child.span)
      filled.add(meaning.slot)
      visitAll(child.children, context)
    }
  }

  function checkInstanceProp(node: ElementNode, attribute: Attribute, context: Context, target: Signature | undefined): void {
    const { name, value, span } = attribute
    const given = value.kind === 'expression' ? typeOfCondition(value.condition, context, span) : undefined
    if (!target) return
    const prop = target.props.get(name)
    if (!prop) return report('unknown-prop', `"${node.name}" has no prop "${name}".`, span)
    if (value.kind === 'expression') {
      if (!given) return
      if (!isAssignable(given.type, prop.type)) {
        report('invalid-prop', `"${name}" is ${printType(prop.type)} and cannot take ${describe(given.type)}.`, span)
      } else if (given.optional && !prop.optional && prop.default === undefined) {
        report('invalid-prop', `"${name}" is required, but the value may be missing.`, span)
      }
    } else if (!acceptsText(prop.type, value.kind === 'bare' ? undefined : value.value)) {
      report('invalid-prop', `"${name}" is ${printType(prop.type)}.`, span)
    }
  }

  function typeOfCondition(condition: Condition, context: Context, span: Span | undefined): Member | undefined {
    const found = typeOfPath(condition.path, context, span)
    return found && condition.negated ? { type: BOOLEAN, optional: false } : found
  }

  function typeOfPath(path: Path, context: Context, span: Span | undefined): Member | undefined {
    const found = resolvePath(path, context.scope, types)
    // An undeclared type was already reported on its prop.
    const start = context.scope.get(path[0])
    if (!found && !(start && unknownType(start.type, types))) {
      report('unknown-path', `"${printPath(path)}" does not exist here.`, span)
    }
    return found
  }
}

function elementEvent(element: ElementNode): { value?: Member; checked?: Member } {
  const hasValue = ['input', 'textarea', 'select'].includes(element.name)
  return {
    ...(hasValue && { value: { type: STRING, optional: false } }),
    ...(element.name === 'input' && { checked: { type: BOOLEAN, optional: false } }),
  }
}

/** Whether text written in an attribute (`undefined` when bare) is a value of the type. */
function acceptsText(type: Type, text: string | undefined): boolean {
  if (text === undefined) return type.kind === 'boolean'
  switch (type.kind) {
    case 'string':
      return true
    case 'number':
      return /^-?[0-9]+(?:\.[0-9]+)?$/.test(text)
    case 'boolean':
      return text === 'true' || text === 'false'
    case 'union':
      return type.values.includes(text)
    case 'rich':
      return richTextProblem(text, type.holds) === undefined
    default:
      return false
  }
}

function validateFixtures(
  source: string, signature: Signature, types: TypeTable, content: ProjectContent | undefined,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const report = (message: string): void => void diagnostics.push({ code: 'invalid-fixture', message })
  let cases: unknown
  try {
    cases = JSON.parse(source)
  } catch (error) {
    report(`Not valid JSON: ${(error as Error).message}`)
    return diagnostics
  }
  if (!isRecord(cases) || !Object.hasOwn(cases, 'default')) {
    report('Fixtures are an object of named cases, and "default" is required.')
    return diagnostics
  }

  for (const [name, fixture] of Object.entries(cases)) {
    if (!isRecord(fixture) || !isRecord(fixture.props) || !(fixture.slots === undefined || isRecord(fixture.slots))) {
      report(`"${name}" needs a "props" object and may have a "slots" object.`)
      continue
    }
    const extra = Object.keys(fixture).find((key) => key !== 'props' && key !== 'slots')
    if (extra) report(`"${name}" has an unknown key "${extra}".`)
    for (const prop of signature.props.values()) {
      if (!Object.hasOwn(fixture.props, prop.name)) {
        if (!prop.optional && prop.default === undefined) report(`"${name}" is missing the prop "${prop.name}".`)
      } else if (!unknownType(prop.type, types)) {
        reportValue(name, prop, fixture.props[prop.name])
      }
    }
    for (const key of Object.keys(fixture.props)) {
      if (!signature.props.has(key)) report(`"${name}" sets "${key}", which is not a prop.`)
    }
    for (const [slot, content] of Object.entries(fixture.slots ?? {})) {
      if (!signature.slots.has(slot)) report(`"${name}" fills "${slot}", which is not a slot.`)
      const problem = typeof content === 'string' ? staticHtmlProblem(content) : 'it is not a string'
      if (problem) report(`"${name}": the content of slot "${slot}" is not static HTML: ${problem}`)
    }
  }
  return diagnostics

  /** A text must be right in every language, not only in the one on screen. */
  function reportValue(name: string, prop: Prop, value: unknown): void {
    const languages = hasContent(value) ? content?.languages ?? [] : []
    const problems = new Map<string, string[]>()
    for (const language of languages.length > 0 ? languages : [undefined]) {
      const problem = valueProblem(prop, value, language)
      if (problem) problems.set(problem, [...(problems.get(problem) ?? []), ...(language === undefined ? [] : [language])])
    }
    for (const [problem, found] of problems) {
      report(`"${name}": the prop "${prop.name}" ${problem}${found.length < languages.length ? ` (${found.join(', ')})` : ''}`)
    }
  }

  function valueProblem(prop: Prop, value: unknown, language: string | undefined): string | undefined {
    try {
      const resolved = resolveContent(value, content, language)
      const markup = prop.type.kind === 'rich' && typeof resolved === 'string' ? richTextProblem(resolved, prop.type.holds) : undefined
      if (markup) return `is not a valid ${printType(prop.type)}. ${markup}`
      return matchesType(resolved, prop.type, types) ? undefined : `is not a valid ${printType(prop.type)}.`
    } catch (error) {
      if (error instanceof ContentError) return `has no value. ${error.message}`
      throw error
    }
  }
}

function staticHtmlProblem(html: string): string | undefined {
  try {
    return findDynamic(parse(html))
  } catch (error) {
    return diagnosticOf(error).message
  }
}

function findDynamic(nodes: readonly Node[]): string | undefined {
  for (const node of nodes) {
    if (node.type === 'expression') return `it contains {${printCondition(node.condition)}}.`
    if (node.type !== 'element') continue
    if (node.name === 'template' || node.name === 'slot' || node.name.includes('-')) return `it contains <${node.name}>.`
    const dynamic = node.attributes.find(({ name, value }) => value.kind === 'expression' || /^on/i.test(name))
    if (dynamic) return `it contains the attribute "${dynamic.name}".`
    const inner = findDynamic(node.children)
    if (inner) return inner
  }
  return undefined
}

function isPrintable(type: Type): boolean {
  return type.kind === 'string' || type.kind === 'number' || type.kind === 'union'
}

function sameMember(a: Member | undefined, b: Member | undefined): boolean {
  if (!a || !b) return a === b
  return a.optional === b.optional && isAssignable(a.type, b.type) && isAssignable(b.type, a.type)
}

function describe(type: Type): string {
  return `a value of type ${printType(type)}`
}

function diagnosticOf(error: unknown): Diagnostic {
  if (error instanceof FormatError) return error.diagnostic
  throw error
}
