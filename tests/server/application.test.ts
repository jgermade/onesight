import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import vue from '@vitejs/plugin-vue'
import { chromium, type Browser, type Page } from 'playwright'
import { build, type PluginOption } from 'vite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { checkMenus, menus, menusSettings } from './menus.js'
import { exportToSite } from './rust.js'

/* The same application of four views in each framework, with and without addresses, in a browser. */

type Framework = 'vue' | 'react' | 'svelte'
/** What is only of each framework: how the application starts, and a value that changes alone, which its code uses. */
const FRAMEWORKS: Record<Framework, { main: (router: string | undefined) => string; mainFile: string; use: string; plugins: () => PluginOption[] }> = {
  vue: {
    mainFile: 'src/main.ts',
    main: (router) => (router === 'vue-router'
      ? "import { createApp, h } from 'vue'\nimport { createRouter, createWebHistory, RouterView } from 'vue-router'\nimport { routes } from './design/router'\nconst Help = { render: () => h('p', { class: 'help' }, 'Help') }\nconst router = createRouter({ history: createWebHistory(import.meta.env.BASE_URL), routes: [...routes, { path: '/help', component: Help }] })\nrouter.beforeEach((to) => (to.query.no === 'yes' ? false : true))\nObject.assign(window, { router })\ncreateApp({ render: () => h(RouterView) }).use(router).mount('#app')\n"
      : "import { createApp } from 'vue'\nimport App from './design/App.vue'\ncreateApp(App).mount('#app')\n"),
    use: `import { onUnmounted, ref } from 'vue'
import type { Handlers, Use } from './about.types'
export const use: Use = () => { const ticks = ref(5); const timer = setInterval(() => ticks.value++, 20); onUnmounted(() => clearInterval(timer)); return { ticks } }
`,
    plugins: () => [vue()],
  },
  react: {
    mainFile: 'src/main.tsx',
    main: () => "import { StrictMode } from 'react'\nimport { createRoot } from 'react-dom/client'\nimport App from './design/App'\ncreateRoot(document.getElementById('app')!).render(<StrictMode><App /></StrictMode>)\n",
    use: `import { useEffect, useState } from 'react'
import type { Handlers, Use } from './about.types'
export const use: Use = () => { const [ticks, setTicks] = useState(5); useEffect(() => { const timer = setInterval(() => setTicks((last) => last + 1), 20); return () => clearInterval(timer) }, []); return { ticks } }
`,
    plugins: () => [],
  },
  svelte: {
    mainFile: 'src/main.ts',
    main: () => "import { mount } from 'svelte'\nimport App from './design/App.svelte'\nmount(App, { target: document.getElementById('app')! })\n",
    use: `import { readable, fromStore } from 'svelte/store'
import type { Handlers, Use } from './about.types'
const all = readable(5, (_, update) => { const timer = setInterval(() => update((last) => last + 1), 20); return () => clearInterval(timer) })
export const use: Use = () => { const ticks = fromStore(all); return { get ticks() { return ticks.current } } }
`,
    plugins: () => [svelte({ configFile: false })],
  },
}
const CASES: readonly (readonly [Framework, string | undefined, string])[] = [
  ['vue', undefined, '/'], ['vue', 'history', '/'], ['vue', 'vue-router', '/docs/'], ['react', undefined, '/'], ['react', 'history', '/docs/'], ['svelte', undefined, '/'], ['svelte', 'history', '/'],
]

