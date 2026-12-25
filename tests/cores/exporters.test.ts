/**
 * Exports the same components in TypeScript and in Rust, as they are and with pieces added where
 * frameworks disagree. It needs `rust/build.sh`; without it there is nothing to compare.
 * `SEED` and `ROUNDS` change the input, and `PROJECT` is another directory of components.
 */
import { existsSync } from 'node:fs'
import { exportAstro } from '@onesight/export-astro'
import { exportJq79 } from '@onesight/export-jq79'
import { exportReact } from '@onesight/export-react'
import { exportSvelte } from '@onesight/export-svelte'
import { exportVue } from '@onesight/export-vue'
import { expect, it } from 'vitest'
import { compileProject } from '../../packages/core/src/index.js'
import type { ComponentSource, ProjectSource } from '../../packages/core/src/index.js'
import { loadExamples } from '../../packages/core/test/examples.js'
import { loadProject } from '../../packages/mcp/src/files.js'
import { STRESS, STRESS_TYPES } from '../parity/stress.js'

const EXPORTERS = { exportVue, exportReact, exportSvelte, exportJq79, exportAstro }

// With `ONESIGHT_CORE=rust`, the exporters above are already the ones in Rust.
const canCompare = existsSync(new URL('../../rust/target/js/onesight_wasm.js', import.meta.url)) && process.env['ONESIGHT_CORE'] !== 'rust'
/** Out of the reach of the type check, which does not need Rust. */
const adapter = new URL('../../rust/wasm/js/index.ts', import.meta.url).href
const rust = (canCompare ? await import(/* @vite-ignore */ adapter) : {}) as typeof EXPORTERS & { compileProject: typeof compileProject }

const rounds = Number(process.env['ROUNDS'] ?? 100)
let seed = Number(process.env['SEED'] ?? 1)
const random = (limit: number): number => {
  seed = (seed * 48271) % 2147483647
  return seed % limit
}
const pick = <T>(list: readonly T[]): T => list[random(list.length)]!

/** Compares the code for every framework, if the project is valid. */
function compare(source: ProjectSource): boolean {
  const [expected, found] = [compileProject(source), rust.compileProject(source)]
  expect(found.ok).toBe(expected.ok)
  if (!expected.ok || !found.ok) return false
  for (const name of Object.keys(EXPORTERS) as (keyof typeof EXPORTERS)[]) {
    const [before, after] = [EXPORTERS[name](expected.project), rust[name](found.project)]
    expect(Object.keys(after.files)).toEqual(Object.keys(before.files))
    for (const [path, code] of Object.entries(before.files)) expect(after.files[path], path).toBe(code)
    expect(after.warnings).toEqual(before.warnings)
  }
  return true
}

const examples = loadExamples()
const project: ProjectSource = process.env['PROJECT'] ? await loadProject(process.env['PROJECT'])
  : { ...examples, types: examples.types + STRESS_TYPES, components: { ...examples.components, ...STRESS } }

/** Props that the pieces use, whose names nothing else has. */
const TYPES = `
export interface Zed { id: string; label?: string; on: boolean; notes?: RichBlocks; next?: Zed; list?: Zed[] }
export interface ZLeafProps { id: string }
`
const PROPS = `zText: string = 'its "a" &'; zFlag?: boolean; zOn: boolean = true; zCount: number = -1.50; zItem?: Zed; zList?: Zed[]; zRich?: RichText; zLeaf?: ZLeafProps[]; event?: string`
const LEAF: ComponentSource = {
  html: `<template component="z-leaf" props="label?: string; value: number = 0; isOpen?: boolean; title?: string">
  <li class="leaf  item" on-click="pick(value)"><slot>none</slot><slot name="endPart"></slot><button on-click="click()" on-blur="leave(label)">x</button></li>
</template>`,
  css: '.leaf { top: 0 }\nli + li { top: 1px }\n.leaf:first-child { top: 2px }\n.item  ~  .item { top: 3px }\n',
  fixtures: '{ "default": { "props": {} } }',
}

