import type {
  CompiledProject, ComponentModel, ExportResult, Literal, ModelAttribute, ModelElement, ModelInstance, ModelNode,
  ResolvedCondition, Type,
} from '@onesight/core'
import {
  BOOLEAN_ATTRIBUTES, DEFAULT_SLOT, VOID_ELEMENTS, namedTypes, pascalCase, printAccess, printResolved, printRichText,
  printType, richTextOf, scopeAttribute, scopeCss, scopeValue, walkModel,
} from '@onesight/core'

const WIDTH = 100

/** Exports every component as an Astro component, which is HTML without JavaScript. */
export function exportAstro(project: CompiledProject): ExportResult {
  const files: Record<string, string> = { 'types.ts': project.types, 'tokens.css': project.tokens }
  const warnings: string[] = []
  for (const model of project.components.values()) {
    files[`${model.name}/${model.name}.astro`] = printComponent(model)
    files[`${model.name}/${model.name}.css`] =
      `/* Generated from ${model.name}.css. Do not edit. */\n${scopeCss(model.css, model.name, model.hasRichText)}`
    warnings.push(...warningsFor(model))
  }
  return { files, warnings }
}

/** What needs JavaScript in the page. */
function warningsFor(model: ComponentModel): string[] {
  const nodes = [...walkModel([model.root])]
  const events = [...model.events.keys()]
  const isLost = (node: ModelNode): boolean =>
    node.kind === 'element' && node.name === 'select' && node.attributes.some(({ name }) => name === 'value') &&
    [...walkModel(node.children)].some((child) =>
      child.kind === 'slot' || child.kind === 'instance' || (child.kind === 'element' && child.name === 'option' && !valueOf(child)))
  return [
    ...(events.length > 0 ? [`${model.name}: Astro has no events; ${events.map((event) => `"${event}"`).join(', ')} needs a script of the page.`] : []),
    ...(nodes.some(isLost) ? [`${model.name}: in Astro, the value of a <select> only chooses an <option> that is in the same component and has a value.`] : []),
  ]
}

function printComponent(model: ComponentModel): string {
  const nodes = [...walkModel([model.root])]
  const instances = [...new Set(nodes.flatMap((node) => (node.kind === 'instance' ? [node.component] : [])))].sort()
  const taken = new Set(['Props', 'Astro', 'Fragment', ...instances.map(pascalCase)])
  const alias = (type: string): string => (taken.has(type) ? `${type}Type` : type)

  const script = [`// Generated from ${model.name}.html. Do not edit.`]
  const types = namedTypes({ ...model, events: new Map() }).map((type) => (alias(type) === type ? type : `${type} as ${alias(type)}`))
  if (types.length > 0) script.push(`import type { ${types.join(', ')} } from '../types'`)
  for (const name of instances) script.push(`import ${pascalCase(name)} from '../${name}/${name}.astro'`)
  script.push(`import './${model.name}.css'`)
  if (model.props.length > 0) {
    const members = model.props.map(({ name, type, optional, default: value }) =>
      `  ${name}${optional || value !== undefined ? '?' : ''}: ${printTypeAs(type, alias)}`)
    const names = model.props.map((prop) => (prop.default === undefined ? prop.name : `${prop.name} = ${printLiteral(prop.default)}`))
    const oneLine = `{ ${names.join(', ')} }`
    const pattern = oneLine.length <= WIDTH - 24 ? oneLine : `{\n${names.map((name) => `  ${name},\n`).join('')}}`
    script.push('', `interface Props {\n${members.join('\n')}\n}`, '', `const ${pattern} = Astro.props`)
  }
  return `---\n${script.join('\n')}\n---\n\n${new Printer(model.name).element(model.root, 0)}\n`
}

class Printer {
  /** The value of the <select> around, as code. */
  private chosen: string | undefined

  constructor(private readonly component: string) {}

  private node(node: ModelNode, indent: number): string {
    switch (node.kind) {
      case 'text':
        return printText(node.value)
      case 'expression':
        return `{${printAccess(node.path)}}`
      case 'rich':
        throw new Error('A rich text is printed with its element.')
      case 'if':
        return `{${printResolved(node.condition)} ? ${this.value(node.children, indent)} : null}`
      case 'each': {
        const missing = node.list.optional.at(-1) ? '?.' : '.'
        return `{${printAccess(node.list)}${missing}map((${node.variable}) => ${this.value(node.children, indent)})}`
      }
      case 'slot':
        return this.block(`<slot${node.slot === DEFAULT_SLOT ? '' : ` name="${node.slot}"`}>`, node.children, '</slot>', indent)
      case 'instance':
        return this.instance(node, indent)
      case 'element':
        return this.element(node, indent)
    }
  }

  /** Nodes as one value of an expression. */
  private value(nodes: readonly ModelNode[], indent: number): string {
    const [only] = nodes
    const isAlone = nodes.length === 1 && (only?.kind === 'element' || only?.kind === 'instance')
    const code = isAlone ? this.node(only!, indent + 1) : this.block('<Fragment>', nodes, '</Fragment>', indent + 1)
    return code.includes('\n') ? `(\n${pad(indent + 1)}${code}\n${pad(indent)})` : code
  }

