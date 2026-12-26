import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import vue from '@vitejs/plugin-vue'
import { chromium, type Browser, type Page } from 'playwright'
import { build } from 'vite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { exportToSite } from './rust.js'

/* An application of four views in Vue, without a router, in a browser. */

let root: string
let browser: Browser
let page: Page
let errors: string[]
let close: () => void
let address: string
const content = (key: string): object => ({ $content: `app.yml#${key}` })
const fixtures = (props: object, more: object = {}): string => JSON.stringify({ default: { props }, ...more })
const PERSON = { id: 'x', name: 'Example' }
const files: Record<string, string> = {
  'package.json': '{ "type": "module" }',
  'design/onesight.json': JSON.stringify({ content: { path: '../texts/{language}', languages: ['es', 'en'] }, export: { vue: { to: '../src/design', as: 'application' } } }),
  'design/types.ts': 'export interface Person {\n  id: string\n  name: string\n}\n',
  'design/tokens.css': ':root {\n  --ink: rgb(1, 2, 3);\n}\n',
  'design/app-layout/app-layout.html': `<template component="app-layout" props="team: string; about: string; account: string; isOpen: boolean">
  <div class="app">
    <header><button type="button" class="menu" aria-expanded="{isOpen}" on-click="menu()">Menu</button><b class="account">{account}</b></header>
    <template if="isOpen"><nav><a view="team">{team}</a><a view="about" class="about">{about}</a></nav></template>
    <main><slot></slot></main>
  </div>
</template>`,
  'design/app-layout/app-layout.css': 'a[aria-current="page"] { color: var(--ink); }\n',
  'design/app-layout/app-layout.fixtures.json': fixtures({ team: 'Team', about: 'About', account: 'Example', isOpen: true }),
  'design/sign-in/sign-in.html': '<template view="sign-in" props="name: string"><form on-submit="enter(name)"><input value="{name}" on-input="type($value)"><button>Enter</button></form></template>',
  'design/sign-in/sign-in.fixtures.json': fixtures({ name: 'example' }),
  'design/team/team.html': `<template view="team" props="team: string; about: string; account: string; isOpen: boolean; people: Person[]; isEmpty: boolean; search: string">
  <app-layout team="{team}" about="{about}" account="{account}" isOpen="{isOpen}" on-menu="toggleMenu()">
    <input class="search" value="{search}" on-input="find($value)">
    <template if="isEmpty"><p class="empty">Nobody</p></template>
    <ul><template each="person of people" key="person.id"><li><button type="button" on-click="open(person.id)">{person.name}</button></li></template></ul>
  </app-layout>
</template>`,
  'design/team/team.fixtures.json': fixtures({ team: content('team'), about: content('about'), account: 'Example', isOpen: true, people: [PERSON], isEmpty: false, search: '' }),
  'design/person/person.html': `<template view="person" props="id: string; person: Person; draft: string; note?: string">
  <section><h1>{person.name}</h1><template if="note"><p class="note">{note}</p></template><input value="{draft}" on-input="write($value)"><button type="button" class="save" on-click="save(draft)">Save</button><button type="button" class="back" on-click="leave()">Back</button></section>
</template>`,
  'design/person/person.fixtures.json': fixtures({ id: 'x', person: PERSON, draft: '' }, {
    loading: { props: { id: 'x', person: { id: 'x', name: 'Loading…' }, draft: '' } },
    error: { props: { id: 'x', person: { id: 'x', name: 'Not found' }, draft: '' } },
  }),
  'design/about/about.html': '<template view="about" props="team: string; about: string; account: string; isOpen: boolean; body: RichText; ticks: number"><app-layout team="{team}" about="{about}" account="{account}" isOpen="{isOpen}" on-menu="toggleMenu()"><p class="body">{body}</p><button type="button" class="ticks" on-click="speak()">{ticks}</button></app-layout></template>',
  'design/about/about.fixtures.json': fixtures({ team: content('team'), about: content('about'), account: 'Example', isOpen: true, body: content('body'), ticks: 1 }),
  'design/views.json': JSON.stringify({
    start: 'sign-in',
    views: {
      'sign-in': { title: 'Sign in', state: { name: '' }, on: { type: { set: 'name', to: '$value' } } },
      team: { title: { $content: 'app.yml#team' }, state: { isOpen: false, search: '' }, on: { toggleMenu: { toggle: 'isOpen' }, open: { go: 'person', with: { id: '$value' } } } },
      person: { params: ['id'], state: { draft: '' }, on: { write: { set: 'draft', to: '$value' } } },
      about: { state: { isOpen: true }, on: { toggleMenu: { toggle: 'isOpen' } } },
    },
  }),
  'texts/es/app.yml': 'team: Equipo\nabout: Acerca\nbody: Hola <em>a todos</em>\n',
  'texts/en/app.yml': 'team: Team\nabout: About\nbody: Hello <em>all</em>\n',
  // The code of the user.
  'src/people.ts': `import { ref } from 'vue'
export const account = ref('')
const people = [{ id: '1', name: 'Ada' }, { id: '2', name: 'Alan' }]
const wait = () => new Promise((done) => setTimeout(done, 60))
export const find = async (text: string) => { await wait(); return people.filter(({ name }) => name.toLowerCase().includes(text.toLowerCase())) }
export const one = async (id: string) => { await wait(); const found = people.find((person) => person.id === id); if (!found) throw new Error('There is no person ' + id); return { ...found } }
export const rename = async (id: string, name: string) => { await wait(); people.find((person) => person.id === id)!.name = name }
`,
  'src/main.ts': "import { createApp } from 'vue'\nimport App from './design/App.vue'\nimport { go } from './design/navigation'\nObject.assign(window, { goTo: (id: string) => go('person', { id }) })\ncreateApp(App).mount('#app')\n",
  'index.html': '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>',
}
const code: Record<string, string> = {
  'src/design/shared.code.ts': "import { account } from '../people'\nimport type { Load } from './shared.types'\nexport const load: Load = () => ({ account: account.value })\n",
  'src/design/sign-in/sign-in.code.ts': `import { account } from '../../people'
import { restart } from '../navigation'
import type { Handlers } from './sign-in.types'
export const on: Handlers = { enter: async (name) => { account.value = name; await restart('team') } }
`,
  'src/design/team/team.code.ts': `import { find } from '../../people'
import type { Handlers, Load } from './team.types'
export const load: Load = async () => { const people = await find(''); return { people, isEmpty: people.length === 0 } }
export const on: Handlers = { find: async (search, { actions }) => { actions.set({ search }); const people = await find(search); actions.set({ people, isEmpty: people.length === 0 }) } }
`,
  'src/design/person/person.code.ts': `import { one, rename } from '../../people'
import type { Handlers, Head, Load } from './person.types'
export const load: Load = async ({ params }) => { const person = await one(params.id); return { person } }
export const head: Head = ({ data }) => ({ title: data.person.name })
export const on: Handlers = {
  save: async (draft, { params, actions }) => { await rename(params.id, draft); await actions.reload(); actions.set({ note: 'Saved' }) },
  leave: ({ actions }) => actions.back(),
}
`,
  'src/design/about/about.code.ts': `import { onUnmounted, ref } from 'vue'
import { language, speak } from '../navigation'
import type { Handlers, Use } from './about.types'
export const use: Use = () => { const ticks = ref(5); const timer = setInterval(() => ticks.value++, 20); onUnmounted(() => clearInterval(timer)); return { ticks } }
export const on: Handlers = { speak: () => speak(language.value === 'es' ? 'en' : 'es') }
`,
}
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const write = async (all: Record<string, string>): Promise<void> => {
  for (const [path, text] of Object.entries(all)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
}
const app = (selector: string) => page.locator(`#app ${selector}`)

beforeAll(async () => {
  const scratch = fileURLToPath(new URL('../../.tmp', import.meta.url))
  await mkdir(scratch, { recursive: true })
  root = await realpath(await mkdtemp(join(scratch, 'application-')))
  await write(files)
  const { errors, problems, warnings } = await exportToSite(join(root, 'design'))
  expect([errors, problems]).toEqual([[], []])
  expect(warnings).toContain('person: nothing hears "save", "leave". Say where it goes, or write it in person/person.code.ts.')
  expect(warnings).toContainEqual(expect.stringContaining('about: it shows the example of "account", "ticks"'))
  await write(code)
  expect((await exportToSite(join(root, 'design'))).warnings).toEqual([])
  await build({ root, configFile: false, logLevel: 'error', plugins: [vue()], mode: 'development', build: { minify: false } })
  const server = createServer(async (request, response) => {
    const path = request.url === '/' ? '/index.html' : request.url!
    const text = await readFile(join(root, 'dist', path)).catch(() => undefined)
    response.writeHead(text ? 200 : 404, { 'Content-Type': TYPES[extname(path)] ?? 'text/plain' }).end(text)
  }).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  browser = await chromium.launch()
  close = () => server.close()
}, 60_000)
afterAll(async () => {
  close?.()
  await browser?.close()
  await rm(root, { recursive: true, force: true })
})
beforeEach(async () => {
  await page?.close()
  page = await browser.newPage()
  page.setDefaultTimeout(5000)
  errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type()) && !message.text().includes('favicon')) errors.push(message.text()) })
  await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
  await page.goto(address)
})
const signIn = async (): Promise<void> => {
  await app('input').fill('Eve')
  await app('button').click()
  await app('.search').waitFor()
}

