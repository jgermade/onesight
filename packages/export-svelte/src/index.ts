import type {
  CompiledProject, ComponentModel, ExportResult, Literal, ModelAttribute, ModelElement, ModelHandler, ModelInstance,
  ModelNode, Type,
} from '@onesight/core'
import {
  DEFAULT_SLOT, VOID_ELEMENTS, namedTypes, pascalCase, printAccess, printResolved, printType, scopeAttribute, scopeCss,
  printRichText, scopeValue, walkModel,
} from '@onesight/core'

const WIDTH = 100

/** Exports every component as a Svelte 5 component. */
export function exportSvelte(project: CompiledProject): ExportResult {
  const files: Record<string, string> = { 'types.ts': project.types, 'tokens.css': project.tokens }
  for (const model of project.components.values()) {
    files[`${model.name}/${model.name}.svelte`] = printComponent(model)
    // Svelte's own scoped styles also drop rules that it believes unused.
    files[`${model.name}/${model.name}.css`] = `/* Generated from ${model.name}.css. Do not edit. */\n${scopeCss(model.css, model.name, model.hasRichText)}`
  }
  return { files, warnings: [] }
}

function printComponent(model: ComponentModel): string {
  const nodes = [...walkModel([model.root])]
  const instances = [...new Set(nodes.flatMap((node) => (node.kind === 'instance' ? [node.component] : [])))].sort()
  const taken = new Set(['Props', 'Snippet', ...instances.map(pascalCase)])
  const alias = (type: string): string => (taken.has(type) ? `${type}Type` : type)

  const script: string[] = []
  if (model.slots.length > 0) script.push(`import type { Snippet } from 'svelte'`)
  const types = namedTypes(model).map((type) => (alias(type) === type ? type : `${type} as ${alias(type)}`))
  if (types.length > 0) script.push(`import type { ${types.join(', ')} } from '../types'`)
  for (const name of instances) script.push(`import ${pascalCase(name)} from '../${name}/${name}.svelte'`)
  script.push(`import './${model.name}.css'`)

  const members: string[] = []
  const names: string[] = []
  for (const prop of model.props) {
    const optional = prop.optional || prop.default !== undefined
    members.push(`  ${prop.name}${optional ? '?' : ''}: ${printTypeAs(prop.type, alias)}`)
    names.push(prop.default === undefined ? prop.name : `${prop.name} = ${printLiteral(prop.default)}`)
  }
  for (const slot of model.slots) {
    members.push(`  ${slotProp(slot)}?: Snippet`)
    names.push(slotProp(slot))
  }
  for (const [event, argument] of model.events) {
    const value = argument ? `value: ${printTypeAs(argument.type, alias)}${argument.optional ? ' | undefined' : ''}` : ''
    members.push(`  ${handlerName(event)}?: (${value}) => void`)
    names.push(handlerName(event))
  }
  if (members.length > 0) {
    const oneLine = `{ ${names.join(', ')} }`
    const pattern = oneLine.length <= WIDTH - 24 ? oneLine : `{\n${names.map((name) => `  ${name},\n`).join('')}}`
    script.push('', `interface Props {\n${members.join('\n')}\n}`, '', `let ${pattern}: Props = $props()`)
  }

  const inScope = new Set([
    ...model.props.map(({ name }) => name), ...model.slots.map(slotProp),
    ...nodes.flatMap((node) => (node.kind === 'each' ? [node.variable] : [])),
  ])
  return [
    `<!-- Generated from ${model.name}.html. Do not edit. -->`,
    `<script lang="ts">\n${script.join('\n').replace(/^(?=.)/gm, '  ')}\n</script>`,
    `${new Printer(model.name, inScope).node(model.root, 0)}\n`,
  ].join('\n\n')
}

class Printer {
  /** Names in the format are camelCase, so an underscore makes a new one. */
  private readonly event: string
  private hoisted = 0

  constructor(private readonly component: string, inScope: ReadonlySet<string>) {
    this.event = inScope.has('event') ? 'event_' : 'event'
  }

  node(node: ModelNode, indent: number): string {
    switch (node.kind) {
      case 'text':
        return printText(node.value, false, false)
      case 'expression':
        return `{${printAccess(node.path)}}`
      case 'rich':
        return `{@html ${printRichText(node.path)}}`
      case 'if':
        return this.block(`{#if ${printResolved(node.condition)}}`, node.children, '{/if}', indent)
      case 'each':
        return this.block(
          `{#each ${printAccess(node.list)} as ${node.variable} (${printAccess(node.key)})}`, node.children, '{/each}', indent,
        )
      case 'slot': {
        const name = slotProp(node.slot)
        if (node.children.length === 0) return `{@render ${name}?.()}`
        return this.block(`{#if ${name}}{@render ${name}()}{:else}`, node.children, '{/if}', indent)
      }
      case 'instance':
        return this.instance(node, indent)
      case 'element':
        return this.element(node, indent)
    }
  }

  private element(node: ModelElement, indent: number): string {
    const attributes = [
      ...node.attributes.map(printAttribute),
      ...node.handlers.map((handler) => this.domHandler(handler)),
      `${scopeAttribute(this.component)}="${scopeValue(node)}"`,
    ]
    const open = `<${node.name}${this.attributes(attributes, indent)}`
    return VOID_ELEMENTS.has(node.name) ? `${open} />` : this.block(`${open}>`, node.children, `</${node.name}>`, indent)
  }

