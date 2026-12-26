import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { SAME_PIXELS } from '../parity/bundle.js'
import { exportToSite } from './rust.js'

/* A web of Astro whose pages a server makes when somebody asks for them. The adapter is the smallest one: a site has its own. */

let root: string
let browser: Browser
let page: Page
let errors: string[]
let address: string
let close: () => void
const fixtures = (props: object): string => JSON.stringify({ default: { props } })
const PAGE = 'src/pages/[...path].astro'
const settings = (render: string | undefined): string => JSON.stringify({
  content: { path: '../texts/{language}', languages: ['es', 'en'] },
  export: { astro: { to: '../src/design', as: 'web', pages: '../src/pages', ...(render && { render }) } },
})
const files: Record<string, string> = {
  'package.json': '{ "type": "module" }',
  'design/onesight.json': settings(undefined),
  'design/types.ts': 'export interface Person {\n  id: string\n  name: string\n}\n',
  'design/sign-in/sign-in.html': '<template view="sign-in"><h1>Sign in</h1></template>',
  'design/sign-in/sign-in.fixtures.json': fixtures({}),
  'design/team/team.html': `<template view="team" props="user: string; people: Person[]; q?: string; isOpen: boolean; search: string">
  <main data-open="{isOpen}"><h1>{user}</h1><p class="q">{q}</p><button type="button" class="menu" aria-expanded="{isOpen}" on-click="menu()">Menu</button>
    <template if="isOpen"><nav><a view="about">About</a></nav></template>
    <template if="!isOpen"><i>Closed</i></template>
    <input value="{search}" on-input="type($value)"><b class="typed">[{search}]</b>
    <ul><template each="person of people" key="person.id"><li><a view="person" with-id="{person.id}">{person.name}</a></li></template></ul>
  </main>
</template>`,
  'design/team/team.fixtures.json': fixtures({ user: 'Example', people: [{ id: 'x', name: 'Example' }], isOpen: true, search: '' }),
  'design/person/person.html': '<template view="person" props="id: string; person: Person; visits: number"><main><h1>{person.name}</h1><p class="visits">{visits}</p></main></template>',
  'design/person/person.fixtures.json': fixtures({ id: 'x', person: { id: 'x', name: 'Example' }, visits: 0 }),
  'design/about/about.html': '<template view="about" props="title: string"><h1>{title}</h1></template>',
  'design/about/about.fixtures.json': fixtures({ title: { $content: 'app.yml#about' } }),
  'design/not-found/not-found.html': '<template view="not-found" props="text: string"><p class="lost">{text}</p></template>',
  'design/not-found/not-found.fixtures.json': fixtures({ text: { $content: 'app.yml#lost' } }),
  'design/views.json': JSON.stringify({
    start: 'sign-in',
    views: {
      team: { path: { es: '/equipo', en: '/team' }, params: ['q'], state: { isOpen: false, search: '' }, on: { menu: { toggle: 'isOpen' }, type: { set: 'search', to: '$value' } } },
      person: { path: { es: '/equipo/{id}', en: '/team/{id}' }, params: ['id'] },
    },
  }),
  'texts/es/app.yml': 'about: Acerca\nlost: No hay nada\n',
  'texts/en/app.yml': 'about: About\nlost: Nothing here\n',
  // The code of the user.
  'src/people.ts': "export const people = [{ id: '1', name: 'Ada' }, { id: '2', name: 'Alan </script>' }]\nexport const counted = { visits: 0 }\n",
  'src/design/team/team.code.ts': `import { people } from '../../people'
import type { Load } from './team.types'
export const load: Load = ({ astro, request, language, address }) => {
  const user = astro.cookies.get('user')?.value
  if (!user) throw Response.redirect(new URL(address('sign-in', language), request.url))
  return { user, people }
}
`,
  'src/design/person/person.code.ts': `import { counted, people } from '../../people'
import type { Head, Load } from './person.types'
export const load: Load = async ({ params }) => {
  const person = people.find(({ id }) => id === params.id)
  if (params.id === 'broken') throw new Error('The database is away')
  if (!person) throw new Response(null, { status: 404 })
  return { person, visits: ++counted.visits }
}
export const head: Head = ({ data }) => ({ title: data.person.name })
`,
  // One that does not change is made with the site.
  'src/pages/en/about.astro': "---\nimport { page } from '../../design/web'\nexport const prerender = true\nconst { View, data } = await page('about', 'en', {}, Astro)\n---\n<body data-static><View {...data} /></body>\n",
  'adapter/server.js': "import { createApp } from 'astro/app/entrypoint'\nconst app = createApp()\nexport const render = (request) => app.render(request)\n",
}
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const change = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const read = (path: string): Promise<string> => readFile(join(root, path), 'utf8')
const ask = (path: string, headers: Record<string, string> = {}): Promise<Response> => fetch(`${address}${path}`, { headers, redirect: 'manual' })
const SIGNED = { cookie: 'user=Eve' }

