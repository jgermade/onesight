import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { exportToSite } from './rust.js'

/* A web of two languages made of views, built by Astro. */

let root: string
const files = {
  'package.json': '{ "type": "module" }',
  'design/onesight.json': JSON.stringify({
    content: { path: '../texts/{language}', languages: ['es', 'en'] },
    export: { astro: { to: '../src/design', as: 'web', pages: '../src/pages' } },
  }),
  'design/types.ts': 'export interface Person {\n  id: string\n  name: string\n}\n\nexport interface Language {\n  code: string\n  url: string\n  current?: string\n}\n',
  'design/tokens.css': ':root {\n  --ink: #123;\n}\n',
  'design/main-menu/main-menu.html': '<template component="main-menu" props="home: string; team: string"><nav><a view="home">{home}</a><a view="team" class="team">{team}</a></nav></template>',
  'design/main-menu/main-menu.fixtures.json': '{ "default": { "props": { "home": "Home", "team": "Team" } } }',
  'design/home/home.html': '<template view="home" props="title: RichText; home: string; team: string; languages: Language[]"><main><template each="one of languages" key="one.code"><a href="{one.url}" hreflang="{one.code}" aria-current="{one.current}">{one.code}</a></template><main-menu home="{home}" team="{team}"></main-menu><h1>{title}</h1></main></template>',
  'design/home/home.css': 'h1 { color: var(--ink); }\n',
  'design/home/home.fixtures.json': '{ "default": { "props": { "title": { "$content": "home.yml#title" }, "home": { "$content": "menu.yml#home" }, "team": { "$content": "menu.yml#team" }, "languages": [] } } }',
  'design/team/team.html': '<template view="team" props="people: Person[]; isOpen: boolean; languages: Language[]"><ul data-open="{isOpen}"><template each="person of people" key="person.id"><li><a view="person" with-id="{person.id}" with-from="a list">{person.name}</a></li></template></ul></template>',
  'design/team/team.fixtures.json': '{ "default": { "props": { "people": [{ "id": "x", "name": "Example" }], "isOpen": true, "languages": [] } } }',
  'design/person/person.html': '<template view="person" props="id: string; from?: string; person: Person"><p>{person.name}</p></template>',
  'design/person/person.fixtures.json': '{ "default": { "props": { "id": "x", "person": { "id": "x", "name": "Example" } } } }',
  'design/views.json': JSON.stringify({
    start: 'home',
    views: {
      home: { title: { $content: 'home.yml#page.title' }, description: { $content: 'home.yml#page.description' } },
      team: { title: 'Team', path: { es: '/equipo', en: '/team' }, state: { isOpen: false } },
      person: { path: { es: '/equipo/{id}', en: '/team/{id}' }, params: ['id', 'from'] },
    },
  }),
  'texts/es/home.yml': 'title: Hola <em>a todos</em>\npage:\n  title: Inicio\n  description: Una web\n',
  'texts/en/home.yml': 'title: Hello <em>all</em>\npage:\n  title: Home\n  description: A web\n',
  'texts/es/menu.yml': 'home: Inicio\nteam: Equipo\n',
  'texts/en/menu.yml': 'home: Home\nteam: Team\n',
}
const change = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const read = (path: string): Promise<string> => readFile(join(root, path), 'utf8')
const page = async (path: string): Promise<string> => (await read(`dist/${path}index.html`)).replace(/ data-c-[\w-]+="[^"]*"/g, '')
const build = async (base?: string): Promise<void> => {
  const { build } = await import('astro')
  await build({
    root, configFile: false, logLevel: 'error', site: 'https://example.com', ...(base && { base }), devToolbar: { enabled: false },
    vite: { resolve: { noExternal: ['cookie'] } },
  } as Parameters<typeof build>[0])
}

beforeAll(async () => {
  // Inside the repository, where Astro is found.
  const scratch = fileURLToPath(new URL('../../.tmp', import.meta.url))
  await mkdir(scratch, { recursive: true })
  // Vitest sets it, and Astro takes it for the one of the site.
  delete process.env.BASE_URL
  root = await realpath(await mkdtemp(join(scratch, 'web-')))
  for (const [path, text] of Object.entries(files)) await change(path, text)
})
afterAll(() => rm(root, { recursive: true, force: true }))

