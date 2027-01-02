import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page as BrowserPage } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadExamples } from '../../packages/core/test/examples.js'
import { compileProject, exportTo } from '../../packages/core/test/rust.js'
import type { Target } from './bundle.js'
import { SAME_PIXELS, buildAstro, bundle, jq79Entry, previewEntry, reactEntry, root, svelteEntry, vueEntry, writeFiles } from './bundle.js'
import { withCases } from './cases.js'
import { STRESS, STRESS_TYPES } from './stress.js'

const examples = loadExamples()
const { project, cases } = withCases({
  types: examples.types + STRESS_TYPES,
  tokens: examples.tokens,
  views: JSON.stringify({ start: 'person', views: { detail: { path: '/d/{id}', params: ['id', 'n'] } } }),
  components: { ...examples.components, ...STRESS },
})
const compiled = compileProject(project)
if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics, null, 2))
const events = Object.fromEntries([...compiled.project.components].map(([name, model]) => [name, [...model.events.keys()]]))
const vue = exportTo('vue', project)
const react = exportTo('react', project)
const svelte = exportTo('svelte', project)
const jq79 = exportTo('jq79', project)
const astro = exportTo('astro', project)
const TARGETS: readonly Target[] = ['preview', 'vue', 'react', 'svelte', 'jq79', 'astro']

/** Slots in a table need a version of jq79 later than 0.9.2. With it, this set can be empty. */
const JQ79_CANNOT = new Set(['invoice-table', 'x-terms'])

let browser: Browser
const pages = {} as Record<Target, BrowserPage>
const messages: Record<Target, string[]> = { preview: [], vue: [], react: [], svelte: [], jq79: [], astro: [] }
let reactDirectory: string

beforeAll(async () => {
  reactDirectory = writeFiles('react', react.files)
  const bundles = {
    preview: await bundle('preview', writeFiles('preview', { 'empty.txt': '' }), previewEntry(project)),
    vue: await bundle('vue', writeFiles('vue', vue.files), vueEntry(cases)),
    react: await bundle('react', reactDirectory, reactEntry(cases, events)),
    svelte: await bundle('svelte', writeFiles('svelte', svelte.files), svelteEntry(cases, events)),
    jq79: await bundle('jq79', writeFiles('jq79', jq79.files), jq79Entry(cases, events)),
    astro: await buildAstro(astro.files, cases),
  }
  browser = await chromium.launch(SAME_PIXELS)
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
  /** What is seen after using all of it. */
  readonly after: string
}

async function capture(target: Target, name: string, props: unknown, slots: unknown = {}, isJoined = false): Promise<Shot> {
  const page = pages[target]
  messages[target].length = 0
  const dom = await page.evaluate(async ({ name, props, slots, isJoined }) => {
    const element = document.querySelector('#app')!
    const state = window as unknown as { log: string[]; mount: (...args: unknown[]) => unknown }
    state.log = []
    await state.mount(name, props, element, (event: string, value: unknown) => state.log.push(`${event}: ${JSON.stringify(value)}`), slots)
    if (isJoined) element.normalize()

    /** The DOM as text, without comments, scope marks, boxes of jq79 or how a field got its value. */
    const print = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return (node as Text).data
      if (!(node instanceof Element)) return ''
      // jq79 renders each component in a box, which its styles make invisible.
      if (node.hasAttribute('data-c79-box')) return [...node.childNodes].map(print).join('')
      const field = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement
      const attributes = [...node.attributes]
        .filter(({ name, value }) => !/^data-([vc]-|onesight-)/.test(name) && name !== 'selected' && !(name === 'style' && value === '') && !(field && ['value', 'checked'].includes(name)))
        .map(({ name, value }) => ` ${name}=${JSON.stringify(value)}`).sort()
      const state = field ? ` [${node.value}|${node instanceof HTMLInputElement && node.checked}]` : ''
      const content = node instanceof HTMLTextAreaElement ? '' : [...node.childNodes].map(print).join('')
      return `<${node.namespaceURI!.at(-1)}:${node.localName}${attributes.join('')}${state}>${content}</>`
    }
    const printed = (): string => [...element.childNodes].map(print).join('')
    Object.assign(window, { printed })
    return printed()
  }, { name, props, slots, isJoined })
  const image = (await page.screenshot({ animations: 'disabled' })).toString('base64')

  // Without its listeners, a form of Astro would leave the page.
  if (target === 'astro') return { dom, image, events: [], after: '' }
  const log = await page.evaluate(async () => {
    const element = document.querySelector('#app')!
    // What is told to who does not have the focus, and what a framework draws, after the event.
    const later = (): Promise<void> => new Promise((done) => setTimeout(done, 5))
    /** One after another, as they are then: some are new after using the one before. */
    const each = async <Kind extends Element>(wanted: string, use: (found: Kind) => Promise<void> | void): Promise<void> => {
      for (let index = 0; index < element.querySelectorAll(wanted).length; index++) {
        await use(element.querySelectorAll<Kind>(wanted)[index]!)
        await later()
      }
    }
    await each<HTMLButtonElement>('button', (button) => button.click())
    await each('input, textarea, select', async (field) => {
      if (field instanceof HTMLInputElement && field.type === 'checkbox') {
        field.click()
        return
      }
      ;(field as HTMLElement).focus()
      // The native setter: React overrides the one on the element to track changes.
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!
      setter.call(field, field instanceof HTMLSelectElement ? 'a' : '42')
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new Event('change', { bubbles: true }))
      ;(field as HTMLElement).blur()
    })
    if (element.querySelector('[data-onesight-hears]')) {
      document.body.click()
      await later()
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await later()
    }
    const page = window as unknown as { log: string[]; printed: () => string }
    return { events: page.log, after: page.printed() }
  })
  return { dom, image, ...log }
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