beforeAll(async () => {
  const scratch = fileURLToPath(new URL('../../.tmp', import.meta.url))
  await mkdir(scratch, { recursive: true })
  delete process.env.BASE_URL
  root = await realpath(await mkdtemp(join(scratch, 'ssr-')))
  for (const [path, text] of Object.entries(files)) await change(path, text)
  // It was a web made with the site until now.
  const first = await exportToSite(join(root, 'design'))
  expect([first.errors, first.problems]).toEqual([[], []])
  expect(await read(PAGE)).toContain('getStaticPaths')
  await change('design/onesight.json', settings('server'))
  const { errors, problems, warnings, changed } = await exportToSite(join(root, 'design'))
  expect([errors, problems, warnings]).toEqual([[], [], []])
  expect(changed).toContain(join(root, PAGE))
  expect(await read(PAGE)).toContain('await pageAt(Astro)')

  const { build } = await import('astro')
  await build({
    root, configFile: false, logLevel: 'error', devToolbar: { enabled: false }, vite: { resolve: { noExternal: ['cookie'] } },
    adapter: {
      name: 'smallest',
      hooks: {
        'astro:config:done': ({ setAdapter }) => setAdapter({
          name: 'smallest', serverEntrypoint: pathToFileURL(join(root, 'adapter/server.js')), entrypointResolution: 'auto',
          supportedAstroFeatures: { serverOutput: 'stable', staticOutput: 'stable', hybridOutput: 'stable', sharpImageService: 'stable' },
        }),
      },
    },
  } as Parameters<typeof build>[0])
  const entry = join(root, 'dist/server/entry.mjs')
  const { render } = await import(/* @vite-ignore */ pathToFileURL(entry).href) as { render: (request: Request) => Promise<Response> }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, address)
    const file = join(root, 'dist/client', decodeURIComponent(url.pathname), extname(url.pathname) ? '' : 'index.html')
    const known = await readFile(file).catch(() => undefined)
    if (known) return void response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'text/plain' }).end(known)
    const answer = await render(new Request(url, { headers: request.headers as Record<string, string> }))
    response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()))
  }).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  close = () => { server.close(); server.closeAllConnections() }
  browser = await chromium.launch(SAME_PIXELS)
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
})

it('makes each page when it is asked, with its data', async () => {
  const first = await ask('en/team/1/')
  expect(first.status).toBe(200)
  const html = await first.text()
  expect(html).toContain('<html lang="en">')
  expect(html).toContain('<title>Ada</title>')
  expect(html).toMatch(/<h1[^>]*>Ada<\/h1>/)
  expect(html).toMatch(/class="visits"[^>]*>1</)
  expect(html).toContain(`hreflang="es" href="${address}equipo/1/"`)
  expect(await (await ask('equipo/1')).text()).toMatch(/class="visits"[^>]*>2</)
  // What somebody writes is only text.
  const other = await (await ask('equipo/2/')).text()
  expect(other).toContain('Alan &lt;/script&gt;')
  expect(other).not.toContain('Alan </script>')
})

