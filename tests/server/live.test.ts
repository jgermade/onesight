import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { checkMenus, menus, menusSettings } from './menus.js'
import { exportToSite } from './rust.js'

/* The state and the events of the views, in a web of Astro, without a framework in the page. */

let root: string
let browser: Browser
let page: Page
let errors: string[]
let address: string
let close: () => void
const fixtures = (props: object): string => JSON.stringify({ default: { props } })
const files: Record<string, string> = {
  'package.json': '{ "type": "module" }',
  'design/onesight.json': JSON.stringify({ export: { astro: { to: '../src/design', as: 'web', pages: '../src/pages' } } }),
  'design/app-menu/app-menu.html': `<template component="app-menu" props="isShown: boolean; label: string">
  <div class="menu"><button type="button" class="toggle" aria-expanded="{isShown}" on-click="change()">{label}</button>
    <template if="isShown"><nav hidden="{!isShown}"><a view="team">Team</a><button type="button" class="close" on-click="change()">Close</button></nav></template>
    <template if="!isShown"><b class="closed">Closed</b></template>
  </div>
</template>`,
  'design/app-menu/app-menu.fixtures.json': fixtures({ isShown: false, label: 'Menu' }),
  'design/app-layout/app-layout.html': `<template component="app-layout" props="isMenuOpen: boolean">
  <div class="app" data-menu="{isMenuOpen}"><app-menu isShown="{isMenuOpen}" label="Menu" on-change="toggleMenu()"></app-menu><main><slot></slot></main></div>
</template>`,
  'design/app-layout/app-layout.css': '.app[data-menu="true"] { color: rgb(1, 2, 3); }\n',
  'design/app-layout/app-layout.fixtures.json': fixtures({ isMenuOpen: false }),
  'design/home/home.html': `<template view="home" props="isMenuOpen: boolean; isMore: boolean; search: string; people: string[]">
  <app-layout isMenuOpen="{isMenuOpen}" on-toggleMenu="toggleMenu()">
    <input class="search" value="{search}" on-input="type($value)"><p class="typed">You look for {search}.</p>
    <template if="search"><button type="button" class="clear" on-click="clear()">Clear</button><template if="isMore"><i class="deep">{search}</i></template></template>
    <label><input type="checkbox" checked="{isMore}" on-change="more($checked)">More</label>
    <ul><template each="person of people" key="person"><li><button type="button" on-click="open(person)">{person}</button></li></template></ul>
    <form class="find" on-submit="find(search)"><button>Find</button></form>
    <form class="own" action="/team/" on-submit="send(search)"><button>Send</button></form>
  </app-layout>
</template>`,
  'design/home/home.fixtures.json': fixtures({ isMenuOpen: true, isMore: true, search: 'x', people: ['Ada', 'Alan T.'] }),
  'design/team/team.html': '<template view="team" props="q?: string"><h1>Team</h1></template>',
  'design/team/team.fixtures.json': fixtures({}),
  'design/person/person.html': '<template view="person" props="name: string"><h1>{name}</h1></template>',
  'design/person/person.fixtures.json': fixtures({ name: 'Ada' }),
  ...menus,
  'design/views.json': JSON.stringify({
    start: 'home',
    views: {
      home: {
        state: { isMenuOpen: false, isMore: false, search: '' },
        on: {
          toggleMenu: { toggle: 'isMenuOpen' }, type: { set: 'search', to: '$value' }, clear: { set: 'search', to: '' }, more: { set: 'isMore', to: '$value' },
          open: { go: 'person', with: { name: '$value' } }, find: { go: 'team', with: { q: '$value' } },
        },
      },
      menus: menusSettings,
      team: { params: ['q'] },
      person: { path: '/team/{name}', params: ['name'] },
    },
  }),
  'src/design/person/person.code.ts': "import type { Pages } from './person.types'\nexport const pages: Pages = () => [{ name: 'Ada' }, { name: 'Alan T.' }]\n",
}
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }

