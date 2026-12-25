import { describe, expect, it } from 'vitest'
import type { ProjectSource } from '../src/index.js'
import { compileProject, extendToRichText, isSafeAddress, richTextProblem, scopeCss, validateProject } from '../src/index.js'

const project = (html: string, props: unknown, types = ''): ProjectSource => ({
  types, tokens: '', components: { 'x-a': { html, css: '', fixtures: JSON.stringify({ default: { props } }) } },
})
const errors = (source: ProjectSource): string[] => validateProject(source).diagnostics.map(({ code }) => code)

describe('rich text', () => {
  it.each([
    'plain', 'R&D &copy; a > b', 'a<br>b<br />c<br/>', '<em>a <strong>b</strong></em>', '<a href="/x#y">z</a>',
    '<a href="https://a.b/?q=1&amp;r=2" target="_blank" rel="noopener">z</a>', '<a href="mailto:a@b.c">z</a>', '<a href="{url}">z</a>',
  ])('accepts %s', (text) => expect(richTextProblem(text)).toBeUndefined())

  it.each([
    'a < b', '<script>x</script>', '<img src=x onerror=y>', '<em class="x">a</em>', '<em>a', 'a</em>', '<em><strong>a</em></strong>',
    '<a>x</a>', '<a href="/" onclick="x()">x</a>', "<a href='/'>x</a>", '<a href="/"><a href="/">x</a></a>', '<!-- a -->', '<EM>a</EM>',
    '<a href="javascript:alert(1)">x</a>', '<a href="JavaScript:x">x</a>', '<a href=" javascript:x">x</a>', '<a href="java\nscript:x">x</a>',
    '<a href="javascript&colon;x">x</a>', '<a href="&#106;avascript:x">x</a>', '<a href="data:text/html,x">x</a>',
    '<a href="/" href="javascript:x">x</a>', '<br onclick="x">', '<svg/onload=x>', '<em/onclick=x>a</em>',
  ])('refuses %s', (text) => expect(richTextProblem(text)).toBeDefined())

  it('knows where a link may go', () => {
    expect(['', '/a:b', '#a', '?a=b:c', 'tel:+34', 'HTTPS://a', '{link:legal}'].every(isSafeAddress)).toBe(true)
    expect(['vbscript:x', 'blob:x', '\u0001javascript:x', 'a"b'].some(isSafeAddress)).toBe(false)
  })

  it('is the only content of an HTML element', () => {
    const template = (body: string): string => `<template component="x-a" props="title: RichText">${body}</template>`
    const props = { title: 'a <em>b</em>' }
    expect(errors(project(template('<h1> {title} </h1>'), props))).toEqual([])
    expect(errors(project(template('<h1><b>x</b>{title}</h1>'), props))).toEqual(['misplaced-rich-text'])
    expect(errors(project(template('<h1><template if="title">{title}</template></h1>'), props))).toEqual(['misplaced-rich-text'])
    expect(errors(project(template('<svg><text>{title}</text></svg>'), props))).toEqual(['misplaced-rich-text'])
    expect(errors(project(template('<h1 title="{title}"></h1>'), props))).toEqual(['invalid-attribute'])
    expect(errors(project(template('<h1>{title}</h1>'), { title: '<b>x</b>' }))).toEqual(['invalid-fixture'])
  })

  it('declares its type for the exported code', () => {
    const html = '<template component="x-a" props="p: P"><p>{p.bio}</p></template>'
    const result = compileProject(project(html, { p: { bio: 'x' } }, 'export interface P { bio: RichText }\n'))
    expect(result.ok && result.project.types).toContain('export type RichText = string')
    expect(result.ok && result.project.components.get('x-a')!.rich).toEqual(['rich'])
  })

  it('is reached by the styles of its component only', () => {
    expect(scopeCss('h1 em:hover, h1 b {}', 'x-a', ['rich'])).toBe("h1 em:is([data-c-x-a], [data-c-x-a='rich'] *):hover, h1 b[data-c-x-a] {}")
    expect(scopeCss('h1 em {}', 'x-a')).toBe('h1 em[data-c-x-a] {}')
    expect(extendToRichText('h1 a::after, p {}', 'x-a', ['rich'], (selector) => `:global(${selector})`))
      .toBe("h1 a::after, p, :global(h1 a:is([data-c-x-a='rich'] *)::after) {}")
  })
})

describe('rich blocks', () => {
  const problem = (text: string): string | undefined => richTextProblem(text, 'blocks')

  it.each([
    '', '<p>a</p>', '<p>a <code>b</code></p>\n\n<h2>c</h2>\n<ul>\n<li>d</li><li>e<ul><li>f</li></ul></li></ul>', '<ol><li><p>a</p><p>b</p></li></ol>',
    '<dl>\n<dt>a</dt><dd><a href="mailto:{x}">{x}</a></dd></dl>', '<blockquote><p>a<br>b</p></blockquote>',
  ])('accepts %s', (text) => expect(problem(text)).toBeUndefined())

  it.each([
    'a', '<p>a</p> b', 'a <p>b</p>', '<em>a</em>', '<p>a', '<p>a</li>', '<p><p>a</p></p>', '<p><ul><li>a</li></ul></p>', '<li>a</li>', '<ul>a</ul>',
    '<ul><li>a</li>b</ul>', '<ul><p>a</p></ul>', '<dl><li>a</li></dl>', '<h1>a</h1>', '<p class="a">b</p>', '<div>a</div>', '<p/>', '<em><p>a</p></em>',
    '<h2><p>a</p></h2>', '<blockquote>a</blockquote>', '<script>a</script>', '<p><a href="javascript:x">a</a></p>', '<p onclick="x">a</p>', '<br>',
  ])('refuses %s', (text) => expect(problem(text)).toBeDefined())

  it('is the only content of an element that may hold blocks', () => {
    const template = (body: string): string => `<template component="x-a" props="body: RichBlocks">${body}</template>`
    expect(errors(project(template('<div>{body}</div>'), { body: '<p>a</p>' }))).toEqual([])
    expect(errors(project(template('<p>{body}</p>'), { body: '<p>a</p>' }))).toEqual(['misplaced-rich-text'])
    expect(errors(project(template('<div>x {body}</div>'), { body: '<p>a</p>' }))).toEqual(['misplaced-rich-text'])
    expect(errors(project(template('<div>{body}</div>'), { body: 'a' }))).toEqual(['invalid-fixture'])
  })

  it('is not a rich text, and has its own type and styles', () => {
    const html = '<template component="x-a" props="body: RichBlocks; title: RichText"><div><h2>{title}</h2><div>{body}</div></div></template>'
    const result = compileProject(project(html, { body: '<p>a</p>', title: 'a' }))
    expect(result.ok && result.project.types.match(/export type \w+/g)).toEqual(['export type RichText', 'export type RichBlocks'])
    expect(result.ok && result.project.components.get('x-a')!.rich).toEqual(['blocks', 'rich'])
    expect(scopeCss('p {} em {}', 'x-a', ['blocks', 'rich']))
      .toBe("p:is([data-c-x-a], [data-c-x-a='blocks'] *) {} em:is([data-c-x-a], [data-c-x-a='blocks'] *, [data-c-x-a='rich'] *) {}")
  })
})