let browser: Browser
let page: Page
let errors: string[]
const content = (key: string): object => ({ $content: `app.yml#${key}` })
const fixtures = (props: object, more: object = {}): string => JSON.stringify({ default: { props }, ...more })
const PERSON = { id: 'x', name: 'Example' }
const files = (framework: Framework, router: string | undefined): Record<string, string> => ({
  'package.json': '{ "type": "module" }',
  'design/onesight.json': JSON.stringify({ content: { path: '../texts/{language}', languages: ['es', 'en'] }, export: { [framework]: { to: '../src/design', as: 'application', ...(router && { router }) } } }),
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
  'design/user-list/user-list.html': '<template view="user-list" props="page: number; kind?: \'all\' | \'new\'; isSeen: boolean"><p class="page" data-seen="{isSeen}">{page} {kind}</p><a view="user-list" with-page="{page}" with-kind="all" class="next" on-click="see()">All</a></template>'.replace('<p', '<div><p').replace('</template>', '</div></template>'),
  'design/user-list/user-list.fixtures.json': fixtures({ page: 1, isSeen: false }),
  'design/not-found/not-found.html': '<template view="not-found"><p class="lost">Nothing here</p></template>',
  'design/not-found/not-found.fixtures.json': fixtures({}),
  ...menus,
  'design/views.json': JSON.stringify({
    start: 'sign-in',
    views: {
      'sign-in': { title: 'Sign in', state: { name: '' }, on: { type: { set: 'name', to: '$value' } } },
      team: { title: { $content: 'app.yml#team' }, state: { isOpen: false, search: '' }, on: { toggleMenu: { toggle: 'isOpen' }, open: { go: 'person', with: { id: '$value' } } } },
      person: { path: '/person/{id}', params: ['id'], state: { draft: '' }, on: { write: { set: 'draft', to: '$value' } } },
      menus: menusSettings,
      'user-list': { path: '/users/{page}', params: ['page', 'kind'], state: { isSeen: false }, on: { see: { set: 'isSeen', to: true } } },
      about: { state: { isOpen: true }, on: { toggleMenu: { toggle: 'isOpen' } } },
    },
  }),
  'texts/es/app.yml': 'team: Equipo\nabout: Acerca\nbody: Hola <em>a todos</em>\n',
  'texts/en/app.yml': 'team: Team\nabout: About\nbody: Hello <em>all</em>\n',
  // The code of the user.
  'src/people.ts': `export const account = { value: '' }
const people = [{ id: '1', name: 'Ada' }, { id: '2', name: 'Alan' }]
const wait = () => new Promise((done) => setTimeout(done, 60))
export const find = async (text: string) => { await wait(); return people.filter(({ name }) => name.toLowerCase().includes(text.toLowerCase())) }
export const one = async (id: string) => { await wait(); const found = people.find((person) => person.id === id); if (!found) throw new Error('There is no person ' + id); return { ...found } }
export const rename = async (id: string, name: string) => { await wait(); people.find((person) => person.id === id)!.name = name }
`,
  [FRAMEWORKS[framework].mainFile]: `import { go } from './design/navigation'\nObject.assign(window, { goTo: (id: string) => go('person', { id }), openMenus: () => go('menus') })\n${FRAMEWORKS[framework].main(router)}`,
  'index.html': `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/${FRAMEWORKS[framework].mainFile}"></script></body></html>`,
})
const code = (framework: Framework): Record<string, string> => ({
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
  'src/design/about/about.code.ts': `${FRAMEWORKS[framework].use}export const on: Handlers = { speak: ({ language, actions }) => actions.speak(language === 'es' ? 'en' : 'es') }
`,
})
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const app = (selector: string) => page.locator(`#app ${selector}`)

beforeAll(async () => { browser = await chromium.launch() })
afterAll(() => browser?.close())

