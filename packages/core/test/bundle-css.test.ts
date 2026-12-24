import { describe, expect, it } from 'vitest'
import { bundleCss } from '../src/index.js'

async function bundle(files: Record<string, string>): Promise<{ css: string; problems: string[] }> {
  const problems: string[] = []
  const css = await bundleCss({ path: 'main.css', css: files['main.css']! }, {
    open: async (address) => (files[address] === undefined ? undefined : { path: address, css: files[address]! }),
    address: (address, from) => `<${from}>${address}`,
    onProblem: (message) => problems.push(message),
  })
  return { css: css.replace(/\{(?=\S)/g, '{ ').replace(/\s+/g, ' ').trim(), problems }
}

describe('bundleCss', () => {
  it('puts each imported file in its place, in order', async () => {
    const { css, problems } = await bundle({
      'main.css': `@charset "utf-8"; @import 'a.css'; @import url(b.css); @import url("c.css"); p { color: red }`,
      'a.css': `@import "b.css"; a { b: c }`, 'b.css': 'b { b: c }', 'c.css': 'c { b: c }',
    })
    expect(css).toBe('b { b: c } a { b: c } b { b: c } c { b: c } p { color: red }')
    expect(problems).toEqual([])
  })

  it('keeps the conditions and layers of an import', async () => {
    const { css } = await bundle({
      'main.css': `@import "a.css" screen and (min-width: 1px); @import "a.css" layer(base) supports(display: grid) print; @import "a.css" layer;`,
      'a.css': 'a { b: c }',
    })
    expect(css).toBe(
      '@media screen and (min-width: 1px) { a { b: c } } ' +
      '@layer base { @supports (display: grid) { @media print { a { b: c } } } } @layer { a { b: c } }',
    )
  })

  it('rewrites relative addresses from the file that has them, and no others', async () => {
    const { css } = await bundle({
      'main.css': `@import "a.css"; a { background: url(x.png), url('/y.png'), url(data:image/png;base64,AA==), url(#z), url(https://e.com/i.png) }`,
      'a.css': `@font-face { src: url("./f.woff2") format("woff2") }`,
    })
    expect(css).toBe(
      `@font-face { src: url("<a.css>./f.woff2") format("woff2") } ` +
      `a { background: url("<main.css>x.png"), url('/y.png'), url(data:image/png;base64,AA==), url(#z), url(https://e.com/i.png) }`,
    )
  })

  it('does not follow a circle, and tells what it cannot use', async () => {
    const { css, problems } = await bundle({
      'main.css': `@import "a.css"; @import "no.css"; @import "https://e.com/f.css"; @import "bad.css"; p { color: red }`,
      'a.css': '@import "main.css"; a { b: c }', 'bad.css': 'a {',
    })
    expect(css).toBe('a { b: c } p { color: red }')
    expect(problems).toEqual([
      'main.css: there is no file for @import "no.css".',
      'main.css: "https://e.com/f.css" is not loaded, because it is on the network.',
      'bad.css: Unclosed block (line 1).',
    ])
  })
})
