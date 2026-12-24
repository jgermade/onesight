import type {
  CompiledProject, ComponentModel, ExportResult, Literal, ModelAttribute, ModelElement, ModelHandler, ModelInstance,
  ModelNode, Type,
} from '@onesight/core'
import {
  DEFAULT_SLOT, VOID_ELEMENTS, namedTypes, pascalCase, printAccess, printResolved, printType, scopeAttribute, scopeCss,
  printRichText, richTextOf, scopeValue, walkModel,
} from '@onesight/core'
import { NUMERIC_ATTRIBUTES, attributeName, eventName, handlerName } from './names.js'

const WIDTH = 100

/** Exports every component as a React function component in TypeScript. */
export function exportReact(project: CompiledProject): ExportResult {
  const files: Record<string, string> = { 'types.ts': project.types, 'tokens.css': project.tokens }
  const warnings: string[] = []
  for (const model of project.components.values()) {
    const printer = new Printer(model.name)
    files[`${model.name}/${model.name}.tsx`] = printComponent(model, printer)
    files[`${model.name}/${model.name}.css`] = `/* Generated from ${model.name}.css. Do not edit. */\n${scopeCss(model.css, model.name, model.hasRichText)}`
    warnings.push(...printer.warnings)
  }
  return { files, warnings }
}

function printComponent(model: ComponentModel, printer: Printer): string {
  const name = pascalCase(model.name)
  const nodes = [...walkModel([model.root])]
  const instances = [...new Set(nodes.flatMap((node) => (node.kind === 'instance' ? [node.component] : [])))].sort()
  const taken = new Set([name, `${name}Props`, 'Fragment', 'ReactNode', ...instances.map(pascalCase)])
  const alias = (type: string): string => (taken.has(type) ? `${type}Type` : type)
  const body = printer.element(model.root, 2)

  const members: string[] = []
  const parameters: string[] = []
  for (const prop of model.props) {
    const optional = prop.optional || prop.default !== undefined
    members.push(`  ${prop.name}${optional ? '?' : ''}: ${printTypeAs(prop.type, alias)}`)
    parameters.push(prop.default === undefined ? prop.name : `${prop.name} = ${printLiteral(prop.default)}`)
  }
  for (const slot of model.slots) {
    members.push(`  ${slotProp(slot)}?: ReactNode`)
    parameters.push(slotProp(slot))
  }
  for (const [event, argument] of model.events) {
    const value = argument ? `value: ${printTypeAs(argument.type, alias)}${argument.optional ? ' | undefined' : ''}` : ''
    members.push(`  ${handlerName(event)}?: (${value}) => void`)
    parameters.push(handlerName(event))
  }

  const imports: string[] = []
  const fromReact = [...(printer.usesFragment ? ['Fragment'] : []), ...(model.slots.length > 0 ? ['type ReactNode'] : [])]
  if (fromReact.length > 0) {
    imports.push(
      printer.usesFragment ? `import { ${fromReact.join(', ')} } from 'react'` : `import type { ReactNode } from 'react'`,
    )
  }
  const types = namedTypes(model).map((type) => (alias(type) === type ? type : `${type} as ${alias(type)}`))
  if (types.length > 0) imports.push(`import type { ${types.join(', ')} } from '../types'`)
  for (const instance of instances) imports.push(`import { ${pascalCase(instance)} } from '../${instance}/${instance}'`)
  imports.push(`import './${model.name}.css'`)

  const oneLine = `{ ${parameters.join(', ')} }`
  const pattern = oneLine.length <= WIDTH - 40 ? oneLine : `{\n${parameters.map((parameter) => `  ${parameter},\n`).join('')}}`
  const signature = parameters.length > 0 ? `${pattern}: ${name}Props` : ''
  const parts = [
    `// Generated from ${model.name}.html. Do not edit.\n${imports.join('\n')}`,
    ...(members.length > 0 ? [`export interface ${name}Props {\n${members.join('\n')}\n}`] : []),
    `export function ${name}(${signature}) {\n  return (\n    ${body}\n  )\n}`,
  ]
  return `${parts.join('\n\n')}\n`
}

class Printer {
  readonly warnings: string[] = []
  usesFragment = false

  constructor(private readonly component: string) {}

