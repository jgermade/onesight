import type { Attribute, ElementNode } from './ast.js'
import { getAttribute } from './ast.js'
import { FormatError } from './diagnostics.js'
import type { Condition, Loop, Path } from './expression.js'
import { isCamelCase, parseCondition, parseLoop, parsePath } from './expression.js'

/** What an element means in the format. Exporters switch on this. */
export type Meaning =
  | { readonly kind: 'element' }
  | { readonly kind: 'instance' }
  | { readonly kind: 'component' }
  | { readonly kind: 'if'; readonly condition: Condition }
  | { readonly kind: 'each'; readonly loop: Loop; readonly key: Path }
  | { readonly kind: 'fill'; readonly slot: string }
  /** `slot` is `DEFAULT_SLOT` when the element has no name. */
  | { readonly kind: 'slot'; readonly slot: string }

export const DEFAULT_SLOT = 'default'

const TEMPLATE_FORMS = [['component', 'props'], ['if'], ['each', 'key'], ['slot']] as const

/** Throws `FormatError` when a `<template>` or `<slot>` is malformed. */
export function meaningOf(element: ElementNode): Meaning {
  if (element.name === 'slot') {
    allowOnly(element, ['name'])
    const name = getAttribute(element, 'name')
    return { kind: 'slot', slot: name ? slotName(name) : DEFAULT_SLOT }
  }
  if (element.name !== 'template') return { kind: element.name.includes('-') ? 'instance' : 'element' }

  const forms = TEMPLATE_FORMS.filter(([name]) => getAttribute(element, name))
  if (forms.length !== 1) {
    throw new FormatError('invalid-template', 'A <template> needs exactly one of: component, if, each, slot.', element.span)
  }
  const form = forms[0]!
  allowOnly(element, form)
  const main = getAttribute(element, form[0])!

  switch (form[0]) {
    case 'component':
      return { kind: 'component' }
    case 'slot':
      return { kind: 'fill', slot: slotName(main) }
    case 'if': {
      const condition = parseCondition(staticValue(main))
      if (!condition) throw invalid(main, 'a property path, optionally negated')
      return { kind: 'if', condition }
    }
    case 'each': {
      const loop = parseLoop(staticValue(main))
      if (!loop) throw invalid(main, 'written as "item of path"')
      const keyAttribute = getAttribute(element, 'key')
      if (!keyAttribute) throw new FormatError('missing-key', 'A list needs a key.', element.span)
      const key = parsePath(staticValue(keyAttribute))
      if (!key || key[0] !== loop.variable) throw invalid(keyAttribute, `a path that starts with "${loop.variable}"`)
      return { kind: 'each', loop, key }
    }
  }
}

/** The text of an attribute that takes no `{expression}`. */
export function staticValue(attribute: Attribute): string {
  if (attribute.value.kind === 'expression') {
    throw new FormatError('unexpected-expression', `"${attribute.name}" is written without braces.`, attribute.span)
  }
  return attribute.value.kind === 'static' ? attribute.value.value : ''
}

function slotName(attribute: Attribute): string {
  const name = staticValue(attribute)
  if (!isCamelCase(name)) throw invalid(attribute, 'a camelCase name')
  if (name === DEFAULT_SLOT) {
    throw new FormatError('reserved-name', 'The default slot has no name attribute.', attribute.span)
  }
  return name
}

function allowOnly(element: ElementNode, names: readonly string[]): void {
  const extra = element.attributes.find((attribute) => !names.includes(attribute.name))
  if (extra) {
    throw new FormatError('unexpected-attribute', `"${extra.name}" is not allowed on this <${element.name}>.`, extra.span)
  }
}

function invalid(attribute: Attribute, expected: string): FormatError {
  return new FormatError('invalid-attribute', `"${attribute.name}" must be ${expected}.`, attribute.span)
}
