import { describe, expect, it } from 'vitest'
import type { ModelNode } from './rust.js'
import { checkCss, compileProject, compileStatic, printAccess, scopeCss, selectorsMatching } from './rust.js'
import { loadExamples } from './examples.js'

/** Compact notation: text as is, elements as `<name …>`. */
const show = (nodes: readonly ModelNode[]): string =>
  nodes.map((node) => {
    if (node.kind === 'text') return node.value
    return node.kind === 'element' ? `<${node.name}${node.children.length > 0 ? ' ' : ''}${show(node.children)}>` : node.kind
  }).join('')

describe('whitespace', () => {
  it.each([
    ['<p>\n  <b></b>\n  <i></i>\n</p>', '<p <b><i>>'],
    ['<p><b></b> <i></i></p>', '<p <b> <i>>'],
    ['<p>\n  a\n  b <i></i>\n</p>', '<p  a b <i>>'],
    ['<p>a <!-- c --> b</p>', '<p a b>'],
    ['<p><b></b> <!-- c -->\n<i></i></p>', '<p <b><i>>'],
    ['<p>&nbsp; &nbsp;</p>', '<p \u00a0 \u00a0>'],
    ['<pre>\n a\n  <b> c </b>\n</pre>', '<pre  a\n  <b  c >\n>'],
  ])('%j', (html, expected) => expect(show(compileStatic(html))).toBe(expected))
})

describe('scopeCss', () => {
  it.each([
    ['.a{}', '.a[data-c-x-y]{}'],
    ['.a > li, b:hover{}', '.a > li[data-c-x-y], b[data-c-x-y]:hover{}'],
    ['.a::before{}', '.a[data-c-x-y]::before{}'],
    ['.a :hover{}', '.a [data-c-x-y]:hover{}'],
    ['.a:not(.b .c){}', '.a[data-c-x-y]:not(.b .c){}'],
    ["@media (width > 1px) { .a[data-v='1'] {} }", "@media (width > 1px) { .a[data-v='1'][data-c-x-y] {} }"],
    ['@keyframes in { from {} 50% {} } .a{animation: in 1s ease-in}', '@keyframes in-x-y { from {} 50% {} } .a[data-c-x-y]{animation: in-x-y 1s ease-in}'],
  ])('%s', (css, expected) => expect(scopeCss(css, 'x-y')).toBe(expected))
})

describe('CSS checks', () => {
  it.each(['.a {', '.a { color red }', '.a[ {}'])('rejects %s', (css) => expect(() => checkCss(css)).toThrow())

  it('finds the selectors that may match an element', () => {
    const css = '.a button {} button.b {} .c, * {} #d {} button .e {} .c:hover {}'
    expect(selectorsMatching(css, 'button', ['c'])).toEqual(['.a button', '.c', '*', '.c:hover'])
  })
})

describe('compileProject', () => {
  it('compiles the examples', () => {
    const result = compileProject(loadExamples())
    expect(result.ok && [...result.project.components.keys()]).toHaveLength(5)
  })

  it('marks the steps of a path that may be missing', () => {
    const result = compileProject({
      types: 'export interface User { name: string; boss?: User }',
      tokens: '',
      components: {
        'x-a': {
          html: '<template component="x-a" props="user: User"><b>{user.boss.name.length}</b></template>',
          css: '',
          fixtures: '{"default":{"props":{"user":{"name":"a"}}}}',
        },
      },
    })
    const root = result.ok && result.project.components.get('x-a')!.root
    const node = root && root.kind === 'element' && root.children[0]
    expect(node && node.kind === 'expression' && printAccess(node.path)).toBe('user.boss?.name?.length')
  })

  it('returns the diagnostics of an invalid project', () => {
    const examples = loadExamples()
    const result = compileProject({ ...examples, tokens: ':root {' })
    expect(!result.ok && result.diagnostics.map(({ code, file }) => [code, file])).toEqual([['invalid-css', 'tokens.css']])
  })
})
