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
    expect(['', '/a:b', '#a', '?a=b:c', 'tel:+34', 'HTTPS://a'].every(isSafeAddress)).toBe(true)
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
    expect(result.ok && result.project.components.get('x-a')!.hasRichText).toBe(true)
  })

  it('is reached by the styles of its component only', () => {
    expect(scopeCss('h1 em:hover, h1 b {}', 'x-a', true)).toBe("h1 em:is([data-c-x-a], [data-c-x-a='rich'] *):hover, h1 b[data-c-x-a] {}")
    expect(scopeCss('h1 em {}', 'x-a')).toBe('h1 em[data-c-x-a] {}')
    expect(extendToRichText('h1 a::after, p {}', 'x-a', (selector) => `:global(${selector})`))
      .toBe("h1 a::after, p, :global(h1 a:is([data-c-x-a='rich'] *)::after) {}")
  })
})
