import type {
  CompiledProject, ComponentModel, ExportResult, Literal, ModelArgument, ModelAttribute, ModelElement, ModelHandler,
  ModelInstance, ModelNode,
} from '@onesight/core'
import {
  DEFAULT_SLOT, VOID_ELEMENTS, extendToRichText, mayBeEmpty, namedTypes, pascalCase, printAccess, printResolved,
  printType, richTextOf, scopeAttribute, scopeValue, selectorsMatching, walkModel,
} from '@onesight/core'

const WIDTH = 100

/** Exports every component as a Vue 3 single-file component. */
export function exportVue(project: CompiledProject): ExportResult {
  const files: Record<string, string> = { 'types.ts': project.types, 'tokens.css': project.tokens }
  const warnings: string[] = []
  for (const model of project.components.values()) {
    files[`${model.name}/${model.name}.vue`] = printComponent(model, project)
    files[`${model.name}/${model.name}.css`] = model.rich.length > 0
      ? extendToRichText(model.css, model.name, model.rich, (selector) => `:global(${selector})`) : model.css
    warnings.push(...findLeaks(model, project))
  }
  return { files, warnings }
}

function printComponent(model: ComponentModel, project: CompiledProject): string {
  const instances = [...new Set([...walkModel([model.root])].flatMap((node) => (node.kind === 'instance' ? [node.component] : [])))]
  const taken = new Set(instances.map(pascalCase))
  const alias = (type: string): string => (taken.has(type) ? `${type}Type` : type)
  const types = namedTypes(model)
  const print = (type: Parameters<typeof printType>[0]): string => printTypeAs(type, alias)

  const script: string[] = []
  if (types.length > 0) {
    const names = types.map((type) => (alias(type) === type ? type : `${type} as ${alias(type)}`))
    script.push(`import type { ${names.join(', ')} } from '../types'`)
  }
  for (const name of instances.sort()) script.push(`import ${pascalCase(name)} from '../${name}/${name}.vue'`)

  if (model.props.length > 0) {
    const members = model.props.map((prop) => {
      const optional = prop.optional || prop.default !== undefined
      return `  ${prop.name}${optional ? '?' : ''}: ${print(prop.type)}`
    })
    const defaults = model.props.flatMap((prop) => {
      if (prop.default !== undefined) return [`  ${prop.name}: ${printLiteral(prop.default)},`]
      // Vue turns a missing boolean into false unless it has a default.
      return prop.optional && prop.type.kind === 'boolean' ? [`  ${prop.name}: undefined,`] : []
    })
    const define = `defineProps<{\n${members.join('\n')}\n}>()`
    if (script.length > 0) script.push('')
    script.push(defaults.length > 0 ? `withDefaults(${define}, {\n${defaults.join('\n')}\n})` : define)
  }
  if (model.events.size > 0) {
    const members = [...model.events].map(([name, argument]) =>
      `  ${name}: [${argument ? `value: ${print(argument.type)}${argument.optional ? ' | undefined' : ''}` : ''}]`,
    )
    if (script.length > 0) script.push('')
    script.push(`defineEmits<{\n${members.join('\n')}\n}>()`)
  }

  const parts = [
    `<!-- Generated from ${model.name}.html. Do not edit. -->`,
    `<script setup lang="ts">\n${script.map((line) => `${line}\n`).join('')}</script>`,
    `<template>\n  ${new Printer(model.name).node(model.root, 1)}\n</template>`,
    `<style scoped src="./${model.name}.css"></style>`,
  ]
  return `${parts.join('\n\n')}\n`
}

class Printer {
  constructor(private readonly component: string) {}

  /** `extra` holds directives of an enclosing `if` or `each`. */
  node(node: ModelNode, indent: number, extra: readonly string[] = [], inline = false): string {
    switch (node.kind) {
      case 'text':
        return escapeText(node.value)
      case 'expression':
        return `{{ ${printAccess(node.path)} }}`
      case 'rich':
        throw new Error('A rich text is printed with its element.')
      case 'if':
        return this.directive([`v-if=${quote(printResolved(node.condition))}`], node.children, indent, inline)
      case 'each':
        return this.directive(
          [`v-for=${quote(`${node.variable} in ${printAccess(node.list)}`)}`, `:key=${quote(printAccess(node.key))}`],
          node.children, indent, inline,
        )
      case 'slot':
        return this.tag('slot', node.slot === DEFAULT_SLOT ? [] : [`name="${node.slot}"`], node.children, indent, inline)
      case 'instance':
        return this.instance(node, indent, extra, inline)
      case 'element':
        return this.element(node, indent, extra, inline)
    }
  }

  private directive(directives: readonly string[], children: readonly ModelNode[], indent: number, inline: boolean): string {
    const only = children[0]
    if (children.length === 1 && (only?.kind === 'element' || only?.kind === 'instance')) {
      return this.node(only, indent, directives, inline)
    }
    return this.tag('template', directives, children, indent, inline)
  }

  private element(node: ModelElement, indent: number, extra: readonly string[], inline: boolean): string {
    const attributes = [
      ...extra,
      ...node.attributes.map(printAttribute),
      ...node.handlers.map((handler) => printHandler(handler, handler.on === 'submit' ? 'submit.prevent' : handler.on, fieldType(node))),
    ]
    const rich = richTextOf(node)
    if (rich) {
      attributes.push(`${scopeAttribute(this.component)}="${scopeValue(node)}"`, `v-html=${quote(printAccess(rich))}`)
      return `<${node.name}${this.attributes(attributes, indent)}></${node.name}>`
    }
    if (node.name === 'pre') {
      const first = node.children[0]
      const lead = first?.kind === 'text' && first.value.startsWith('\n') ? '\n' : ''
      return `<pre${this.attributes(attributes, indent)}>${lead}${this.inline(node.children, indent)}</pre>`
    }
    return this.tag(node.name, attributes, node.children, indent, inline)
  }