  private instance(node: ModelInstance, indent: number): string {
    const attributes = node.props.map(({ name, value }) => {
      if (value.kind === 'expression') return `${name}={${printResolved(value.condition)}}`
      return typeof value.value === 'string' ? `${name}="${escapeAttribute(value.value)}"` : `${name}={${value.value}}`
    })
    for (const { on, emit, argument } of node.handlers) {
      const value = !argument ? '' : argument.kind === 'path' ? printAccess(argument.path) : 'value'
      const parameter = argument && argument.kind !== 'path' ? 'value' : ''
      attributes.push(`${handlerName(on)}={(${parameter}) => ${handlerName(emit)}?.(${value})}`)
    }

    // Alone, the default content needs no name. With other snippets, it is one more.
    const isAlone = node.fills.length === 1 && node.fills[0]!.slot === DEFAULT_SLOT
    const used = namesIn([node])
    const before: string[] = []
    const inside: string[] = []
    for (const { slot, children } of isAlone ? [] : node.fills) {
      const prop = slotProp(slot)
      if (used.has(prop)) {
        // Inside the tag, the snippet would hide what already has its name.
        const name = `${prop}_${++this.hoisted}`
        attributes.push(`${prop}={${name}}`)
        before.push(this.block(`{#snippet ${name}()}`, children, '{/snippet}', indent))
      } else {
        inside.push(this.block(`{#snippet ${prop}()}`, children, '{/snippet}', indent + 1))
      }
    }
    const name = pascalCase(node.component)
    const open = `${before.join('')}<${name}${this.attributes(attributes, indent)}`
    if (isAlone) return this.block(`${open}>`, node.fills[0]!.children, `</${name}>`, indent)
    if (inside.length === 0) return `${open} />`
    return `${open}>${inside.map((snippet) => `\n${pad(indent + 1)}${snippet}`).join('')}\n${pad(indent)}</${name}>`
  }

  /** Something with content. Svelte ignores spaces next to its start and end. */
  private block(open: string, children: readonly ModelNode[], close: string, indent: number): string {
    if (children.length === 0) return `${open}${close}`
    const isInline = children.some(({ kind }) => kind === 'text' || kind === 'expression' || kind === 'rich')
    if (isInline) {
      const content = children.map((child, index) => (
        child.kind === 'text' ? printText(child.value, index === 0, index === children.length - 1) : this.node(child, indent)
      ))
      return `${open}${content.join('')}${close}`
    }
    const lines = children.map((child) => this.node(child, indent + 1))
    // Between two nodes, a line break would be a space: put it inside the end of the first.
    const separated = lines.map((line, index) => (index === lines.length - 1 ? line : breakInside(line, indent + 1)))
    return `${open}\n${pad(indent + 1)}${separated.join('')}\n${pad(indent)}${close}`
  }

  private attributes(attributes: readonly string[], indent: number): string {
    if (attributes.length === 0) return ''
    const line = ` ${attributes.join(' ')}`
    if (line.length + indent * 2 <= WIDTH) return line
    return `${attributes.map((attribute) => `\n${pad(indent + 1)}${attribute}`).join('')}\n${pad(indent)}`
  }

  private domHandler({ on, emit, argument }: ModelHandler): string {
    const usesEvent = on === 'submit' || (argument && argument.kind !== 'path')
    const value = !argument ? '' : argument.kind === 'path' ? printAccess(argument.path) : `${this.event}.currentTarget.${argument.kind}`
    const call = `${handlerName(emit)}?.(${value})`
    const body = on === 'submit' ? `{ ${this.event}.preventDefault(); ${call} }` : call
    return `on${on}={(${usesEvent ? this.event : ''}) => ${body}}`
  }
}

/** First names of the paths, and the slots, that nodes use. */
function namesIn(nodes: readonly ModelNode[]): Set<string> {
  const names = new Set<string>()
  const add = (path: { readonly path: readonly string[] }): void => void names.add(path.path[0]!)
  for (const node of walkModel(nodes)) {
    if (node.kind === 'expression' || node.kind === 'rich') add(node.path)
    if (node.kind === 'if') add(node.condition)
    if (node.kind === 'each') add(node.list)
    if (node.kind === 'slot') names.add(slotProp(node.slot))
    if (node.kind === 'element' || node.kind === 'instance') {
      for (const { value } of node.kind === 'element' ? node.attributes : node.props) if (value.kind === 'expression') add(value.condition)
      for (const { argument } of node.handlers) if (argument?.kind === 'path') add(argument.path)
    }
  }
  return names
}

function breakInside(code: string, indent: number): string {
  const end = code.endsWith('/>') ? 2 : 1
  return `${code.slice(0, -end).trimEnd()}\n${pad(indent)}${code.slice(-end)}`
}

function printAttribute({ name, value }: ModelAttribute): string {
  if (value.kind === 'expression') return `${name}={${printResolved(value.condition)}}`
  return value.value === true ? name : `${name}="${escapeAttribute(value.value)}"`
}

/** `onSelect`, as in React: DOM events are all lowercase in Svelte. */
function handlerName(event: string): string {
  return `on${event[0]!.toUpperCase()}${event.slice(1)}`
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

/** Svelte joins spaces and drops them at both ends of the content, except those in an expression. */
function printText(value: string, isFirst: boolean, isLast: boolean): string {
  return value.split(/([ \t\r\n\f]+)/).map((part, index, parts) => {
    if (index % 2 === 1) {
      const isAtEnd = (isFirst && index === 1 && parts[0] === '') || (isLast && index === parts.length - 2 && parts.at(-1) === '')
      return part === ' ' && !isAtEnd ? part : `{${JSON.stringify(part)}}`
    }
    return part.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;').replace(/\u00a0/g, '&nbsp;')
  }).join('')
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\{/g, '&#123;')
}

function pad(indent: number): string {
  return '  '.repeat(indent)
}