  element(node: ModelElement, indent: number): string {
    const attributes = [
      // The text of a <textarea> is its content, and a <select> has no value in HTML.
      ...node.attributes.filter(({ name }) => name !== 'value' || (node.name !== 'textarea' && node.name !== 'select')).map(printAttribute),
      `${scopeAttribute(this.component)}="${scopeValue(node)}"`,
    ]
    if (node.name === 'option' && this.chosen !== undefined && valueOf(node)) {
      attributes.push(`selected={String(${this.chosen}) === String(${printValue(valueOf(node)!)})}`)
    }
    const rich = richTextOf(node)
    if (rich) attributes.push(`set:html={${printRichText(rich)}}`)
    const open = `<${node.name}${this.attributes(attributes, indent)}`
    if (rich || VOID_ELEMENTS.has(node.name)) return `${open} />`
    if (node.name === 'textarea') {
      const value = valueOf(node)
      return `${open}>${value ? `{${printValue(value)}}` : ''}</textarea>`
    }
    const around = this.chosen
    if (node.name === 'select') this.chosen = valueOf(node) && printValue(valueOf(node)!)
    const code = this.block(`${open}>`, node.children, `</${node.name}>`, indent)
    this.chosen = around
    return code
  }

  private instance(node: ModelInstance, indent: number): string {
    const attributes = node.props.map(({ name, value }) => {
      if (value.kind === 'expression') return `${name}={${printResolved(value.condition)}}`
      return typeof value.value === 'string' ? printStatic(name, value.value) : `${name}={${value.value}}`
    })
    const name = pascalCase(node.component)
    const open = `<${name}${this.attributes(attributes, indent)}`
    if (node.fills.length === 0) return `${open} />`
    const fills = node.fills.map(({ slot, children }) =>
      this.block(slot === DEFAULT_SLOT ? '<Fragment>' : `<Fragment slot="${slot}">`, children, '</Fragment>', indent + 1))
    return `${open}>${fills.map((fill) => `\n${pad(indent + 1)}${fill}`).join('')}\n${pad(indent)}</${name}>`
  }

  /** Something with content. Spaces may reach the page, so line breaks go inside the tags. */
  private block(open: string, children: readonly ModelNode[], close: string, indent: number): string {
    if (children.length === 0) return `${open}${close}`
    const isInline = children.some(({ kind }) => kind === 'text' || kind === 'expression')
    const lines = children.map((child) => this.node(child, isInline ? indent : indent + 1))
    if (isInline) return `${open}${lines.join('')}${close}`
    const start = breakInside(open, indent + 1)
    return `${start}${lines.map((line, index) => breakInside(line, index === lines.length - 1 ? indent : indent + 1)).join('')}${close}`
  }

  private attributes(attributes: readonly string[], indent: number): string {
    if (attributes.length === 0) return ''
    const line = ` ${attributes.join(' ')}`
    if (line.length + indent * 2 <= WIDTH) return line
    return `${attributes.map((attribute) => `\n${pad(indent + 1)}${attribute}`).join('')}\n${pad(indent)}`
  }
}

/** Puts a line break where it is not content: before the end of the last tag, or inside the braces. */
function breakInside(code: string, indent: number): string {
  const end = code.endsWith('/>') ? 2 : 1
  return `${code.slice(0, -end).trimEnd()}\n${pad(indent)}${code.slice(-end)}`
}

const valueOf = (node: ModelElement): ModelAttribute['value'] | undefined => node.attributes.find(({ name }) => name === 'value')?.value

/** The value of a field, as code. */
function printValue(value: ModelAttribute['value']): string {
  return value.kind === 'static' ? JSON.stringify(value.value) : printResolved(value.condition)
}

function printAttribute({ name, value }: ModelAttribute): string {
  if (value.kind === 'static') return value.value === true ? name : printStatic(name, value.value)
  return `${name}={${printDynamic(name, value.condition)}}`
}

/** Boolean attributes that some version of Astro would write as "true". */
const UNKNOWN_TO_ASTRO = new Set(['hidden', 'inert', 'ismap', 'multiple'])

/** Versions of Astro disagree about booleans, but not about strings. */
function printDynamic(name: string, condition: ResolvedCondition): string {
  const code = printResolved(condition)
  if (BOOLEAN_ATTRIBUTES.has(name)) return UNKNOWN_TO_ASTRO.has(name) ? `${code} ? '' : undefined` : code
  if (condition.type.kind !== 'boolean') return code
  return condition.negated || !condition.optional.at(-1) ? `String(${code})` : `${code}?.toString()`
}

/** Entities are not read in the props of a component, so anything unusual goes in a string. */
function printStatic(name: string, value: string): string {
  return /["&{}\\\r\n\t\u00a0]/.test(value) ? `${name}={${JSON.stringify(value)}}` : `${name}="${value}"`
}

function printTypeAs(type: Type, alias: (name: string) => string): string {
  if (type.kind === 'array') return `${printTypeAs(type.of, alias)}[]`
  return type.kind === 'named' || type.kind === 'rich' ? alias(printType(type)) : printType(type)
}

function printLiteral(value: Literal): string {
  return typeof value === 'string' ? `'${value.replace(/[\\']/g, '\\$&')}'` : String(value)
}

/** Astro may drop spaces at the ends of a text, except those in an expression. */
function printText(value: string): string {
  if (/[{}\u00a0\r\n\t]/.test(value) || / {2}/.test(value)) return `{${JSON.stringify(value)}}`
  const [, start, text, end] = /^( ?)(.*?)( ?)$/s.exec(value)!
  const space = (part: string | undefined): string => (part ? `{' '}` : '')
  return `${space(start)}${text!.replace(/&/g, '&amp;').replace(/</g, '&lt;')}${space(end)}`
}

function pad(indent: number): string {
  return '  '.repeat(indent)
}