beforeAll(async () => {
  const scratch = fileURLToPath(new URL('../../.tmp', import.meta.url))
  await mkdir(scratch, { recursive: true })
  delete process.env.BASE_URL
  root = await realpath(await mkdtemp(join(scratch, 'live-')))
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  const { errors, problems, warnings } = await exportToSite(join(root, 'design'))
  expect([errors, problems]).toEqual([[], []])
  expect(warnings).toContainEqual(expect.stringContaining('home: nothing in the design says what "send" does.'))
  const { build } = await import('astro')
  await build({
    root, configFile: false, logLevel: 'error', devToolbar: { enabled: false }, vite: { resolve: { noExternal: ['cookie'] } },
  } as Parameters<typeof build>[0])
  const server = createServer(async (request, response) => {
    const path = decodeURIComponent(request.url!.split('?')[0]!)
    const text = await readFile(join(root, 'dist', path.endsWith('/') ? `${path}index.html` : path)).catch(() => undefined)
    response.writeHead(text ? 200 : 404, { 'Content-Type': TYPES[path.endsWith('/') ? '.html' : extname(path)] ?? 'text/plain' }).end(text)
  }).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  close = () => server.close()
  browser = await chromium.launch()
}, 60_000)
afterAll(async () => {
  await browser?.close()
  close?.()
  await rm(root, { recursive: true, force: true })
})
beforeEach(async () => {
  await page?.close()
  page = await browser.newPage()
  page.setDefaultTimeout(5000)
  errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
  await page.goto(address)
})

it('opens and closes a menu that is two components down', async () => {
  const toggle = page.locator('.toggle')
  expect(await toggle.getAttribute('aria-expanded')).toBe('false')
  expect(await page.locator('nav').count()).toBe(0)
  await toggle.click()
  expect(await toggle.getAttribute('aria-expanded')).toBe('true')
  expect(await page.locator('.menu nav').isVisible()).toBe(true)
  expect(await page.locator('.closed').count()).toBe(0)
  expect(await page.locator('.app').evaluate((app) => getComputedStyle(app).color)).toBe('rgb(1, 2, 3)')
  // What came later is heard too.
  await page.locator('.close').click()
  expect(await page.locator('nav').count()).toBe(0)
  expect(await page.locator('.closed').isVisible()).toBe(true)
  await toggle.click()
  await page.getByRole('link', { name: 'Team' }).click()
  await page.waitForURL('**/team/')
  expect(errors).toEqual([])
})

it('keeps what is written, and goes to a page with it', async () => {
  const search = page.locator('.search')
  expect(await page.locator('.typed').innerText()).toBe('You look for .')
  await search.pressSequentially('a&b')
  expect(await page.locator('.typed').innerText()).toBe('You look for a&b.')
  expect(await page.locator('.deep').count()).toBe(0)
  await page.getByLabel('More').check()
  expect(await page.locator('.deep').innerText()).toBe('a&b')
  await page.locator('.clear').click()
  expect(await search.inputValue()).toBe('')
  expect(await page.locator('.deep').count()).toBe(0)
  await search.fill('c d')
  expect(await page.locator('.deep').innerText()).toBe('c d')
  await page.locator('.find button').click()
  await page.waitForURL('**/team/?q=c%20d')
  await page.goBack()
  await page.getByRole('button', { name: 'Alan T.' }).click()
  await page.waitForURL('**/team/Alan%20T./')
  expect(await page.locator('h1').innerText()).toBe('Alan T.')
  expect(errors).toEqual([])
})

it('gives the rest to a script of the site, or to the browser', async () => {
  await page.locator('.search').fill('hello')
  await page.evaluate(() => document.addEventListener('onesight:send', (event) => {
    event.preventDefault()
    const { value, set } = (event as CustomEvent).detail
    set({ search: `${value} sent` })
  }, { once: true }))
  await page.locator('.own button').click()
  expect(await page.locator('.typed').innerText()).toBe('You look for hello sent.')
  // Nobody hears it now.
  await page.locator('.own button').click()
  await page.waitForURL('**/team/?')
  expect(errors).toEqual([])
})

it('closes a menu with Escape, or with a click out of it', async () => {
  await page.goto(`${address}menus/`)
  await checkMenus(page)
  expect(errors).toEqual([])
})
