import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { compileProject } from '@onesight/core'
import { exportReact } from '@onesight/export-react'
import { exportVue } from '@onesight/export-vue'
import type { Browser, Page as BrowserPage } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadExamples } from '../../packages/core/test/examples.js'
import type { Target } from './bundle.js'
import { bundle, previewEntry, reactEntry, root, vueEntry, writeFiles } from './bundle.js'
import { withCases } from './cases.js'
import { STRESS, STRESS_TYPES } from './stress.js'

const examples = loadExamples()
const { project, cases } = withCases({
  types: examples.types + STRESS_TYPES,
  tokens: examples.tokens,
  components: { ...examples.components, ...STRESS },
})
const compiled = compileProject(project)
if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics, null, 2))
const events = Object.fromEntries([...compiled.project.components].map(([name, model]) => [name, [...model.events.keys()]]))
const vue = exportVue(compiled.project)
const react = exportReact(compiled.project)
const TARGETS: readonly Target[] = ['preview', 'vue', 'react']

let browser: Browser
const pages = {} as Record<Target, BrowserPage>
const messages: Record<Target, string[]> = { preview: [], vue: [], react: [] }
let reactDirectory: string

beforeAll(async () => {
  reactDirectory = writeFiles('react', react.files)
  const bundles = {
    preview: await bundle('preview', writeFiles('preview', { 'empty.txt': '' }), previewEntry(project)),
    vue: await bundle('vue', writeFiles('vue', vue.files), vueEntry(cases)),
    react: await bundle('react', reactDirectory, reactEntry(cases, events)),
  }
  browser = await chromium.launch()
  for (const target of TARGETS) {
    const page = await browser.newPage({ viewport: { width: 700, height: 700 } })
    page.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) messages[target].push(message.text())
    })
    page.on('pageerror', (error) => messages[target].push(String(error)))
    await page.setContent('<!DOCTYPE html><html><head></head><body><div id="app"></div></body></html>')
    // The preview adds its own styles.
    if (bundles[target].style) await page.addStyleTag({ content: bundles[target].style })
    await page.addScriptTag({ content: bundles[target].script })
    pages[target] = page
  }
}, 120_000)

afterAll(() => browser?.close())

interface Shot {
  readonly dom: string
  readonly image: string
  readonly events: readonly string[]
}

async function capture(target: Target, name: string, props: unknown, slots: unknown = {}): Promise<Shot> {
  const page = pages[target]
  messages[target].length = 0
  const dom = await page.evaluate(async ({ name, props, slots }) => {
    const element = document.querySelector('#app')!
    const state = window as unknown as { log: string[]; mount: (...args: unknown[]) => unknown }
    state.log = []
    await state.mount(name, props, element, (event: string, value: unknown) => state.log.push(`${event}: ${JSON.stringify(value)}`), slots)

    /** The DOM as text, without comments, scope marks or how a field got its value. */
    const print = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return (node as Text).data
      if (!(node instanceof Element)) return ''
      const field = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement
      const attributes = [...node.attributes]
        .filter(({ name }) => !/^data-[vc]-/.test(name) && !(field && ['value', 'checked'].includes(name)))
        .map(({ name, value }) => ` ${name}=${JSON.stringify(value)}`).sort()
      const state = field ? ` [${node.value}|${node instanceof HTMLInputElement && node.checked}]` : ''
      const content = node instanceof HTMLTextAreaElement ? '' : [...node.childNodes].map(print).join('')
      return `<${node.namespaceURI!.at(-1)}:${node.localName}${attributes.join('')}${state}>${content}</>`
    }
    return [...element.childNodes].map(print).join('')
  }, { name, props, slots })
  const image = (await page.screenshot({ animations: 'disabled' })).toString('base64')

  const log = await page.evaluate(() => {
    const element = document.querySelector('#app')!
    for (const button of element.querySelectorAll('button')) button.click()
    for (const field of element.querySelectorAll('input, textarea, select')) {
      if (field instanceof HTMLInputElement && field.type === 'checkbox') {
        field.click()
        continue
      }
      ;(field as HTMLElement).focus()
      // The native setter: React overrides the one on the element to track changes.
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!
      setter.call(field, field instanceof HTMLSelectElement ? 'a' : '42')
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new Event('change', { bubbles: true }))
      ;(field as HTMLElement).blur()
    }
    return (window as unknown as { log: string[] }).log
  })
  return { dom, image, events: log }
}

/**
 * Chromium paints rounded corners up to 2 levels (of 255) differently between two
 * captures of the same page, so equal pixels are pixels this close.
 */
const NOISE = 3