describe.each(CASES)('an application of the views in %s, with the router %s, at %s', (framework, router, base) => {
let root: string
let address: string
let close: () => void
const write = async (all: Record<string, string>): Promise<void> => {
  for (const [path, text] of Object.entries(all)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
}

beforeAll(async () => {
  const scratch = fileURLToPath(new URL('../../.tmp', import.meta.url))
  await mkdir(scratch, { recursive: true })
  delete process.env.BASE_URL
  root = await realpath(await mkdtemp(join(scratch, 'application-')))
  await write(files(framework, router))
  const { errors, problems, warnings } = await exportToSite(join(root, 'design'))
  expect([errors, problems]).toEqual([[], []])
  expect(warnings).toContain('person: nothing hears "save", "leave". Say where it goes, or write it in person/person.code.ts.')
  expect(warnings).toContainEqual(expect.stringContaining('about: it shows the example of "account", "ticks"'))
  await write(code(framework))
  expect((await exportToSite(join(root, 'design'))).warnings).toEqual([])
  await build({ root, base, configFile: false, logLevel: 'error', plugins: FRAMEWORKS[framework].plugins(), mode: 'development', build: { minify: false } })
  const server = createServer(async (request, response) => {
    // Every address of the application is the same page.
    const wanted = request.url!.slice(base.length - 1)
    const path = wanted.startsWith('/assets/') ? wanted : '/index.html'
    const text = await readFile(join(root, 'dist', path)).catch(() => undefined)
    response.writeHead(text ? 200 : 404, { 'Content-Type': TYPES[extname(path)] ?? 'text/plain' }).end(text)
  }).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}${base}`
  close = () => { server.close(); server.closeAllConnections() }
}, 60_000)
afterAll(async () => {
  close?.()
  await rm(root, { recursive: true, force: true })
})
beforeEach(async () => {
  await page?.close()
  page = await browser.newPage()
  page.setDefaultTimeout(5000)
  errors = []
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message))
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type()) && !message.text().includes('favicon')) errors.push(message.text()) })
  await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
  await page.goto(address)
})
const signIn = async (): Promise<void> => {
  await app('input').fill('Eve')
  await app('button').click()
  await app('.search').waitFor()
}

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

  it('closes a menu with Escape, or with a click out of it', async () => {
    await page.evaluate(() => (window as unknown as { openMenus: () => Promise<void> }).openMenus())
    await app('.around').waitFor()
    await checkMenus(page)
    expect(errors).toEqual([])
  })

  it('has types that the code of the user can trust', async () => {
    // The scripts of the files that are not TypeScript.
    const scripts = { vue: ['App.vue'], react: [], svelte: ['App.svelte', 'Page.svelte'] }[framework]
    const checks = await Promise.all(scripts.map(async (file) => {
      const script = /<script[^>]*>\n([^]*?)<\/script>/.exec(await readFile(join(root, 'src/design', file), 'utf8'))![1]!
      return [`src/design/${file}.check.ts`, framework === 'vue' ? `${script}\nexport { Page }\n` : script] as const
    }))
    await write({
      ...Object.fromEntries(checks),
      'types/files.d.ts': `declare module '*.css' {}
declare module '*.vue' {
  const component: import('vue').DefineComponent
  export default component
}
declare module '*.svelte' {
  const component: import('svelte').Component<any>
  export default component
}
`,
      'src/wrong.ts': "import { go } from './design/navigation'\nimport type { Handlers } from './design/person/person.types'\nvoid go('person')\nexport const on: Handlers = { save: (draft: number) => void draft }\n",
      'tsconfig.json': JSON.stringify({
        compilerOptions: { strict: true, noUncheckedIndexedAccess: true, noEmit: true, target: 'ES2023', lib: ['ES2023', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'Bundler', types: ['vite/client', ...(framework === 'svelte' ? ['svelte'] : [])], jsx: 'react-jsx', skipLibCheck: true },
        include: ['src/**/*.ts', 'src/**/*.tsx', 'types'],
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

  it('uses what is only of its framework, and changes the language', async () => {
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

  if (!router) return
  const at = (): string => page.url().slice(address.length - 1)

  it('follows the address of the browser, and changes it', async () => {
    await signIn()
    // It began again: there is nothing to go back to.
    await expect.poll(at).toBe('/team')
    await app('.menu').click()
    expect(await app('nav a').evaluateAll((links) => links.map((link) => link.getAttribute('href')))).toEqual([`${base}team`, `${base}about`])
    await app('li button').first().click()
    await expect.poll(() => app('h1').innerText()).toBe('Ada')
    expect(at()).toBe('/person/1')
    await app('input').fill('not saved')
    await page.goBack()
    await app('.search').waitFor()
    expect(at()).toBe('/team')
    expect(await app('nav').count()).toBe(1)
    await page.goForward()
    // As it was.
    await expect.poll(() => app('input').inputValue()).toBe('not saved')
    await app('.back').click()
    await app('.search').waitFor()
    await app('.about').click()
    await expect.poll(at).toBe('/about')
    await app('.ticks').click()
    await expect.poll(at).toBe('/en/about')
    await expect.poll(() => app('.body').innerHTML()).toBe('Hello <em>all</em>')
    expect(errors).toEqual([])
  })

  it('opens an address, and goes back after loading the page again', async () => {
    await page.goto(`${address}en/person/2`)
    await expect.poll(() => app('h1').innerText()).toBe('Alan')
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('en')
    await page.evaluate(() => (window as unknown as { goTo: (id: string) => Promise<void> }).goTo('1'))
    await expect.poll(() => app('h1').innerText()).toBe('Ada')
    expect(at()).toBe('/en/person/1')
    await page.reload()
    await expect.poll(() => app('h1').innerText()).toBe('Ada')
    await app('.back').click()
    await expect.poll(() => app('h1').innerText()).toBe('Alan')
    expect(at()).toBe('/en/person/2')
    // Another language, by its address.
    await page.goto(`${address}about`)
    await expect.poll(() => app('.body').innerHTML()).toBe('Hola <em>a todos</em>')
    expect(errors).toEqual([])
  })

  it('reads the types of an address, and says when there is nothing in it', async () => {
    await page.goto(`${address}users/2/?kind=new&other=1`)
    await expect.poll(() => app('.page').innerText()).toBe('2 new')
    // What the design does with a click, and then the link.
    await app('.next').click()
    await expect.poll(() => app('.page').innerText()).toBe('2 all')
    expect([at(), await app('.page').getAttribute('data-seen')]).toEqual(['/users/2?kind=all', 'false'])
    await page.goBack()
    await expect.poll(() => app('.page').innerText()).toBe('2 new')
    expect(await app('.page').getAttribute('data-seen')).toBe('true')
    for (const path of ['users/two', 'nowhere/at/all']) {
      await page.goto(`${address}${path}`)
      await app('.lost').waitFor()
      expect(at()).toBe(`/${path}`)
    }
    expect(errors).toEqual([])
  })

  if (router !== 'vue-router') return
  it('lives with the other routes and the guards of Vue Router', async () => {
    const push = (to: string): Promise<void> => page.evaluate(async (to) => { await (window as unknown as { router: { push: (to: string) => Promise<unknown> } }).router.push(to) }, to)
    await signIn()
    await push('/person/2')
    await expect.poll(() => app('h1').innerText()).toBe('Alan')
    await push('/person/1?no=yes')
    expect(await app('h1').innerText()).toBe('Alan')
    await page.evaluate(() => (window as unknown as { router: { push: (to: string) => Promise<unknown> } }).router.push('/help'))
    await app('.help').waitFor()
    await page.goBack()
    await expect.poll(() => app('h1').innerText()).toBe('Alan')
    await app('.back').click()
    await app('.search').waitFor()
    expect(errors).toEqual([])
    await page.evaluate(() => (window as unknown as { goTo: (id: string) => Promise<void> }).goTo('a/b ñ'))
    await expect.poll(() => app('h1').innerText()).toBe('Not found')
    expect(at()).toBe(`/person/${encodeURIComponent('a/b ñ')}`)
    expect(errors).toEqual([expect.stringContaining('There is no person a/b ñ')])
  })
})
