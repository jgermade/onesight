import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyChange, applyName, loadLayers, loadProject, revisionOf, shareWithBrand, takeStep, usesOf } from './rust.js'

let root: string
let web: string
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const read = (path: string): Promise<string | undefined> => readFile(join(root, path), 'utf8').catch(() => undefined)
const component = (name: string, inside: string): string => `<template component="${name}">\n  <div class="a">${inside}</div>\n</template>\n`
const fixtures = '{ "default": { "props": {} } }\n'

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'onesight-names-')))
  web = join(root, 'web/design')
  await put('onesight.project.json', '{}')
  await put('brands/acme/brand.json', '{ "name": "Acme" }')
  await put('brands/acme/tokens.css', ':root {\n  --ink: #111;\n  --ink-soft: var(--ink);\n}\n')
  await put('brands/acme/app-badge/app-badge.html', component('app-badge', '<b>New</b>'))
  await put('brands/acme/app-badge/app-badge.css', '.a { color: var( --ink ); }\n')
  await put('brands/acme/app-badge/app-badge.fixtures.json', fixtures)
  await put('web/package.json', '{}')
  await put('web/design/onesight.json', '{ "name": "Web", "brand": "../../brands/acme", "styles": ["../src/site.css"], "export": { "vue": "../src/ui" } }')
  await put('web/design/tokens.css', ':root { --gap: 8px; }\n[data-theme="dark"] { --ink: #eee; }\n')
  await put('web/design/app-card/app-card.html', component('app-card', '<app-badge></app-badge><app-badge-list></app-badge-list>'))
  await put('web/design/app-card/app-card.css', '.a { gap: var(--gap); border-color: var(--ink-soft, var(--ink)); }\n')
  await put('web/design/app-card/app-card.fixtures.json', fixtures)
  await put('web/design/app-badge-list/app-badge-list.html', component('app-badge-list', 'a'))
  await put('web/design/app-badge-list/app-badge-list.fixtures.json', fixtures)
  await put('web/src/site.css', 'body { color: var(--ink); }\n')
  await put('web/src/page.astro', '---\nimport AppBadge from "./ui/app-badge/AppBadge.vue"\n---\n<p style="color: var(--ink)"><AppBadge /></p>\n')
  await put('web/src/ui/app-badge/AppBadge.vue', '<!-- Generated from app-badge.html. Do not edit. -->\n<p>var(--ink)</p>')
  await put('shop/onesight.json', '{ "name": "Shop", "brand": "../brands/acme" }')
  await put('shop/shop-top/shop-top.html', component('shop-top', '<app-badge></app-badge>'))
  await put('shop/shop-top/shop-top.css', '.a { background: var(--ink); }\n')
  await put('shop/shop-top/shop-top.fixtures.json', fixtures)
  await put('alone/x-a/x-a.html', component('x-a', 'a'))
  await put('alone/x-a/x-a.css', '.a { color: var(--ink); }\n')
})
afterEach(() => rm(root, { recursive: true }))

