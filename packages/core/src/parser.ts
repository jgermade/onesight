import { VOID_ELEMENTS } from './ast.js'
import type { Attribute, AttributeValue, ElementNode, Node, Span } from './ast.js'
import { FormatError } from './diagnostics.js'
import { decodeEntities } from './entities.js'
import { parseCondition } from './expression.js'

interface OpenElement {
  readonly name: string
  readonly attributes: Attribute[]
  readonly rawOpenEnd: string
  readonly span: Span
  readonly parentChildren: Node[]
}

const TAG_NAME = /[A-Za-z][A-Za-z0-9:._-]*/y
const ATTRIBUTE = /(\s+)([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y
const ATTRIBUTE_NAME = /^[A-Za-z_][A-Za-z0-9_:.-]*$/
const OPEN_END = /\s*(\/?)>/y
const CLOSE_TAG = /<\/([A-Za-z][A-Za-z0-9:._-]*)\s*>/y

/**
 * Parses a document or fragment into a lossless tree. It knows nothing about HTML
 * nesting rules or about the meaning of the format; see `validateProject` for that.
 * Throws `FormatError` at the first syntax error.
 */
export function parse(source: string): readonly Node[] {
  const root: Node[] = []
  const open: OpenElement[] = []
  let children = root
  let position = 0

  const matchAt = (pattern: RegExp, at: number): RegExpExecArray | null => {
    pattern.lastIndex = at
    return pattern.exec(source)
  }

  while (position < source.length) {
    if (source[position] !== '<') {
      const next = source.indexOf('<', position)
      const end = next === -1 ? source.length : next
      parseText(source, position, end, children)
      position = end
    } else if (source.startsWith('<!--', position)) {
      const close = source.indexOf('-->', position + 4)
      if (close === -1) fail('unclosed-comment', 'This comment is not closed.', position, source.length)
      const end = close + 3
      children.push({ type: 'comment', value: source.slice(position + 4, close), span: { start: position, end } })
      position = end
    } else if (source[position + 1] === '/') {
      const match = matchAt(CLOSE_TAG, position)
      if (!match) fail('invalid-tag', 'Invalid closing tag.', position, position + 2)
      const end = position + match[0].length
      const element = open.pop()
      if (!element) fail('unexpected-close', `</${match[1]}> closes nothing.`, position, end)
      if (element.name !== match[1]) {
        fail('mismatched-close', `</${match[1]}> found where </${element.name}> was expected.`, position, end)
      }
      const { parentChildren, ...own } = element
      parentChildren.push({ type: 'element', ...own, children, rawClose: match[0] })
      children = parentChildren
      position = end
    } else {
      position = parseOpenTag(position)
    }
  }

  const unclosed = open.pop()
  if (unclosed) fail('unclosed-element', `<${unclosed.name}> is not closed.`, unclosed.span.start, unclosed.span.end)
  return root

  function parseOpenTag(start: number): number {
    const name = matchAt(TAG_NAME, start + 1)?.[0]
    if (!name) fail('invalid-tag', 'Write a literal "<" as &lt;.', start, start + 1)
    if (/^(script|style)$/i.test(name)) {
      fail('forbidden-element', `<${name}> is not allowed in a component.`, start, start + 1 + name.length)
    }

    let at = start + 1 + name.length
    const attributes: Attribute[] = []
    for (let match = matchAt(ATTRIBUTE, at); match; match = matchAt(ATTRIBUTE, at)) {
      const attribute = parseAttribute(match, at)
      if (attributes.some((other) => other.name === attribute.name)) {
        fail('duplicate-attribute', `Attribute "${attribute.name}" is repeated.`, attribute.span!.start, attribute.span!.end)
      }
      attributes.push(attribute)
      at += match[0].length
    }

    const openEnd = matchAt(OPEN_END, at)
    if (!openEnd) fail('invalid-tag', `The opening tag <${name}> is malformed.`, start, Math.min(at + 1, source.length))
    const end = at + openEnd[0].length
    const span = { start, end }
    const isVoid = VOID_ELEMENTS.has(name)
    if (openEnd[1] && !isVoid) {
      fail('self-closing', `<${name} /> is not allowed; write <${name}></${name}>.`, start, end)
    }

    const element = { name, attributes, rawOpenEnd: openEnd[0], span }
    if (isVoid) {
      children.push({ type: 'element', ...element, children: [] } satisfies ElementNode)
    } else {
      open.push({ ...element, parentChildren: children })
      children = []
    }
    return end
  }
}

function parseAttribute(match: RegExpExecArray, at: number): Attribute {
  const [raw, space, name] = match as unknown as [string, string, string]
  const span = { start: at + space.length, end: at + raw.length }
  if (!ATTRIBUTE_NAME.test(name)) {
    throw new FormatError('invalid-attribute-name', `"${name}" is not a valid attribute name.`, span)
  }
  const source = match[3] ?? match[4] ?? match[5]
  return { name, value: parseAttributeValue(source, span), raw, span }
}

function parseAttributeValue(source: string | undefined, span: Span): AttributeValue {
  if (source === undefined) return { kind: 'bare' }
  if (/[{}]/.test(source)) {
    const inner = /^\{([^{}]*)\}$/.exec(source)
    if (!inner) {
      throw new FormatError(
        'mixed-attribute',
        'An attribute is either static or exactly one {expression}. Write literal braces as &#123; and &#125;.',
        span,
      )
    }
    const condition = parseCondition(inner[1]!)
    if (!condition) throw invalidExpression(source, span)
    return { kind: 'expression', condition }
  }
  return { kind: 'static', value: decode(source, span) }
}

function parseText(source: string, start: number, end: number, children: Node[]): void {
  const text = source.slice(start, end)
  for (const match of text.matchAll(/\{[^{}]*\}|[^{}]+|[{}]/g)) {
    const raw = match[0]
    const span = { start: start + match.index, end: start + match.index + raw.length }
    if (raw === '{' || raw === '}') {
      throw new FormatError('unbalanced-brace', 'Write literal braces as &#123; and &#125;.', span)
    }
    if (raw.startsWith('{')) {
      const condition = parseCondition(raw.slice(1, -1))
      if (!condition) throw invalidExpression(raw, span)
      children.push({ type: 'expression', condition, raw, span })
    } else {
      children.push({ type: 'text', value: decode(raw, span), raw, span })
    }
  }
}

function decode(raw: string, span: Span): string {
  const result = decodeEntities(raw)
  if ('unsupported' in result) {
    throw new FormatError(
      'unsupported-entity',
      `${result.unsupported} is not supported; write the character itself or a numeric reference.`,
      span,
    )
  }
  return result.value
}

function invalidExpression(source: string, span: Span): FormatError {
  return new FormatError('invalid-expression', `${source} is not a property path, optionally negated.`, span)
}

function fail(code: string, message: string, start: number, end: number): never {
  throw new FormatError(code, message, { start, end })
}