describe('an application of the views', () => {
  it('goes from one view to another, with their data and their state', async () => {
    await expect.poll(() => page.title()).toBe('Sign in')
    await signIn()
    expect(await page.title()).toBe('Equipo')
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('es')
    expect(await app('.account').innerText()).toBe('Eve')
    expect(await app('li').allInnerTexts()).toEqual(['Ada', 'Alan'])
    await app('.menu').click()
    expect(await app('nav a').allInnerTexts()).toEqual(['Equipo', 'Acerca'])
    // The link of the view that is shown says so.
    expect(await app('nav a').evaluateAll((links) => links.map((link) => link.getAttribute('aria-current')))).toEqual(['page', null])
    expect(await app('nav a').first().evaluate((link) => getComputedStyle(link).color)).toBe('rgb(1, 2, 3)')
    await app('.search').fill('al')
    await expect.poll(() => app('li').allInnerTexts()).toEqual(['Alan'])
    await app('.search').fill('nobody')
    await app('.empty').waitFor()
    await app('.search').fill('al')
    await expect.poll(() => app('li').allInnerTexts()).toEqual(['Alan'])

    await app('li button').click()
    // What the example "loading" has, until the data comes.
    await expect.poll(() => app('h1').innerText()).toBe('Loading…')
    await expect.poll(() => app('h1').innerText()).toBe('Alan')
    expect(await page.title()).toBe('Alan')
    await app('input').fill('Alan T.')
    await app('.save').click()
    await app('.note').waitFor()
    expect(await app('h1').innerText()).toBe('Alan T.')
    await app('.back').click()
    // As it was: the menu, the search and its result.
    expect(await app('.search').inputValue()).toBe('al')
    expect(await app('nav').count()).toBe(1)
    expect(errors).toEqual([])
  })

  it('has types that the code of the user can trust', async () => {
    const app = /<script[^>]*>\n([^]*?)<\/script>/.exec(await readFile(join(root, 'src/design/App.vue'), 'utf8'))![1]!
    await write({
      'types/vue.d.ts': "declare module '*.vue' {\n  const component: import('vue').DefineComponent\n  export default component\n}\n",
      'src/design/App.check.ts': `${app}\nexport { Page }\n`,
      'src/wrong.ts': "import { go } from './design/navigation'\nimport type { Handlers } from './design/person/person.types'\nvoid go('person')\nexport const on: Handlers = { save: (draft: number) => void draft }\n",
      'tsconfig.json': JSON.stringify({
        compilerOptions: { strict: true, noUncheckedIndexedAccess: true, noEmit: true, target: 'ES2023', lib: ['ES2023', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'Bundler', types: ['vite/client'], skipLibCheck: true },
        include: ['src/**/*.ts', 'types'],
      }),
    })
    const tsc = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url))
    const { stdout } = await promisify(execFile)(process.execPath, [tsc, '-p', root]).catch((error: { stdout: string }) => error)
    const found = stdout.split('\n').filter((line) => line.includes('error TS')).map((line) => line.replace(/.*src\//, ''))
    expect(found).toEqual([expect.stringContaining('wrong.ts(3,'), expect.stringContaining('wrong.ts(4,')])
  }, 30_000)

  it('shows the example of an error, and forgets what is not wanted any more', async () => {
    await signIn()
    await page.evaluate(() => (window as unknown as { goTo: (id: string) => Promise<void> }).goTo('9'))
    await expect.poll(() => app('h1').innerText()).toBe('Not found')
    expect(errors).toEqual([expect.stringContaining('There is no person 9')])
    errors = []
    await app('.back').click()
    // The slow one does not come after the last one.
    await page.evaluate(() => { const { goTo } = window as unknown as { goTo: (id: string) => Promise<void> }; void goTo('1'); void goTo('2') })
    await expect.poll(() => app('h1').innerText()).toMatch(/^Alan/)
    await page.waitForTimeout(150)
    expect(await app('h1').innerText()).toMatch(/^Alan/)
    expect(errors).toEqual([])
  })

  it('uses what is only of Vue, and changes the language', async () => {
    await signIn()
    await app('.menu').click()
    await app('.about').click()
    await expect.poll(() => app('.body').innerHTML()).toBe('Hola <em>a todos</em>')
    await expect.poll(async () => Number(await app('.ticks').innerText())).toBeGreaterThan(6)
    await app('.ticks').click()
    await expect.poll(() => app('.body').innerHTML()).toBe('Hello <em>all</em>')
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('en')
    await app('nav a').first().click()
    await expect.poll(() => page.title()).toBe('Team')
    expect(errors).toEqual([])
  })
})
