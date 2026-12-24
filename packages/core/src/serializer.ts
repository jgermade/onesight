import { VOID_ELEMENTS } from './ast.js'
import type { Attribute, Node } from './ast.js'
import { escapeAttribute, escapeText } from './entities.js'
import { printCondition } from './expression.js'

/** Prints source text where a node kept it and the canonical form where it did not. */
export function serialize(nodes: readonly Node[]): string {
  return nodes.map(printNode).join('')
}

function printNode(node: Node): string {
  switch (node.type) {
    case 'text':
      return node.raw ?? escapeText(node.value)
    case 'expression':
      return node.raw ?? `{${printCondition(node.condition)}}`
    case 'comment':
      return `<!--${node.value}-->`
    case 'element': {
      const open = `<${node.name}${node.attributes.map(printAttribute).join('')}${node.rawOpenEnd ?? '>'}`
      return VOID_ELEMENTS.has(node.name) ? open : open + serialize(node.children) + (node.rawClose ?? `</${node.name}>`)
    }
  }
}

function printAttribute(attribute: Attribute): string {
  if (attribute.raw !== undefined) return attribute.raw
  const { name, value } = attribute
  switch (value.kind) {
    case 'bare':
      return ` ${name}`
    case 'static':
      return ` ${name}="${escapeAttribute(value.value)}"`
    case 'expression':
      return ` ${name}="{${printCondition(value.condition)}}"`
  }
}