/**
 * In some systems, two captures of the same page are sometimes further apart than that. What the code does wrong is in
 * every capture, so only a difference that stays counts. Its images are kept, to look at them.
 */
async function lastingDifference(target: Target, name: string, props: unknown, first: string, second: string): Promise<number> {
  let [shot, expected] = [first, second]
  let difference = await pixelDifference(shot, expected)
  for (let attempt = 0; difference > NOISE && attempt < 8; attempt++) {
    shot = (await capture(target, name, props)).image
    expected = (await capture('preview', name, props, {}, target === 'astro')).image
    difference = await pixelDifference(shot, expected)
  }
  if (difference > NOISE) {
    const directory = join(root, '.tmp/parity-differences')
    mkdirSync(directory, { recursive: true })
    for (const [who, image] of [[target, shot], ['preview', expected]] as const) writeFileSync(join(directory, `${name}-${target}-${who}.png`), image, 'base64')
  }
  return difference
}

/** In jq79, a list of several elements in a drawing has a `<g>` around each repetition. */
const JQ79_DRAWS_GROUPS = new Set(['x-axis'])
const withoutGroups = (dom: string): string => dom.replace(/<g:g>(.*?<\/>)<\/>/g, '$1')

/** jq79 sanitizes markup: links lose where they open, and get its `rel`. */
const sanitized = (dom: string): string => dom.replace(/ rel="noopener" target="_blank"/g, ' rel="noopener noreferrer"')

/** The others show their props, which nobody changes here. */
const remembers = new Set(['x-memory', 'x-memories', 'x-mask'])

describe.each(cases)('$title', ({ component, wrapper, props, slots }) => {
  it('looks and behaves the same in the preview and every framework', async () => {
    const preview = await capture('preview', wrapper, props)
    expect(preview.dom).not.toBe('')
    for (const target of TARGETS.slice(1).filter((name) => name !== 'jq79' || !JQ79_CANNOT.has(component))) {
      const shot = await capture(target, wrapper, props)
      expect(messages[target], `${target} warnings`).toEqual([])
      const dom = target === 'jq79' && JQ79_DRAWS_GROUPS.has(component) ? withoutGroups(shot.dom) : shot.dom
      expect(dom, `${target} DOM`).toBe(target === 'jq79' ? sanitized(preview.dom) : preview.dom)
      // Astro writes HTML, without listeners.
      if (target !== 'astro') expect(shot.events, `${target} events`).toEqual(preview.events)
      if (target !== 'astro' && remembers.has(component)) expect(shot.after, `${target} DOM after using it`).toBe(preview.after)
      // In HTML, two texts in a row are one, and letters are placed a little differently.
      const expected = target === 'astro' ? await capture('preview', wrapper, props, {}, true) : preview
      expect(await lastingDifference(target, wrapper, props, shot.image, expected.image), `${target} pixels`).toBeLessThanOrEqual(NOISE)
    }
    expect(messages.preview).toEqual([])
  })

  it.skipIf(wrapper === component)('renders fixture slots like slot content', async () => {
    const wrapped = await capture('preview', wrapper, props)
    const direct = await capture('preview', component, props, slots)
    expect(`<l:div>${direct.dom}</>`).toBe(wrapped.dom)
  })
})

it('tells an element what happens out of it, only if it is seen', async () => {
  const { wrapper, props } = cases.find(({ component }) => component === 'x-away')!
  const { events } = await capture('preview', wrapper, props)
  // The button in it is not out of it, and the other one is.
  expect(events).toEqual(['inside: undefined', 'out: undefined', 'blurred: undefined', 'blurred: undefined', 'leave: "one"', 'cancel: "42"'])
})
it('has one way of telling it', async () => {
  const read = (path: string): string => readFileSync(join(root, path), 'utf8')
  expect(read('packages/render/src/away.ts')).toBe(read('rust/export/src/away.ts'))
  expect(read('packages/render/src/mask.ts')).toBe(read('rust/export/src/mask.ts'))
  expect(read('packages/render/src/chart.ts')).toBe(read('rust/export/src/chart.ts'))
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
    expect([...react.warnings, ...vue.warnings, ...svelte.warnings]).toEqual([])
    expect(astro.warnings).toContain('x-memories: without JavaScript, what it remembers ("last", "header") stays as it starts. In a whole web it changes.')
    expect(astro.warnings).toContain('user-list: Astro has no events; "select" needs a script of the page.')
    expect(astro.warnings.every((warning) => /has no events|without JavaScript|its mask/.test(warning))).toBe(true)
    const own = jq79.warnings.filter((warning) => !warning.startsWith('case-'))
    expect(own.filter((warning) => warning.includes('later than 0.9.2')).every((warning) => warning.startsWith('invoice-table: '))).toBe(true)
    expect(own.filter((warning) => !warning.includes('later than 0.9.2'))).toEqual([
      'x-blocks: jq79 leaves out the definition lists (<dl>) of a RichBlocks.',
      'x-terms: jq79 leaves out the definition lists (<dl>) of a RichBlocks.',
      'x-names: "p:first-child::before" depends on what is next to the component, which in jq79 has a box of its own.',
      'x-axis: in jq79, a list of several elements in an <svg> has a <g> around each repetition.',
    ])
    const fixtures = JSON.stringify({ default: { props: {} } })
    const strange = {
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
    }
    expect(exportTo('vue', strange).warnings).toEqual([])
    expect(exportTo('react', strange).warnings).toEqual([
      'x-parent: React fires "change" on <input> with every keystroke; "a" is called more often.',
      'x-parent: React has no "fullscreenchange" event; "b" is never called from <i>.',
    ])
  })
})