  element(node: ModelElement, indent: number, extra: readonly string[] = [], inline = false): string {
    const attributes = [
      ...extra,
      ...node.attributes.map((attribute) => this.attribute(node, attribute)),
      ...node.handlers.flatMap((handler) => this.domHandler(node, handler)),
      ...this.missingHandler(node),
      `${scopeAttribute(this.component)}="${scopeValue(node)}"`,
    ]
    const rich = richTextOf(node)
    if (rich) attributes.push(`dangerouslySetInnerHTML={{ __html: ${printRichText(rich)} }}`)
    const close = VOID_ELEMENTS.has(node.name) || node.children.length === 0 || rich !== undefined
    return this.tag(node.name, attributes, close ? undefined : node.children, indent, inline || node.name === 'pre')
  }

  /** A node as a child of a JSX element. */
  private child(node: ModelNode, indent: number, inline: boolean): string {
    switch (node.kind) {
      case 'text':
        // JSX trims line breaks and decodes entities, so anything unusual goes in a string.
        return /[{}<>&\r\n\t\u00a0]/.test(node.value) ? `{${JSON.stringify(node.value)}}` : node.value
      case 'element':
        return this.element(node, indent, [], inline)
      case 'instance':
        return this.instance(node, indent, [], inline)
      case 'rich':
        throw new Error('A rich text is printed with its element.')
      default:
        return `{${this.expression(node, indent, inline)}}`
    }
  }

  /** A node as a JavaScript expression. */
  private expression(node: Exclude<ModelNode, { kind: 'text' | 'element' | 'instance' | 'rich' }>, indent: number, inline: boolean): string {
    switch (node.kind) {
      case 'expression':
        return printAccess(node.path)
      case 'if': {
        const content = this.wrap(this.value(node.children, indent + 1, inline), indent)
        return `${printResolved(node.condition)} ? ${content} : null`
      }
      case 'each': {
        const missing = node.list.optional.at(-1) ? '?.' : '.'
        const key = `key={${printAccess(node.key)}}`
        const content = this.wrap(this.value(node.children, indent + 1, inline, key), indent)
        return `${printAccess(node.list)}${missing}map((${node.variable}) => ${content})`
      }
      case 'slot': {
        const name = slotProp(node.slot)
        return node.children.length === 0 ? name : `${name} ?? ${this.wrap(this.value(node.children, indent + 1, inline), indent)}`
      }
    }
  }

  /** Nodes as one JSX value that is never null, so a filled slot never shows its fallback. */
  private value(nodes: readonly ModelNode[], indent: number, inline: boolean, key?: string): string {
    const only = nodes[0]
    const extra = key ? [key] : []
    if (nodes.length === 1 && only?.kind === 'element') return this.element(only, indent, extra, inline)
    if (nodes.length === 1 && only?.kind === 'instance') return this.instance(only, indent, extra, inline)
    if (key) this.usesFragment = true
    return this.tag(key ? 'Fragment' : '', extra, nodes, indent, inline)
  }

  private wrap(jsx: string, indent: number): string {
    return jsx.includes('\n') ? `(\n${pad(indent + 1)}${jsx}\n${pad(indent)})` : jsx
  }

  private instance(node: ModelInstance, indent: number, extra: readonly string[], inline: boolean): string {
    const attributes = [...extra]
    for (const { name, value } of node.props) {
      if (value.kind === 'expression') attributes.push(`${name}={${printResolved(value.condition)}}`)
      else attributes.push(typeof value.value === 'string' ? `${name}=${printString(value.value)}` : `${name}={${value.value}}`)
    }
    for (const { on, emit, argument } of node.handlers) {
      const value = !argument ? '' : argument.kind === 'path' ? printAccess(argument.path) : '$value'
      const parameter = argument && argument.kind !== 'path' ? '$value' : ''
      attributes.push(`${handlerName(on)}={(${parameter}) => ${handlerName(emit)}?.(${value})}`)
    }
    let children: readonly ModelNode[] | undefined
    for (const fill of node.fills) {
      if (fill.slot === DEFAULT_SLOT) children = fill.children
      else attributes.push(`${fill.slot}={${this.wrap(this.value(fill.children, indent + 2, inline), indent + 1)}}`)
    }
    const only = children?.[0]
    const isDynamic = only?.kind === 'expression' || only?.kind === 'if' || only?.kind === 'each' || only?.kind === 'slot'
    if (children?.length === 1 && isDynamic) {
      const content = this.value(children, indent + 1, inline)
      const open = `<${pascalCase(node.component)}${this.attributes(attributes, indent)}>`
      return `${open}${inline ? content : `\n${pad(indent + 1)}${content}\n${pad(indent)}`}</${pascalCase(node.component)}>`
    }
    return this.tag(pascalCase(node.component), attributes, children, indent, inline)
  }