describe('a value', () => {
  it('of a brand has another name in all of its apps, and back', async () => {
    expect(await usesOf(web, 'value', '--ink')).toEqual({ count: 5, components: [], isCopy: false, projects: ['Web', 'Acme', 'Shop'], outside: ['web/src/page.astro'] })
    expect(await applyName(web, { action: 'rename', kind: 'value', name: '--ink', to: '--color-ink' })).toMatchObject({ ok: true })
    expect(await read('brands/acme/tokens.css')).toBe(':root {\n  --color-ink: #111;\n  --ink-soft: var(--color-ink);\n}\n')
    expect(await read('brands/acme/app-badge/app-badge.css')).toBe('.a { color: var( --color-ink ); }\n')
    expect(await read('web/design/tokens.css')).toContain('{ --color-ink: #eee; }')
    expect(await read('web/design/app-card/app-card.css')).toContain('var(--ink-soft, var(--color-ink))')
    expect(await read('web/src/site.css')).toBe('body { color: var(--color-ink); }\n')
    expect(await read('shop/shop-top/shop-top.css')).toBe('.a { background: var(--color-ink); }\n')
    // Of nobody else.
    expect(await read('alone/x-a/x-a.css')).toContain('var(--ink)')
    expect(await read('web/src/page.astro')).toContain('var(--ink)')
    expect(await takeStep(web, 'undo')).toMatchObject({ ok: true })
    expect(await read('shop/shop-top/shop-top.css')).toBe('.a { background: var(--ink); }\n')
  })

  it('is not mixed with another one', async () => {
    const rename = (name: string, to: string) => applyName(web, { action: 'rename', kind: 'value', name, to })
    expect(await rename('--ink', '--gap')).toMatchObject({ ok: false, message: 'There is already a "--gap".' })
    expect(await rename('--ink', '--ink')).toMatchObject({ ok: false })
    expect(await rename('--ink', 'ink')).toMatchObject({ ok: false })
    expect(await rename('--none', '--other')).toMatchObject({ ok: false, reason: 'missing' })
    await put('shop/tokens.css', ':root { --paper: white; }')
    expect(await rename('--ink', '--paper')).toMatchObject({ ok: false, message: 'There is already a "--paper" in "Shop".' })
  })

  it('leaves its place to another one', async () => {
    expect(await applyName(web, { action: 'remove', kind: 'value', name: '--ink' })).toMatchObject({ ok: false, message: '"--ink" is used 5 times. Choose which one goes in its place.' })
    expect(await applyName(web, { action: 'replace', name: '--ink', to: '--ink-soft' })).toMatchObject({ ok: false, message: '"--ink-soft" takes its value from "--ink". Give it one of its own first.' })
    // The others do not have it.
    expect(await applyName(web, { action: 'replace', name: '--ink', to: '--gap' })).toMatchObject({ ok: false, message: 'There is no "--gap" in "Acme", where "--ink" is too.' })
    expect(await applyName(web, { action: 'replace', name: '--ink-soft', to: '--ink' })).toMatchObject({ ok: true })
    expect(await read('brands/acme/tokens.css')).toBe(':root {\n  --ink: #111;\n}\n')
    expect(await read('web/design/app-card/app-card.css')).toContain('var(--ink, var(--ink))')
    await put('brands/acme/tokens.css', ':root {\n  --ink: #111;\n  --free: 1px;\n}\n')
    expect(await applyName(web, { action: 'remove', kind: 'value', name: '--free' })).toMatchObject({ ok: true })
    expect(await read('brands/acme/tokens.css')).toBe(':root {\n  --ink: #111;\n}\n')
  })

  it('of the styles of a site changes there', async () => {
    await put('web/src/site.css', ':root { --page: 1px; }\nbody { margin: var(--page); }\n')
    expect(await applyName(web, { action: 'rename', kind: 'value', name: '--page', to: '--space-page' })).toMatchObject({ ok: true })
    expect(await read('web/src/site.css')).toBe(':root { --space-page: 1px; }\nbody { margin: var(--space-page); }\n')
  })
})

describe('a component', () => {
  it('of a brand has another name in all of its apps, and back', async () => {
    expect(await usesOf(web, 'component', 'app-badge')).toEqual({ count: 2, components: ['app-card', 'shop-top'], isCopy: false, projects: ['Web', 'Acme', 'Shop'], outside: ['web/src/page.astro'] })
    expect(await applyName(web, { action: 'rename', kind: 'component', name: 'app-badge', to: 'app-tag' })).toMatchObject({ ok: true })
    expect(await read('brands/acme/app-badge/app-badge.html')).toBeUndefined()
    expect(await read('brands/acme/app-tag/app-tag.html')).toContain('<template component="app-tag">')
    expect(await read('brands/acme/app-tag/app-tag.css')).toContain('var( --ink )')
    expect(await read('web/design/app-card/app-card.html')).toContain('<app-tag></app-tag><app-badge-list></app-badge-list>')
    expect(await read('shop/shop-top/shop-top.html')).toContain('<app-tag></app-tag>')
    expect(Object.keys((await loadProject(web)).components)).toEqual(['app-tag', 'app-badge-list', 'app-card'])
    // The step is of the component with the name that it has after it.
    expect(await takeStep(web, 'undo')).toEqual({ ok: true, component: 'app-badge' })
    expect(await read('shop/shop-top/shop-top.html')).toContain('<app-badge></app-badge>')
    expect(await read('brands/acme/app-tag/app-tag.html')).toBeUndefined()
    expect(await takeStep(web, 'redo')).toEqual({ ok: true, component: 'app-tag' })
  })

  it('has a name that is good and free', async () => {
    const rename = (to: string) => applyName(web, { action: 'rename', kind: 'component', name: 'app-badge', to })
    expect(await rename('badge')).toMatchObject({ ok: false })
    expect(await rename('../a-b')).toMatchObject({ ok: false })
    expect(await rename('shop-top')).toMatchObject({ ok: false, message: 'There is already a "shop-top" in "Shop".' })
  })

  it('is deleted when nobody uses it', async () => {
    const remove = (name: string) => applyName(web, { action: 'remove', kind: 'component', name })
    expect(await remove('app-badge')).toMatchObject({ ok: false, message: '"app-badge" is used in "app-card", "shop-top" in "Shop". Take it out of there first.' })
    // Its own one, over the one of the brand, can go.
    await put('web/design/app-badge/app-badge.html', component('app-badge', 'mine'))
    expect(await remove('app-badge')).toMatchObject({ ok: true })
    expect((await loadProject(web)).components['app-badge']!.html).toContain('<b>New</b>')
    expect(await remove('app-card')).toMatchObject({ ok: true })
    expect(await read('web/design/app-card/app-card.html')).toBeUndefined()
    expect(await takeStep(web, 'undo')).toEqual({ ok: true, component: 'app-card' })
    expect(await read('web/design/app-card/app-card.html')).toContain('app-badge-list')
  })
})

