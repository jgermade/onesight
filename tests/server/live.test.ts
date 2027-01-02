import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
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
  'design/ask/ask.html': `<template view="ask" props="isSending: boolean; result: string; choice: string">
  <main><form action="/none/" on-submit="send()"><input name="email"><button disabled="{isSending}">Send</button></form>
    <button type="button" class="pick" on-click="pick(choice)">Pick</button><p class="result">{result}</p></main>
</template>`,
  'design/ask/ask.fixtures.json': fixtures({ isSending: true, result: 'x', choice: 'b' }),
  'design/ask/ask.client.ts': `import type { Handlers } from './ask.types'

export const on: Handlers = {
  send: async ({ form, set, state, language, event }) => {
    set({ isSending: true })
    const email = new FormData(form!).get('email')
    await new Promise((done) => setTimeout(done, 200))
    set({ isSending: false, result: \`\${email} \${language || 'none'} \${state.isSending} \${event.type}\` })
  },
  pick: (value, { set, element }) => set({ result: \`\${value} \${element.className}\` }),
}
`,
  'design/fold-box/fold-box.html': `<template component="fold-box" props="label: string" remembers="isOpen: boolean = false; text: string = 'a; b'">
  <div class="fold" data-open="{isOpen}"><button type="button" aria-expanded="{isOpen}" on-click="isOpen = !isOpen; told(label)">{label}</button>
    <template if="isOpen"><div class="inside" on-escape="isOpen = false"><input value="{text}" on-input="text = $value"><output>{text}</output><slot></slot></div></template></div>
</template>`,
  'design/fold-box/fold-box.fixtures.json': JSON.stringify({ default: { props: { label: 'A' }, remembers: { isOpen: true } } }),
  'design/card-field/card-field.html': `<template component="card-field" remembers="number: string = '1234567'"><p class="card"><input mask="0000 0000" value="{number}" on-input="number = $value"><output>{number}</output></p></template>`,
  'design/card-field/card-field.fixtures.json': fixtures({}),
  'design/pay/pay.html': '<template view="pay"><main><card-field></card-field></main></template>',
  'design/pay/pay.fixtures.json': fixtures({}),
  // Nothing in this view changes: only what its components remember.
  'design/folds/folds.html': `<template view="folds"><main><fold-box label="One"><fold-box label="Inner">deep</fold-box></fold-box><fold-box label="Two">second</fold-box></main></template>`,
  'design/folds/folds.fixtures.json': fixtures({}),
  'design/told/told.html': `<template view="told" props="last: string"><main><fold-box label="One" on-told="tell($value)">x</fold-box><p class="last">{last}</p></main></template>`,
  'design/told/told.fixtures.json': fixtures({ last: 'x' }),
  'design/plain/plain.html': '<template view="plain"><h1>Plain</h1></template>',
  'design/plain/plain.fixtures.json': fixtures({}),
  'design/plain/plain.client.ts': "document.title = 'From the code'\n",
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
      ask: { state: { isSending: false, result: '' } },
      told: { state: { last: 'none' }, on: { tell: { set: 'last', to: '$value' } } },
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
  expect(warnings).not.toContainEqual(expect.stringMatching(/^ask: nothing/))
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

it('runs the code of the design with the events of its view, and only there', async () => {
  await page.goto(`${address}ask/`)
  await page.locator('input').fill('ada@example.com')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect.poll(() => page.getByRole('button', { name: 'Send' }).isDisabled()).toBe(true)
  await expect.poll(() => page.locator('.result').innerText()).toBe('ada@example.com none false submit')
  expect(await page.getByRole('button', { name: 'Send' }).isDisabled()).toBe(false)
  await page.locator('.pick').click()
  expect(await page.locator('.result').innerText()).toBe('b pick')
  expect(page.url()).toBe(`${address}ask/`)
  // Without events there is only the code.
  await page.goto(`${address}plain/`)
  await expect.poll(() => page.title()).toBe('From the code')
  expect(errors).toEqual([])
})

it('gives types to the code of the design', async () => {
  const config = { compilerOptions: { target: 'ESNext', module: 'ESNext', moduleResolution: 'bundler', lib: ['ESNext', 'DOM', 'DOM.Iterable'], strict: true, noEmit: true, types: [], skipLibCheck: true }, files: ['src/env.d.ts', 'src/design/ask/ask.client.ts'] }
  await writeFile(join(root, 'src/env.d.ts'), 'interface ImportMeta { readonly env: Record<string, string> }\n')
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify(config))
  const check = () => promisify(execFile)(fileURLToPath(new URL('../../node_modules/.bin/tsc', import.meta.url)), ['-p', root]).then(() => '', ({ stdout }) => stdout as string)
  expect(await check()).toBe('')
  const file = join(root, 'src/design/ask/ask.client.ts')
  await writeFile(file, (await readFile(file, 'utf8')).replace('isSending: false', 'isSent: false'))
  expect(await check()).toContain("'isSent' does not exist")
})

it('closes a menu with Escape, or with a click out of it', async () => {
  await page.goto(`${address}menus/`)
  await checkMenus(page)
  expect(errors).toEqual([])
})

it('lets each component remember on its own, without a state in the view', async () => {
  await page.goto(`${address}folds/`)
  const button = (name: string) => page.getByRole('button', { name })
  await button('One').click()
  expect(await page.locator('.fold').evaluateAll((all) => all.map((one) => one.getAttribute('data-open')))).toEqual(['true', 'false', 'false'])
  await button('Inner').click()
  const field = page.locator('.inside .inside input')
  expect(await field.inputValue()).toBe('a; b')
  await field.fill('c')
  expect(await page.locator('.inside .inside output').innerText()).toBe('c')
  expect(await page.locator('.inside > output').first().innerText()).toBe('a; b')
  // What was in it is no longer there, and forgets.
  await button('One').click()
  expect(await page.locator('.inside').count()).toBe(0)
  await button('One').click()
  expect(await button('Inner').getAttribute('aria-expanded')).toBe('false')
  await page.keyboard.press('Escape')
  await expect.poll(() => page.locator('.inside').count()).toBe(0)
  // It tells its event to the view too.
  await page.goto(`${address}told/`)
  await button('One').click()
  expect(await page.locator('.last').innerText()).toBe('One')
  expect(await button('One').getAttribute('aria-expanded')).toBe('true')
  expect(errors).toEqual([])
})

it('writes in the places of a mask, and tells only the digits', async () => {
  await page.goto(`${address}pay/`)
  const field = page.locator('.card input')
  expect(await field.inputValue()).toBe('1234 567')
  expect(await page.locator('main > *').count()).toBe(1)
  await field.fill('')
  const seen: string[] = []
  for (const key of '12a345') {
    await field.press(key)
    seen.push(await field.inputValue())
  }
  expect(seen).toEqual(['1', '12', '12', '123', '1234', '1234 5'])
  expect(await page.locator('.card output').innerText()).toBe('12345')
  // In the middle, the cursor stays after what was written.
  await field.press('Home')
  await field.press('ArrowRight')
  await field.press('9')
  await field.press('8')
  expect(await field.inputValue()).toBe('1982 345')
  await field.press('End')
  for (let count = 0; count < 3; count++) await field.press('Backspace')
  expect(await field.inputValue()).toBe('1982')
  await field.fill('1111222233')
  expect(await page.locator('.card output').innerText()).toBe('11112222')
  expect(errors).toEqual([])
})