it('sends to another page, and says when there is nothing', async () => {
  const sent = await ask('en/team/')
  expect([sent.status, sent.headers.get('location')]).toEqual([302, `${address}en/`])
  expect(await (await ask('en/team/', SIGNED)).text()).toContain('Eve')
  for (const [path, text] of [['equipo/9/', 'No hay nada'], ['en/team/9/', 'Nothing here'], ['nowhere/at/all', 'No hay nada'], ['en/not-found/', 'Nothing here']] as const) {
    const answer = await ask(path)
    expect([path, answer.status]).toEqual([path, 404])
    expect(await answer.text()).toContain(text)
  }
  // A failure is not a page that does not exist.
  expect((await ask('equipo/broken/')).status).toBe(500)
  const made = await (await ask('en/about/')).text()
  expect(made).toContain('data-static')
  expect(made).toContain('About')
})

it('starts in the browser without changing anything', async () => {
  const path = `${address}en/team/?q=${encodeURIComponent('</script><img src=x onerror=alert(1)>--><b>')}`
  /** What can be seen, and what there is without the marks of the export. */
  const seen = async (page: Page): Promise<unknown> => ({
    picture: (await page.screenshot()).toString('base64'),
    html: await page.evaluate(() => {
      const copy = document.body.cloneNode(true) as HTMLElement
      copy.querySelectorAll('script, template[data-onesight-away]').forEach((one) => one.remove())
      return copy.innerHTML.replace(/<!--[^]*?-->/g, '').trim()
    }),
  })
  const plain = await browser.newContext({ javaScriptEnabled: false, extraHTTPHeaders: SIGNED })
  const still = await plain.newPage()
  await still.goto(path)
  await page.setExtraHTTPHeaders(SIGNED)
  await page.goto(path)
  await expect.poll(() => page.locator('template[data-onesight-away]').count()).toBe(0)
  expect(await seen(page)).toEqual(await seen(still))
  expect(await page.locator('.q').innerText()).toBe('</script><img src=x onerror=alert(1)>--><b>')
  expect(await page.locator('img').count()).toBe(0)
  await plain.close()

  await page.locator('.menu').click()
  expect(await page.locator('nav a').innerText()).toBe('About')
  await page.locator('input').fill('Hi')
  expect(await page.locator('.typed').innerText()).toBe('[Hi]')
  expect(errors).toEqual([])
})

it('has types for what the browser asks', async () => {
  await change('src/wrong.ts', "import type { Load } from './design/person/person.types'\nimport { page } from './design/web'\nexport const load: Load = ({ request }) => ({ visits: request.nothing })\nvoid page('about', 'en', {})\n")
  await change('types/files.d.ts', "declare module '*.astro' {\n  const component: any\n  export default component\n}\n")
  await change('tsconfig.json', JSON.stringify({
    compilerOptions: { strict: true, noUncheckedIndexedAccess: true, noEmit: true, target: 'ES2023', lib: ['ES2023', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'Bundler', types: ['vite/client'], skipLibCheck: true },
    include: ['src/**/*.ts', 'types'],
  }))
  const tsc = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, [tsc, '-p', root]).catch((error: { stdout: string }) => error)
  const found = stdout.split('\n').filter((line) => line.includes('error TS')).map((line) => line.replace(/.*src\//, ''))
  expect(found).toEqual([expect.stringContaining('wrong.ts(3,'), expect.stringContaining('wrong.ts(4,')])
}, 30_000)

it('never changes the page that somebody wrote', async () => {
  const mine = `${await read(PAGE)}<!-- mine -->\n`
  await change(PAGE, mine)
  await change('design/onesight.json', settings(undefined))
  const { warnings } = await exportToSite(join(root, 'design'))
  expect(warnings).toContainEqual(expect.stringContaining('[...path].astro is yours, and it is for pages made in a server'))
  expect(await read(PAGE)).toBe(mine)
})