const TEXTS = [
  'a', ' ', '  ', '\n', ' b ', '&#123;&#123;', '&#125;&#125;', '&lt;', '&amp;', '&nbsp;', '&#123;', '&#125;', '`$&#123;x&#125;`', '\\', '"', "'", '\t', 'é😀', '-', '{zText}', '{zItem.label}',
  '{zItem.next.next.label}', '{zCount}',
]
const BLOCKS: readonly ((content: () => string) => string)[] = [
  (content) => `<p>${content()}</p>`,
  (content) => `<div class="a b" title="{zText}" hidden="{zFlag}">${content()}</div>`,
  (content) => `<section>\n  ${content()}\n  ${content()}\n</section>`,
  (content) => `<pre>\n${content()}</pre>`,
  (content) => `<span title="a &quot;b&quot; &amp; &#123;&#123;c&#125;&#125; \\ &nbsp;" data-x="{!zFlag}" aria-label="{zItem.label}" tabindex="-1">${content()}</span>`,
  (content) => `<template if="zFlag">${content()}</template>`,
  (content) => `<template if="!zItem.on">\n  ${content()}\n  ${content()}\n</template>`,
  (content) => `<template each="event of zList" key="event.id">${content()}<b>{event.label}</b></template>`,
  (content) => `<template each="one of zItem.next.list" key="one.id">\n  <i on-click="go(one)">${content()}</i>\n</template>`,
  () => '<template each="one of zList" key="one.id">{one.id}, `$&#123;&#123;&#123; \\</template>',
  (content) => `<z-leaf label="a &quot;" value="2" is-open>${content()}</z-leaf>`.replace(' is-open', pick([' isOpen="true"', ' isOpen="{zFlag}"', ''])),
  (content) => `<z-leaf title="{zText}" label="{zItem.label}" on-pick="step($value)">\n  <template slot="endPart">${content()}</template>\n  ${content()}\n</z-leaf>`,
  (content) => `<z-leaf on-leave="go(zItem)"><template slot="endPart">${content()}</template></z-leaf>`,
  (content) => `<z-leaf value="{zCount}" on-click="done()"><template if="zOn">${content()}</template></z-leaf>`,
  (content) => `<table><tbody><template each="one of zList" key="one.id"><tr><td>${content()}</td></tr><tr><td></td></tr></template></tbody></table>`,
  (content) => `<select value="{zText}" on-change="input($value)"><option value="a">${content()}</option><option value="{zText}">b</option><option>c</option></select>`,
  () => '<select value="a"><template if="zOn"><option value="a">a</option></template></select>',
  () => `<input type="${pick(['text', 'checkbox', 'submit'])}" value="${pick(['a "', '{zText}'])}" maxlength="${pick(['3', '1e3', '-2.5', '.5'])}" ${pick(['', 'checked', 'checked="{zOn}"', 'on-input="input($value)"', 'on-change="input($value)"', 'on-change="check($checked)"'])}>`.replace('a "', 'a &quot;'),
  () => `<textarea rows="2" value="${pick(['a &lt; &#123;&#123; &#125;&#125;', '{zText}'])}" on-change="input($value)"></textarea>`,
  () => '<div>{zRich}</div>',
  () => '<div>{zItem.notes}</div>',
  () => '<video playsinline="{zFlag}" muted loop="{zOn}" on-timeupdate="done()" on-dblclick="done()" on-fullscreenchange="done()"></video>',
  () => '<svg viewBox="0 0 1 1" stroke-width="2" xlink:href="#a"><path d="M0 0"></path></svg>',
  (content) => `<form on-submit="done()"><label for="a" class="x">${content()}</label><br><img src="a.png" srcset="a.png 1x"></form>`,
]

function content(depth: number): string {
  const inside = (): string => (depth === 0 ? pick(TEXTS) : content(depth - 1))
  return Array.from({ length: random(4) }, () => (random(3) === 0 ? pick(TEXTS) : pick(BLOCKS)(inside))).join(pick(['', '\n  ', ' ']))
}

it.skipIf(!canCompare)('both print the same code', () => {
  expect(compare(project)).toBe(true)
})

it.skipIf(!canCompare)('both print the same code with pieces that frameworks read in their own way', () => {
  const names = Object.keys(project.components)
  let compared = 0
  for (let round = 0; round < rounds; round++) {
    const name = pick(names)
    const own = project.components[name]!
    const [, start, props = '', end, rest] = /^([^]*?<template component="[^"]*")(?: props="([^"]*)")?([^>]*>)([^]*)$/.exec(own.html)!
    const places = [...rest!.matchAll(/>(?=\s*<\/?(?:div|p|section|li|header|span|article|button|template|slot|h\d))/g)].map(({ index }) => index + 1)
    const at = places.length > 0 ? pick(places) : rest!.length
    // The quotes of the attribute, as entities.
    const added = PROPS.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    const html = `${start} props="${[props.trim().replace(/;$/, ''), added].filter((part) => part !== '').join('; ')}"${end}${rest!.slice(0, at)}${content(3)}${rest!.slice(at)}`
    const css = `${own.css}\n.a , .b > i { top: 0 }\n${pick(['', '.leaf { left: 0 }\n', 'li { left: 0 }\n', 'p em, a { left: 0 }\n'])}`
    if (compare({ ...project, types: project.types + TYPES, components: { ...project.components, 'z-leaf': LEAF, [name]: { ...own, html, css } } })) compared++
  }
  // The rest had a piece in a place where the format does not allow it.
  expect(compared).toBeGreaterThan(rounds / 4)
  console.info(`${compared} of ${rounds} projects were valid`)
})