/** Largest difference in any channel of any pixel. */
async function pixelDifference(a: string, b: string): Promise<number> {
  if (a === b) return 0
  return pages.preview.evaluate(async (images) => {
    const [first, second] = await Promise.all(images.map(async (data) => {
      const image = new Image()
      image.src = `data:image/png;base64,${data}`
      await image.decode()
      const canvas = new OffscreenCanvas(image.width, image.height)
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      return context.getImageData(0, 0, image.width, image.height).data
    }))
    return first!.reduce((largest, value, index) => Math.max(largest, Math.abs(value - second![index]!)), 0)
  }, [a, b])
}

describe.each(cases)('$title', ({ component, wrapper, props, slots }) => {
  it('looks and behaves the same in the preview, Vue and React', async () => {
    const preview = await capture('preview', wrapper, props)
    expect(preview.dom).not.toBe('')
    for (const target of ['vue', 'react'] as const) {
      const shot = await capture(target, wrapper, props)
      expect(messages[target], `${target} warnings`).toEqual([])
      expect(shot.dom, `${target} DOM`).toBe(preview.dom)
      expect(shot.events, `${target} events`).toEqual(preview.events)
      expect(await pixelDifference(shot.image, preview.image), `${target} pixels`).toBeLessThanOrEqual(NOISE)
    }
    expect(messages.preview).toEqual([])
  })

  it('renders fixture slots like slot content', async () => {
    const wrapped = await capture('preview', wrapper, props)
    const direct = await capture('preview', component, props, slots)
    expect(`<l:div>${direct.dom}</>`).toBe(wrapped.dom)
  })
})

describe('the comparison itself', () => {
  it('sees pixels, DOM and events', async () => {
    const [plain, open] = cases.filter(({ component }) => component === 'x-box')
    const before = await capture('vue', plain!.wrapper, plain!.props)
    const after = await capture('vue', open!.wrapper, open!.props)
    expect(await pixelDifference(before.image, after.image)).toBeGreaterThan(50)
    expect(after.dom).not.toBe(before.dom)
    expect(before.events).toEqual(['toggle: undefined', 'step: 0'])
    expect(after.events).toEqual(['toggle: true', 'step: 3'])
  })

  it('sees field values and form events', async () => {
    const form = cases.find(({ component }) => component === 'x-form')!
    const { dom, events } = await capture('react', form.wrapper, form.props)
    expect(dom).toContain('[abc|false]')
    expect(new Set(events.map((event) => event.split(':')[0]))).toEqual(
      new Set(['save', 'enter', 'typed', 'exit', 'check', 'choose', 'note2']),
    )
    expect(events).toContain('typed: "42"')
    expect(events).toContain('check: false')
  })
})

describe('an empty slot wrapper', () => {
  it.each(TARGETS)('is hidden with :empty in %s', async (target) => {
    const [unfilled, filled] = cases.filter(({ component }) => component === 'x-footer')
    const display = (): Promise<string> => pages[target].evaluate(() => getComputedStyle(document.querySelector('footer')!).display)
    await capture(target, unfilled!.wrapper, unfilled!.props)
    expect(await display()).toBe('none')
    await capture(target, filled!.wrapper, filled!.props)
    expect(await display()).toBe('block')
  })
})

describe('exported code', () => {
  it('type-checks in React with strict settings', () => {
    writeFileSync(join(reactDirectory, 'css.d.ts'), `declare module '*.css'\n`)
    writeFileSync(join(reactDirectory, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        strict: true, noUnusedLocals: true, noUnusedParameters: true, noEmit: true, jsx: 'react-jsx', target: 'ES2023',
        lib: ['ES2023', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'Bundler', types: [], skipLibCheck: true,
      },
      include: ['*/*.tsx', 'css.d.ts'],
    }))
    try {
      execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', reactDirectory], { encoding: 'utf8' })
    } catch (error) {
      expect.fail((error as { stdout: string }).stdout)
    }
  })

  it('reports where a framework cannot follow the format', () => {
    expect([...react.warnings, ...vue.warnings]).toEqual([])
    const fixtures = JSON.stringify({ default: { props: {} } })
    const result = compileProject({
      types: '',
      tokens: '',
      components: {
        'x-child': { html: '<template component="x-child"><b class="c"></b></template>', css: '', fixtures },
        'x-parent': {
          html: `<template component="x-parent"><div>
            <x-child></x-child><input on-change="a()"><input type="checkbox" on-change="a()"><i on-fullscreenchange="b()"></i>
          </div></template>`,
          css: '.c { color: red } i { color: red }',
          fixtures,
        },
      },
    })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    expect(exportVue(result.project).warnings).toEqual([
      'x-parent: in Vue, ".c" may also style the root element of x-child.',
    ])
    expect(exportReact(result.project).warnings).toEqual([
      'x-parent: React fires "change" on <input> with every keystroke; "a" is called more often.',
      'x-parent: React has no "fullscreenchange" event; "b" is never called from <i>.',
    ])
  })
})
