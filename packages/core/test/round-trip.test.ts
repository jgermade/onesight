import { describe, expect, it } from 'vitest'
import type { Node } from '../src/index.js'
import { FormatError, parse, positionAt, serialize } from '../src/index.js'
import { loadExamples } from './examples.js'

const examples = Object.entries(loadExamples().components)

/** The tree without source text or positions: what the document means. */
function strip(node: Node): Node {
  switch (node.type) {
    case 'text':
      return { type: 'text', value: node.value }
    case 'expression':
      return { type: 'expression', condition: node.condition }
    case 'comment':
      return { type: 'comment', value: node.value }
    case 'element':
      return {
        type: 'element',
        name: node.name,
        attributes: node.attributes.map(({ name, value }) => ({ name, value })),
        children: node.children.map(strip),
      }
  }
}

function errorOf(source: string): FormatError {
  try {
    parse(source)
  } catch (error) {
    if (error instanceof FormatError) return error
    throw error
  }
  throw new Error(`Parsed without errors: ${source}`)
}

describe('parse → serialize', () => {
  it('finds the five examples', () => expect(examples).toHaveLength(5))

  it.each(examples)('keeps %s byte-identical', (_, { html }) => {
    expect(serialize(parse(html))).toBe(html)
  })

  it.each(examples)('keeps the meaning of %s in canonical form', (_, { html }) => {
    const tree = parse(html).map(strip)
    expect(parse(serialize(tree)).map(strip)).toEqual(tree)
  })

  it.each([
    ['quotes and spacing', `<p  class = 'a'\n\tid=b hidden   >x</p\n>`],
    ['entities', '<p title="&quot;&#x41;&amp;">a &amp; b & c &nbsp;&#123;</p>'],
    ['comments', '<!-- <p> {x --><p><!----></p>'],
    ['line endings and BOM', '\uFEFF<p>\r\n  { user.name }\r\n</p>\r\n'],
    ['void elements', '<br><input disabled /><img src=a.png>'],
    ['slots in tables', '<table><slot name="a"></slot><tr><template if="x"><td></td></template></tr></table>'],
    ['SVG names', '<svg viewBox="0 0 1 1"><linearGradient></linearGradient></svg>'],
    ['nested paragraphs', '<p><div><p></p></div></p>'],
  ])('keeps %s', (_, source) => {
    expect(serialize(parse(source))).toBe(source)
  })

  it('never loses a byte or fails in an unexpected way on damaged input', () => {
    let seed = 1
    const random = (limit: number): number => {
      seed = (seed * 48271) % 2147483647
      return seed % limit
    }
    const pieces = ['<', '>', '/', '{', '}', '"', "'", '=', '&', ' ', '\n', '!', '<!--', '-->', '&amp;', 'é', '']
    let parsed = 0
    for (let round = 0; round < 20000; round++) {
      let source = examples[random(examples.length)]![1].html
      for (let edits = 1 + random(2); edits > 0; edits--) {
        const at = random(source.length)
        source = source.slice(0, at) + pieces[random(pieces.length)] + source.slice(at + random(4))
      }
      try {
        const output = serialize(parse(source))
        if (output !== source) expect(output).toBe(source)
        parsed++
      } catch (error) {
        if (!(error instanceof FormatError)) throw error
      }
    }
    expect(parsed).toBeGreaterThan(1000)
  })
})

describe('canonical form', () => {
  it('escapes what would change the meaning', () => {
    const nodes: Node[] = [{
      type: 'element',
      name: 'p',
      attributes: [{ name: 'title', value: { kind: 'static', value: '"{a}" & <b>' } }],
      children: [{ type: 'text', value: '{a} & <b>\u00a0&lt;' }],
    }]
    const source = '<p title="&quot;&#123;a&#125;&quot; &amp; <b>">&#123;a&#125; &amp; &lt;b&gt;&nbsp;&amp;lt;</p>'
    expect(serialize(nodes)).toBe(source)
    expect(parse(source).map(strip)).toEqual(nodes)
  })

  it('reprints only the attribute that changed', () => {
    const [node] = parse(`<p  class='a'   id=b ></p >`)
    if (node?.type !== 'element') throw new Error('Expected an element')
    const attributes = [{ name: 'class', value: { kind: 'static', value: 'z' } } as const, node.attributes[1]!]
    expect(serialize([{ ...node, attributes }])).toBe(`<p class="z"   id=b ></p >`)
  })
})

describe('syntax errors', () => {
  it.each([
    ['<p>', 'unclosed-element'],
    ['<p></b>', 'mismatched-close'],
    ['</p>', 'unexpected-close'],
    ['<br></br>', 'unexpected-close'],
    ['<slot />', 'self-closing'],
    ['<p a="1" a="2"></p>', 'duplicate-attribute'],
    ['<p :a="1"></p>', 'invalid-attribute-name'],
    ['<p class="card {size}"></p>', 'mixed-attribute'],
    ['<p class="{a + b}"></p>', 'invalid-expression'],
    ['{users[0]}', 'invalid-expression'],
    ['{}', 'invalid-expression'],
    ['a { b', 'unbalanced-brace'],
    ['1 < 2', 'invalid-tag'],
    ['<!DOCTYPE html>', 'invalid-tag'],
    ['<!-- a', 'unclosed-comment'],
    ['&copy;', 'unsupported-entity'],
    ['<script>if (a) { b }</script>', 'forbidden-element'],
  ])('%s → %s', (source, code) => {
    expect(errorOf(source).diagnostic.code).toBe(code)
  })

  it('points at the error', () => {
    const source = '<p>\n  {a b}\n</p>'
    expect(positionAt(source, errorOf(source).diagnostic.span!.start)).toEqual({ line: 2, column: 3 })
  })
})