describe('a web of the views', () => {
  it('says what is an example, and writes the page once', async () => {
    const { errors, problems, warnings, changed } = await exportToSite(join(root, 'design'))
    expect([errors, problems]).toEqual([[], []])
    expect(warnings).toEqual([
      expect.stringContaining('home: it shows the example of "languages"'),
      expect.stringContaining('person: it shows the example of "person"'),
      expect.stringContaining('team: it shows the example of "people", "languages"'),
      expect.stringContaining('person: its address needs {id}'),
    ])
    expect(changed).toContain(join(root, 'src/pages/[...path].astro'))
    await change('src/pages/[...path].astro', `${await read('src/pages/[...path].astro')}<!-- mine -->\n`)
    expect((await exportToSite(join(root, 'design'))).changed).toEqual([])
  })

  it('has a page for each view and language, with their links and texts', async () => {
    // What several views need, once.
    await change('src/design/shared.code.ts', `import type { Load } from './shared.types'
export const load: Load = ({ alternates }) => ({
  languages: alternates.map(({ language, address, isCurrent }) => ({ code: language, url: address, ...(isCurrent && { current: 'true' }) })),
})
`)
    await change('src/design/team/team.code.ts', `import type { Load } from './team.types'
export const load: Load = async ({ language }) => ({ people: [{ id: 'ada l', name: language === 'es' ? 'Ada (es)' : 'Ada' }] })
`)
    await change('src/design/person/person.code.ts', `import type { Head, Load, Pages } from './person.types'
export const pages: Pages = () => [{ id: 'ada l' }, { id: 'alan' }]
export const load: Load = ({ params }) => ({ person: { id: params.id, name: params.id.toUpperCase() } })
export const head: Head = ({ data }) => ({ title: data.person.name })
`)
    expect((await exportToSite(join(root, 'design'))).warnings).toEqual([])
    await build()
    const [home, english, team, person] = await Promise.all([page(''), page('en/'), page('en/team/'), page('equipo/alan/')])
    expect(home).toContain('<html lang="es">')
    expect(home).toContain('<title>Inicio</title>')
    expect(home).toContain('<meta name="description" content="Una web">')
    expect(home).toContain('<h1>Hola <em>a todos</em></h1>')
    expect(home).toContain('<a href="/" aria-current="page">Inicio</a><a class="team" href="/equipo/">Equipo</a>')
    expect(home).toContain('<a href="/" hreflang="es" aria-current="true">es</a><a href="/en/" hreflang="en">en</a>')
    expect(home).toContain('<link rel="alternate" hreflang="en" href="https://example.com/en/">')
    expect(english).toContain('<html lang="en">')
    expect(english).toContain('<a href="/en/" aria-current="page">Home</a><a class="team" href="/en/team/">Team</a>')
    expect(team).toContain('<ul data-open="false"><li><a href="/en/team/ada%20l/?from=a%20list">Ada</a></li></ul>')
    expect(person).toContain('<title>ALAN</title>')
    expect(person).toContain('<p>ALAN</p>')
    expect(await page('en/team/ada l/')).toContain('<link rel="canonical" href="https://example.com/en/team/ada%20l/">')
  }, 60_000)

  it('can have every language in the address, no slash at the end and a base', async () => {
    await change('design/onesight.json', files['design/onesight.json'].replace('"as":"web"', '"as":"web","prefixFirst":true,"endSlash":false'))
    expect((await exportToSite(join(root, 'design'))).problems).toEqual([])
    await rm(join(root, 'dist'), { recursive: true })
    await build('/docs')
    expect(await page('es/')).toContain('<a href="/docs/es" aria-current="page">Inicio</a><a class="team" href="/docs/es/equipo">')
    expect(await page('en/')).toContain('<html lang="en">')
  }, 60_000)

  it.each([
    [{ vue: { to: '../src/design', as: 'web' } }, 'Only astro makes a web'],
    [{ astro: { to: '../src/design', as: 'application' } }, 'Only vue, react and svelte make an application'],
    [{ react: { to: '../src/design', as: 'application', router: 'vue-router' } }, 'Vue Router is only for vue'],
    [{ svelte: { to: '../src/design', as: 'application', router: 'other' } }, 'It is "history" or "vue-router"'],
    [{ astro: { to: '../src/design', as: 'web', render: 'edge' } }, 'It is "build" or "server"'],
    [{ vue: { to: '../src/design', as: 'application', render: 'server' } }, 'It is only for a web'],
    [{ vue: { to: '../src/design', as: 'application', endSlash: true } }, 'or for an application with a "router"'],
    [{ astro: { to: '../src/design', pages: '../src/pages' } }, 'It is only for a web'],
    [{ astro: { as: 'web' } }, 'astro to: Invalid input: expected string'],
    [{ astro: { to: '../src/design', as: 'web', pages: '../../../../..' } }, 'is outside'],
  ])('refuses %j', async (settings, message) => {
    await change('design/onesight.json', JSON.stringify({ content: JSON.parse(files['design/onesight.json']).content, export: settings }))
    const { errors, problems } = await exportToSite(join(root, 'design'))
    expect([...errors, ...problems].join('\n')).toContain(message)
  })
})