  private tag(name: string, attributes: readonly string[], children: readonly ModelNode[] | undefined, indent: number, inline: boolean): string {
    const start = `<${name}${this.attributes(attributes, indent)}`
    if (!children) return start.endsWith('\n' + pad(indent)) ? `${start}/>` : `${start} />`
    // Line breaks between tags are not rendered; next to text they could be.
    const isBlock = !inline && children.length > 0 && children.every((child) => child.kind !== 'text' && child.kind !== 'expression')
    if (!isBlock) return `${start}>${children.map((child) => this.child(child, indent, true)).join('')}</${name}>`
    const lines = children.map((child) => `\n${pad(indent + 1)}${this.child(child, indent + 1, false)}`)
    return `${start}>${lines.join('')}\n${pad(indent)}</${name}>`
  }

  private attributes(attributes: readonly string[], indent: number): string {
    if (attributes.length === 0) return ''
    const line = ` ${attributes.join(' ')}`
    if (!line.includes('\n') && line.length + indent * 2 <= WIDTH) return line
    return `${attributes.map((attribute) => `\n${pad(indent + 1)}${attribute}`).join('')}\n${pad(indent)}`
  }

  private attribute(element: ModelElement, { name, value }: ModelAttribute): string {
    let reactName = attributeName(name)
    if (value.kind === 'expression') return `${reactName}={${printResolved(value.condition)}}`
    // A static value or state is only the initial one.
    if (name === 'checked' && element.name === 'input') reactName = 'defaultChecked'
    if (name === 'value' && isTextField(element)) reactName = 'defaultValue'
    if (value.value === true) return reactName
    const text = value.value as string
    if (NUMERIC_ATTRIBUTES.has(name) && /^-?[0-9]+(?:\.[0-9]+)?$/.test(text)) return `${reactName}={${text}}`
    return `${reactName}=${printString(text)}`
  }

  private domHandler(element: ModelElement, { on, emit, argument }: ModelHandler): string[] {
    const reactName = eventName(on)
    if (!reactName) {
      this.warnings.push(`${this.component}: React has no "${on}" event; "${emit}" is never called from <${element.name}>.`)
      return []
    }
    if (on === 'change' && isTextField(element)) {
      this.warnings.push(`${this.component}: React fires "change" on <${element.name}> with every keystroke; "${emit}" is called more often.`)
    }
    const usesEvent = on === 'submit' || (argument && argument.kind !== 'path')
    const value = !argument ? '' : argument.kind === 'path' ? printAccess(argument.path) : `$event.currentTarget.${argument.kind}`
    const call = `${handlerName(emit)}?.(${value})`
    const body = on === 'submit' ? `{ $event.preventDefault(); ${call} }` : call
    return [`${reactName}={(${usesEvent ? '$event' : ''}) => ${body}}`]
  }

  /** React warns about a controlled field that nobody listens to. */
  private missingHandler(element: ModelElement): string[] {
    const isControlled = (name: string): boolean =>
      element.attributes.some((attribute) => attribute.name === name && attribute.value.kind === 'expression')
    const listens = (...names: string[]): boolean => element.handlers.some(({ on }) => names.includes(on))
    const isField = ['input', 'textarea', 'select'].includes(element.name)
    if (!isField) return []
    const needsHandler = (isControlled('value') && !listens('input', 'change')) || (isControlled('checked') && !listens('change'))
    return needsHandler ? ['onChange={() => {}}'] : []
  }
}

/** Fields whose value the user types, as opposed to a checkbox or a button. */
function isTextField(element: ModelElement): boolean {
  if (element.name === 'textarea') return true
  if (element.name !== 'input') return false
  const type = element.attributes.find(({ name }) => name === 'type')?.value
  const fixed = ['button', 'checkbox', 'hidden', 'image', 'radio', 'reset', 'submit']
  return !(type?.kind === 'static' && typeof type.value === 'string' && fixed.includes(type.value))
}

function slotProp(slot: string): string {
  return slot === DEFAULT_SLOT ? 'children' : slot
}

function printTypeAs(type: Type, alias: (name: string) => string): string {
  if (type.kind === 'array') return `${printTypeAs(type.of, alias)}[]`
  return type.kind === 'named' || type.kind === 'rich' ? alias(printType(type)) : printType(type)
}

function printLiteral(value: Literal): string {
  return typeof value === 'string' ? `'${value.replace(/[\\']/g, '\\$&')}'` : String(value)
}

/** JSX attributes decode entities, so anything unusual goes in a string expression. */
function printString(value: string): string {
  return /["&\\\r\n\t\u00a0]/.test(value) ? `{${JSON.stringify(value)}}` : `"${value}"`
}

function pad(indent: number): string {
  return '  '.repeat(indent)
}
