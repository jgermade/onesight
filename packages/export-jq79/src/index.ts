import type {
  CompiledProject, ComponentModel, ExportResult, Literal, ModelAttribute, ModelElement, ModelHandler, ModelInstance,
  ModelNode,
} from '@onesight/core'
import {
  DEFAULT_SLOT, VOID_ELEMENTS, pascalCase, printAccess, printResolved, printRichText, richTextOf, scopeAttribute,
  scopeCss, scopeValue, selectorsMatching, walkModel,
} from '@onesight/core'

const WIDTH = 100

/** Repeats several nodes, which jq79 can only do with one element or component. */
const GROUP = 'Group'

/** Attributes that are boolean in the format but not in jq79, which would write "true". */
const PLAIN_IN_JQ79 = new Set(['hidden'])

/** Props that jq79 reads as directives when they are written on a component. */
const DIRECTIVES = new Set([
  'value', 'checked', 'selected', 'text', 'html', 'class', 'if', 'elseif', 'else', 'each', 'key', 'window', 'with', 'props', 'model', 'slot',
])

/** Where the HTML parser of the browser accepts only certain elements and `<template>`, and moves out the rest. */
const STRICT_PARENTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'select', 'optgroup'])
/** Elements that it drops anywhere but there or directly in a `<template>`. */
const TABLE_PARTS = new Set(['caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th'])

/** Exports every component as a jq79 component file. */
export function exportJq79(project: CompiledProject): ExportResult {
  const files: Record<string, string> = { 'tokens.css': project.tokens }
  const warnings: string[] = []
  const domEvents = new Set<string>()
  for (const { root } of project.components.values()) {
    for (const node of walkModel([root])) if (node.kind === 'element') node.handlers.forEach(({ on }) => domEvents.add(on))
  }
  for (const model of project.components.values()) {
    const printer = new Printer(model.name, project, domEvents)
    files[`${model.name}/${model.name}.html`] = printComponent(model, printer)
    if (printer.usesTemplate) {
      warnings.push(`${model.name}: a slot, a component or a list of several elements in a table or a <select> needs a version of jq79 later than 0.9.2.`)
    }
    if (model.rich.includes('blocks')) warnings.push(`${model.name}: jq79 leaves out the definition lists (<dl>) of a RichBlocks.`)
    warnings.push(...positionWarnings(model))
  }
  return { files, warnings }
}

function printComponent(model: ComponentModel, printer: Printer): string {
  const markup = printer.node(model.root, 0)
  const instances = [...new Set([...walkModel([model.root])].flatMap((node) => (node.kind === 'instance' ? [node.component] : [])))]
  const props = model.props.map((prop) => (prop.default === undefined ? prop.name : `${prop.name} = ${printLiteral(prop.default)}`))
  const imports = instances.sort().map((name) => `  const ${pascalCase(name)} = await import('../${name}/${name}.html')\n`)
  const signature = props.length > 0 ? `:setup="{ ${props.join(', ')} }"` : ':setup'
  const css = scopeCss(model.css, model.name, model.rich).trim()
  return [
    `<!-- Generated from ${model.name}.html. Do not edit. -->`,
    `<script ${signature}>${imports.length > 0 ? `\n${imports.join('')}` : ''}</script>`,
    markup,
    ...(printer.usesGroup ? [`<template name="${GROUP}"><slot></slot></template>`] : []),
    ...(css === '' ? [] : [`<style>\n${css}\n</style>`]),
  ].join('\n\n') + '\n'
}

class Printer {
  usesGroup = false
  /** Whether it has a `<template>` that jq79 0.9.2 does not render. */
  usesTemplate = false

  constructor(
    private readonly component: string, private readonly project: CompiledProject, private readonly domEvents: ReadonlySet<string>,
  ) {}

  /** `condition` is the one of the `if` around the node; `extra`, the directives of its `each`. */
  node(node: ModelNode, indent: number, condition?: string, extra: readonly string[] = [], parent?: string): string {
    const directives = condition === undefined ? extra : [...extra, `:if="${condition}"`]
    switch (node.kind) {
      case 'text':
        return condition === undefined ? printText(node.value) : `{{ ${condition} ? ${printString(node.value)} : '' }}`
      case 'expression': {
        const value = printAccess(node.path)
        return `{{ ${condition === undefined ? value : `${condition} ? ${value} : ''`} }}`
      }
      case 'rich':
        throw new Error('A rich text is printed with its element.')
      case 'if': {
        const own = printResolved(node.condition)
        const both = condition === undefined ? own : `${condition} && ${own}`
        return this.children(node.children, indent, both, parent)
      }
      case 'each':
        return this.each(node, indent, condition, parent)
      case 'slot': {
        const name = node.slot === DEFAULT_SLOT ? 'slot' : `slot.${kebabCase(node.slot)}`
        const { tag, is } = this.tag(name, node.children, parent)
        return this.block(`<${tag}${this.attributes([...is, ...directives], indent)}>`, node.children, `</${tag}>`, indent, 'slot')
      }
      case 'instance':
        return this.instance(node, indent, directives, parent)
      case 'element':
        return this.element(node, indent, directives)
    }
  }

