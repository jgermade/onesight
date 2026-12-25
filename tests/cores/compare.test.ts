/**
 * Gives the same input, whole and damaged, to the core in TypeScript and to the one in Rust.
 * It needs `rust/build.sh`; without it there is nothing to compare. `SEED` and `ROUNDS` change the input.
 */
import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import * as typescript from '../../packages/core/src/index.js'
import type { Operation, ProjectSource } from '../../packages/core/src/index.js'
import { loadExamples } from '../../packages/core/test/examples.js'

const isBuilt = existsSync(new URL('../../rust/target/js/onesight_wasm.js', import.meta.url))
/** Out of the reach of the type check, which does not need Rust. */
const adapter = new URL('../../rust/wasm/js/index.ts', import.meta.url).href
const rust = (isBuilt ? await import(/* @vite-ignore */ adapter) : {}) as typeof typescript

type Name = { [K in keyof typeof typescript]: (typeof typescript)[K] extends (...args: never[]) => unknown ? K : never }[keyof typeof typescript]

const rounds = Number(process.env['ROUNDS'] ?? 300)
let seed = Number(process.env['SEED'] ?? 1)
const random = (limit: number): number => {
  seed = (seed * 48271) % 2147483647
  return seed % limit
}
const pick = <T>(list: readonly T[]): T => list[random(list.length)]!

const project = loadExamples()
const names = Object.keys(project.components)
const PIECES = [
  '<', '>', '/', '{', '}', '"', '=', '!', ' ', '\n', ';', ':', '(', ')', '/*', '*/', '.a', '--a: b', '@media x', '!important', 'title', 'é', '<p>x</p>',
  '<slot></slot>', '<template if="a">', '</template>', '',
]

function damage(text: string): string {
  let result = text
  for (let count = random(3); count > 0; count--) {
    const at = random(result.length + 1)
    result = result.slice(0, at) + pick(PIECES) + result.slice(at + random(3))
  }
  return result
}

/** The answer as text, with the keys in order. An error is only an error: each parser words its own. */
function answer(core: typeof typescript, name: Name, args: readonly unknown[]): { text: string; isError: boolean } {
  const sort = (_: string, value: unknown): unknown => {
    if (value instanceof Map || value instanceof Set) return [...value]
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
  }
  try {
    const value = (core[name] as (...args: readonly unknown[]) => unknown)(...args)
    return { text: JSON.stringify(value, sort)?.replace(/(valid JSON: )(?:\\.|[^"\\])*/g, '$1') ?? '', isError: false }
  } catch (error) {
    return { text: (error as Error).message, isError: true }
  }
}

/** A selector that is not valid: the core in Rust finds more of them. */
const isSelector = (text: string): boolean => /invalid-css|Expected a|Unexpected '|Unexpected \\?"/.test(text)

function compare(name: Name, ...args: readonly unknown[]): void {
  const [expected, found] = [answer(typescript, name, args), answer(rust, name, args)]
  if ((expected.isError && found.isError) || isSelector(expected.text) || isSelector(found.text)) return
  expect(found.text, `${name}(${JSON.stringify(args)})`).toBe(expected.text)
}

it.skipIf(!isBuilt)('both cores read and change CSS alike', () => {
  for (let round = 0; round < rounds; round++) {
    const css = damage(pick([project.tokens, ...names.map((name) => project.components[name]!.css)]))
    for (const name of ['styleRules', 'designValues', 'checkCss'] as const) compare(name, css)
    compare('setDesignValue', css, pick(['--space-1', '--color-new']), pick(['1px', null]))
    compare('dropValue', css, '--space-1')
    const declarations = pick([{ gap: '1px' }, { gap: null }, { color: 'red !important', '--a': 'b' }])
    compare('setStyle', css, pick(['.n', '.card', '.badge']), pick([undefined, 'print']), declarations)
  }
})

it.skipIf(!isBuilt)('both cores read, check and change components alike', () => {
  for (let round = 0; round < rounds; round++) {
    const name = pick(names)
    const { html, css, fixtures } = project.components[name]!
    const changed: ProjectSource = { ...project, components: { ...project.components, [name]: { html: damage(html), css, fixtures: damage(fixtures) } } }
    compare('parse', changed.components[name]!.html)
    compare('outline', changed.components[name]!.html)
    compare('validateProject', changed)
    compare('compileProject', changed)
    compare('diffProjects', project, changed)
    const path = (): number[] => Array.from({ length: random(4) }, () => random(3))
    const operation = pick<() => Operation>([
      () => ({ op: 'insert', parent: path(), index: random(3), html: pick(['<p>x</p>', '\n  <div>\n    <i>a</i>\n  </div>\n', 'text']) }),
      () => ({ op: 'move', node: path(), parent: path(), index: random(3) }),
      () => ({ op: 'remove', node: path() }),
      () => ({ op: 'setAttr', node: path(), name: 'class', value: pick(['a', '{title}', true, null]) }),
      () => ({ op: 'setText', node: path(), text: pick(['x', ' {title} ']) }),
      () => ({ op: 'addVariant', prop: pick(['size', 'tone']), value: 'xl', default: 'md', declarations: { gap: '1px' } }),
    ])()
    compare('applyOperations', project, name, [operation])
  }
})