describe('a view', () => {
  const views = (path = 'web/design/views.json'): Promise<unknown> => read(path).then((text) => text && JSON.parse(text))
  beforeEach(async () => {
    await put('web/design/users/users.html', '<template view="users"><app-badge><button type="button" on-click="open()">a</button></app-badge></template>\n')
    await put('web/design/users/users.fixtures.json', fixtures)
    await put('web/design/about/about.html', '<template view="about"><p>a</p></template>\n')
    await put('web/design/about/about.fixtures.json', fixtures)
    // A directory of other things, without a hyphen.
    await put('web/design/drafts/drafts.html', '<p>a</p>')
    await put('web/design/views.json', '{ "start": "users", "views": { "users": { "on": { "open": { "go": "about" } } }, "about": { "title": "A" } } }')
    await put('brands/acme/app-badge/app-badge.html', component('app-badge', '<slot></slot>'))
  })

  it('is read with what it does', async () => {
    const project = await loadProject(web)
    expect(Object.keys(project.components).sort()).toEqual(['about', 'app-badge', 'app-badge-list', 'app-card', 'users'])
    expect(JSON.parse(project.views!).start).toBe('users')
  })

  it('has another name where others go to it, and back', async () => {
    expect(await usesOf(web, 'component', 'about')).toMatchObject({ components: ['users'] })
    expect(await applyName(web, { action: 'rename', kind: 'component', name: 'about', to: 'app-card' })).toMatchObject({ ok: false })
    expect(await applyName(web, { action: 'rename', kind: 'component', name: 'about', to: 'about-us' })).toMatchObject({ ok: true })
    expect(await applyName(web, { action: 'rename', kind: 'component', name: 'users', to: 'team' })).toMatchObject({ ok: true })
    expect(await views()).toEqual({ start: 'team', views: { team: { on: { open: { go: 'about-us' } } }, 'about-us': { title: 'A' } } })
    expect(await read('web/design/team/team.html')).toContain('<template view="team">')
    await takeStep(web, 'undo')
    await takeStep(web, 'undo')
    expect(await views()).toMatchObject({ start: 'users' })
  })

  it('is deleted when no other goes to it', async () => {
    expect(await applyName(web, { action: 'remove', kind: 'component', name: 'about' })).toMatchObject({ ok: false, message: expect.stringContaining('"users"') })
    expect(await applyName(web, { action: 'remove', kind: 'component', name: 'users' })).toMatchObject({ ok: true })
    expect(await views()).toEqual({ views: { about: { title: 'A' } } })
    expect(await read('web/design/users/users.html')).toBeUndefined()
  })

  it('has another name in the links to it, and is not deleted while there is one', async () => {
    await put('web/design/app-card/app-card.html', component('app-card', '<a class="b" view="about">A</a>'))
    expect(await applyName(web, { action: 'remove', kind: 'component', name: 'about' })).toMatchObject({ ok: false, message: expect.stringContaining('"app-card"') })
    expect(await applyName(web, { action: 'rename', kind: 'component', name: 'about', to: 'about-us' })).toMatchObject({ ok: true })
    expect(await read('web/design/app-card/app-card.html')).toContain('<a class="b" view="about-us">')
  })

  it('has no links from a component of the brand', async () => {
    const { project } = await loadLayers(web)
    const link = [{ op: 'insert', parent: [0], html: '<a view="about">A</a>' }] as const
    expect(await applyChange(web, 'app-badge', revisionOf(project.components['app-badge']!), link)).toMatchObject({ ok: false, message: expect.stringContaining('do not have the same views') })
  })

  it('is of an app, and not of a brand', async () => {
    const operations = [{ op: 'create', view: true, html: '<p>a</p>' }] as const
    expect(await applyChange(join(root, 'brands/acme'), 'home', undefined, operations)).toMatchObject({ ok: false, message: expect.stringContaining('A brand has no views') })
    expect(await shareWithBrand(web, new Map(), { component: 'about' })).toMatchObject({ ok: false, message: expect.stringContaining('is a view') })
  })
})