  private each(node: Extract<ModelNode, { kind: 'each' }>, indent: number, condition: string | undefined, parent: string | undefined): string {
    const list = condition === undefined ? printAccess(node.list) : `${condition} ? ${printAccess(node.list)} : []`
    if (node.children.every(({ kind }) => kind === 'text' || kind === 'expression')) {
      const parts = node.children.map((child) => {
        if (child.kind === 'expression') return `\${${printAccess(child.path)} ?? ''}`
        return child.kind === 'text' ? escapeText(child.value.replace(/[\\`]|\$\{/g, '\\$&').replace(/\{\{/g, '{\\{').replace(/\}\}/g, '}\\}')) : ''
      })
      return `{{ (${list} ?? []).map((${node.variable}) => \`${parts.join('')}\`).join('') }}`
    }
    const directives = [`:each="${node.variable} in ${list}"`, `:key="${printAccess(node.key)}"`]
    const [only] = node.children
    if (node.children.length === 1 && (only?.kind === 'element' || only?.kind === 'instance')) {
      return this.node(only, indent, undefined, directives, parent)
    }
    if (isInTable(node.children, parent)) {
      this.usesTemplate = true
      return this.block(`<template${this.attributes(directives, indent)}>`, node.children, '</template>', indent, 'slot')
    }
    this.usesGroup = true
    return this.block(`<${GROUP}${this.attributes(directives, indent)}>`, node.children, `</${GROUP}>`, indent, GROUP)
  }

  private element(node: ModelElement, indent: number, directives: readonly string[]): string {
    const content = node.name === 'textarea' ? node.attributes.find(({ name, value }) => name === 'value' && value.kind === 'static') : undefined
    const attributes = [
      ...directives,
      ...node.attributes.filter((attribute) => attribute !== content).map(printAttribute),
      ...node.handlers.map((handler) => printHandler(handler, handler.on === 'submit' ? 'submit.prevent' : handler.on, '$event.currentTarget.')),
      `${scopeAttribute(this.component)}="${scopeValue(node)}"`,
    ]
    const rich = richTextOf(node)
    if (rich) {
      attributes.push(`:html="${printRichText(rich)}"`)
      return `<${node.name}${this.attributes(attributes, indent)}></${node.name}>`
    }
    const open = `<${node.name}${this.attributes(attributes, indent)}>`
    if (VOID_ELEMENTS.has(node.name)) return open
    if (content) return `${open}${escapeText(content.value.kind === 'static' ? String(content.value.value) : '')}</${node.name}>`
    const first = node.children[0]
    const lead = node.name === 'pre' && first?.kind === 'text' && first.value.startsWith('\n') ? '\n' : ''
    return this.block(`${open}${lead}`, node.children, `</${node.name}>`, indent, node.name)
  }

  private instance(node: ModelInstance, indent: number, directives: readonly string[], parent: string | undefined): string {
    const name = pascalCase(node.component)
    const content = node.fills.find(({ slot }) => slot === DEFAULT_SLOT)?.children ?? []
    const { tag, is } = this.tag(name, content, parent)
    const attributes = [...is, ...directives]
    const spread: string[] = []
    for (const { name, value } of node.props) {
      const code = value.kind === 'expression' ? printResolved(value.condition) : printLiteral(value.value)
      if (DIRECTIVES.has(name)) spread.push(`${name}: ${code}`)
      else attributes.push(value.kind === 'static' && typeof value.value === 'string' ? `${kebabCase(name)}="${escapeAttribute(value.value)}"` : `:${kebabCase(name)}="${code}"`)
    }
    if (spread.length > 0) attributes.push(`:props="{ ${spread.join(', ')} }"`)
    // An event of a component also goes up through the DOM, where it could be taken for a native one.
    const { events } = this.project.components.get(node.component)!
    for (const handler of node.handlers) {
      // The DOM turns a missing value into null.
      const detail = events.get(handler.on)?.optional ? '$event.detail ?? undefined' : '$event.detail'
      attributes.push(printHandler(handler, `${kebabCase(handler.on)}.stop`, detail))
    }
    for (const event of events.keys()) {
      if (this.domEvents.has(event) && !node.handlers.some(({ on }) => on === event)) attributes.push(`@${kebabCase(event)}.stop="null"`)
    }

    const open = `<${tag}${this.attributes(attributes, indent)}>`
    const parts = node.fills.map(({ slot, children }) => {
      if (slot === DEFAULT_SLOT) return this.children(children, indent + 1, undefined, 'slot')
      return this.block(`<template :slot.${kebabCase(slot)}>`, children, '</template>', indent + 1, 'slot')
    })
    return `${open}${parts.join('')}</${tag}>`
  }

  /** Something with content. Spaces reach the page as written, so line breaks go inside the tags. */
  private block(open: string, children: readonly ModelNode[], close: string, indent: number, parent: string): string {
    if (children.length === 0) return `${open}${close}`
    const isInline = children.some(({ kind }) => kind === 'text' || kind === 'expression') || open.endsWith('\n')
    const content = this.children(children, isInline ? indent : indent + 1, undefined, parent)
    if (isInline || !content.startsWith('<') || !content.endsWith('>')) return `${open}${content}${close}`
    return `${breakInside(open, indent + 1)}${breakInside(content, indent)}${close}`
  }

  private children(nodes: readonly ModelNode[], indent: number, condition: string | undefined, parent: string | undefined): string {
    const isInline = nodes.some(({ kind }) => kind === 'text' || kind === 'expression')
    const lines = nodes.map((node) => this.node(node, indent, condition, [], parent))
    if (isInline) return lines.join('')
    return lines.map((line, index) => (index < lines.length - 1 && line.endsWith('>') ? breakInside(line, indent) : line)).join('')
  }

  private attributes(attributes: readonly string[], indent: number): string {
    if (attributes.length === 0) return ''
    const line = ` ${attributes.join(' ')}`
    if (line.length + indent * 2 <= WIDTH) return line
    return `${attributes.map((attribute) => `\n${pad(indent + 1)}${attribute}`).join('')}\n${pad(indent)}`
  }

  /** The tag of a slot or a component, or the `<template>` that stands for it in a table. */
  private tag(name: string, content: readonly ModelNode[], parent: string | undefined): { tag: string; is: readonly string[] } {
    if (!isInTable(content, parent)) return { tag: name, is: [] }
    this.usesTemplate = true
    return { tag: 'template', is: [`is="${name}"`] }
  }
}

/** Whether something without an element of its own, with this content, is part of a table or a `<select>`. */
function isInTable(content: readonly ModelNode[], parent: string | undefined): boolean {
  return (parent !== undefined && STRICT_PARENTS.has(parent)) || hasTableParts(content)
}

function hasTableParts(nodes: readonly ModelNode[]): boolean {
  return nodes.some((node) => (node.kind === 'element' ? TABLE_PARTS.has(node.name)
    : (node.kind === 'if' || node.kind === 'each' || node.kind === 'slot') && hasTableParts(node.children)))
}

/** Selectors that depend on what is around the root element, which in jq79 is always alone in a box. */
function positionWarnings(model: ComponentModel): string[] {
  const value = model.root.attributes.find(({ name }) => name === 'class')?.value
  const classes = value?.kind === 'static' && typeof value.value === 'string' ? value.value.split(/\s+/) : []
  return selectorsMatching(model.css, model.root.name, classes)
    .filter((selector) => /^[^\s>]+\s*[+~]\s*[^\s>+~]+$|^[^\s>+~]*:(?:first|last|only|nth)-/.test(selector))
    .map((selector) => `${model.name}: "${selector}" depends on what is next to the component, which in jq79 has a box of its own.`)
}

function printAttribute({ name, value }: ModelAttribute): string {
  if (value.kind === 'static') return value.value === true ? name : `${name}="${escapeAttribute(value.value)}"`
  const code = printResolved(value.condition)
  return `:${name}="${PLAIN_IN_JQ79.has(name) ? `${code} ? '' : null` : code}"`
}

function printHandler({ emit, argument }: ModelHandler, on: string, source: string): string {
  const value = !argument ? '' : argument.kind === 'path' ? `, ${printAccess(argument.path)}`
    : `, ${source}${source.endsWith('.') ? argument.kind : ''}`
  return `@${on}="$emit('${kebabCase(emit)}'${value})"`
}

/** `pageChange` → `page-change`: HTML does not keep the case of names. */
function kebabCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
}

function breakInside(code: string, indent: number): string {
  return `${code.slice(0, -1).trimEnd()}\n${pad(indent)}>`
}

function printLiteral(value: Literal): string {
  return typeof value === 'string' ? printString(value) : String(value)
}

/** A string of an expression inside an attribute or between double braces. */
function printString(value: string): string {
  const code = value.replace(/[\\']/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\}\}/g, '}\\}').replace(/\{\{/g, '{\\{')
  return `'${escapeAttribute(code).replace(/</g, '&lt;')}'`
}

function printText(value: string): string {
  return value.split('{{').map(escapeText).join(`{{ '{\\{' }}`)
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\u00a0/g, '&nbsp;')
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

function pad(indent: number): string {
  return '  '.repeat(indent)
}