  private instance(node: ModelInstance, indent: number, extra: readonly string[], inline: boolean): string {
    const attributes = [
      ...extra,
      ...node.props.map(({ name, value }) => {
        if (value.kind === 'expression') return `:${name}=${quote(printResolved(value.condition))}`
        return typeof value.value === 'string' ? `${name}="${escapeAttribute(value.value)}"` : `:${name}="${value.value}"`
      }),
      ...node.handlers.map((handler) => printHandler(handler, handler.on)),
    ]
    const name = pascalCase(node.component)
    const [only] = node.fills
    if (!only) return `<${name}${this.attributes(attributes, indent)} />`
    if (node.fills.length === 1 && only.slot === DEFAULT_SLOT && !mayBeEmpty(only.children)) {
      return this.tag(name, attributes, only.children, indent, inline)
    }
    const separator = inline ? '' : `\n${pad(indent + 1)}`
    const fills = node.fills.map(({ slot, children }) => {
      const directive = `#${slot}`
      if (!mayBeEmpty(children)) return this.tag('template', [directive], children, indent + 1, inline)
      // Vue shows the fallback when the content renders nothing. In the format, a slot
      // that was filled never does; an empty text is enough for Vue to agree.
      return `<template ${directive}>{{ '' }}${this.inline(children, indent + 1)}</template>`
    })
    return `<${name}${this.attributes(attributes, indent)}>${separator}${fills.join(separator)}${inline ? '' : `\n${pad(indent)}`}</${name}>`
  }

  private tag(name: string, attributes: readonly string[], children: readonly ModelNode[], indent: number, inline: boolean): string {
    const open = `<${name}${this.attributes(attributes, indent)}>`
    if (VOID_ELEMENTS.has(name)) return open
    // Line breaks between tags are not rendered; next to text they would be.
    const isBlock = !inline && children.length > 0 && children.every((child) => child.kind !== 'text' && child.kind !== 'expression')
    if (!isBlock) return `${open}${this.inline(children, indent)}</${name}>`
    const lines = children.map((child) => `\n${pad(indent + 1)}${this.node(child, indent + 1)}`)
    return `${open}${lines.join('')}\n${pad(indent)}</${name}>`
  }

  private inline(children: readonly ModelNode[], indent: number): string {
    return children.map((child) => this.node(child, indent, [], true)).join('')
  }

  private attributes(attributes: readonly string[], indent: number): string {
    if (attributes.length === 0) return ''
    const line = ` ${attributes.join(' ')}`
    if (line.length + indent * 2 <= WIDTH) return line
    return `${attributes.map((attribute) => `\n${pad(indent + 1)}${attribute}`).join('')}\n${pad(indent)}`
  }
}

function printAttribute({ name, value }: ModelAttribute): string {
  if (value.kind === 'static') return value.value === true ? name : `${name}="${escapeAttribute(value.value as string)}"`
  const expression = printResolved(value.condition)
  // Vue does not know that this one is boolean and would write "false".
  if (name === 'playsinline') return `:${name}=${quote(`${expression} ? '' : undefined`)}`
  return `:${name}=${quote(expression)}`
}

function printHandler(handler: ModelHandler, on: string, field?: string): string {
  const argument = printArgument(handler.argument, field)
  return `@${on}=${quote(`$emit('${handler.emit}'${argument ? `, ${argument}` : ''})`)}`
}

function printArgument(argument: ModelArgument | undefined, field: string | undefined): string | undefined {
  if (!argument) return undefined
  if (argument.kind === 'path') return printAccess(argument.path)
  return field ? `($event.currentTarget as ${field}).${argument.kind}` : '$event'
}

function fieldType(node: ModelElement): string {
  return node.name === 'select' ? 'HTMLSelectElement' : node.name === 'textarea' ? 'HTMLTextAreaElement' : 'HTMLInputElement'
}

/**
 * Vue's scoped styles also reach the root element of a child component, which the
 * format does not allow. There is no switch for it, so report where it may happen.
 */
function findLeaks(model: ComponentModel, project: CompiledProject): string[] {
  const children = new Set([...walkModel([model.root])].flatMap((node) => (node.kind === 'instance' ? [node.component] : [])))
  return [...children].flatMap((child) => {
    const { root } = project.components.get(child)!
    const value = root.attributes.find(({ name }) => name === 'class')?.value
    const classes = value?.kind === 'static' && typeof value.value === 'string' ? value.value.split(/\s+/) : []
    return selectorsMatching(model.css, root.name, classes).map(
      (selector) => `${model.name}: in Vue, "${selector}" may also style the root element of ${child}.`,
    )
  })
}

function printTypeAs(type: Parameters<typeof printType>[0], alias: (name: string) => string): string {
  if (type.kind === 'array') return `${printTypeAs(type.of, alias)}[]`
  return type.kind === 'named' || type.kind === 'rich' ? alias(printType(type)) : printType(type)
}

function printLiteral(value: Literal): string {
  return typeof value === 'string' ? `'${value.replace(/[\\']/g, '\\$&')}'` : String(value)
}

/** Expressions never hold double quotes. */
function quote(expression: string): string {
  return `"${expression}"`
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\{/g, '&#123;').replace(/\u00a0/g, '&nbsp;')
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

function pad(indent: number): string {
  return '  '.repeat(indent)
}

