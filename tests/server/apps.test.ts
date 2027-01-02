import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyChange, applyName, createServer, exportToSite, findEntries, loadProject, revisionOf, startHttp, takeStep, turnDesign, usesOf } from './rust.js'

let root: string
let design: string
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const read = (path: string): Promise<string | undefined> => readFile(join(root, path), 'utf8').catch(() => undefined)
const fixtures = (props: object = {}): string => JSON.stringify({ default: { props } })

/** Every file under a directory, with its text. */
async function textsIn(path: string): Promise<Record<string, string>> {
  const files = (await readdir(join(root, path), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  const names = files.map((entry) => join(entry.parentPath, entry.name)).sort()
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name.slice(root.length + 1), await readFile(name, 'utf8')])))
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'onesight-apps-')))
  design = join(root, 'web/design')
  await put('onesight.project.json', '{}')
  await put('brands/acme/brand.json', '{ "name": "Acme" }')
  await put('brands/acme/tokens.css', ':root {\n  --ink: #111;\n}\n')
  await put('brands/acme/types.ts', 'export interface Person {\n  id: string\n  name: string\n}\n')
  await put('brands/acme/app-badge/app-badge.html', '<template component="app-badge"><b class="a">New</b></template>\n')
  await put('brands/acme/app-badge/app-badge.css', '.a { color: var(--ink); }\n')
  await put('brands/acme/app-badge/app-badge.fixtures.json', fixtures())
  await put('web/package.json', '{ "type": "module" }')
  await put('web/design/onesight.json', JSON.stringify({
    name: 'Web', brand: '../../brands/acme', content: { path: '../texts/{language}', languages: ['es', 'en'] },
    export: { astro: { to: '../src/design', as: 'web', pages: '../src/pages' }, vue: { to: '../src/vue', as: 'application', router: 'history' } },
  }))
  await put('web/design/main-menu/main-menu.html', '<template component="main-menu" props="isOpen: boolean"><nav data-open="{isOpen}"><button type="button" on-click="press()">Menu</button><a view="home">Home</a><a view="team">Team</a></nav></template>\n')
  await put('web/design/main-menu/main-menu.fixtures.json', fixtures({ isOpen: true }))
  await put('web/design/home/home.html', '<template view="home" props="title: string; isOpen: boolean">\n  <main><main-menu isOpen="{isOpen}" on-press="toggle()"></main-menu><app-badge></app-badge><h1>{title}</h1><button type="button" on-click="greet()">Hi</button></main>\n</template>\n')
  await put('web/design/home/home.css', 'h1 { color: var(--ink); }\n@keyframes enter { from { opacity: 0; } }\nmain { animation: enter 1s; }\n')
  await put('web/design/home/home.fixtures.json', fixtures({ title: { $content: 'home.yml#title' }, isOpen: false }))
  await put('web/design/home/home.client.ts', "import type { Handlers } from './home.types'\n\nexport const on: Handlers = { greet: () => alert('Hi') }\n")
  await put('web/design/team/team.html', '<template view="team" props="people: Person[]"><ul><template each="person of people" key="person.id"><li><a view="person" with-id="{person.id}">{person.name}</a></li></template></ul></template>\n')
  await put('web/design/team/team.fixtures.json', fixtures({ people: [{ id: 'x', name: 'Example' }] }))
  await put('web/design/person/person.html', '<template view="person" props="id: string; person: Person"><p>{person.name}</p></template>\n')
  await put('web/design/person/person.fixtures.json', fixtures({ id: 'x', person: { id: 'x', name: 'Example' } }))
  await put('web/design/views.json', JSON.stringify({ start: 'home', views: {
    home: { title: { $content: 'home.yml#title' }, state: { isOpen: false }, on: { toggle: { toggle: 'isOpen' } } },
    team: { title: 'Team', path: { es: '/equipo', en: '/team' } },
    person: { path: { es: '/equipo/{id}', en: '/team/{id}' }, params: ['id'] },
  } }))
  await put('web/texts/es/home.yml', 'title: Hola\n')
  await put('web/texts/en/home.yml', 'title: Hello\n')
})
afterEach(() => rm(root, { recursive: true }))

const exported = async (): Promise<Record<string, string>> => {
  const { errors, problems } = await exportToSite(design)
  expect([errors, problems]).toEqual([[], []])
  return textsIn('web/src')
}

describe('a design with views', () => {
  it('becomes an app, and what it exports is the same', async () => {
    const before = await exported()
    const brand = await textsIn('brands')
    expect(Object.keys(before)).toContain('web/src/design/home/home.client.ts')
    const { deleted, notes } = await turnDesign(design)
    expect(deleted).toContain('views.json')
    expect(notes.join('\n')).toMatch(/app-badge[^]*"isOpen" only is or is not, in home/)
    expect(Object.keys(await textsIn('web/design')).map((name) => name.slice('web/design/'.length))).toEqual([
      'app-badge/app-badge.css', 'app-badge/app-badge.fixtures.json', 'app-badge/app-badge.html', 'main-menu/main-menu.fixtures.json', 'main-menu/main-menu.html', 'onesight.json', 'types.ts',
      'web/home.client.ts', 'web/home.css', 'web/home.fixtures.json', 'web/home.html', 'web/person.fixtures.json', 'web/person.html', 'web/team.fixtures.json', 'web/team.html', 'web/web.app.json',
    ])
    expect(await textsIn('brands')).toEqual(brand)
    // From nothing too, and not only over what was there.
    expect(await exported()).toEqual(before)
    await rm(join(root, 'web/src'), { recursive: true })
    expect(await exported()).toEqual(before)
    await expect(turnDesign(design)).rejects.toThrow('apps already')
  })

  it('stays as it was if it cannot be turned', async () => {
    const before = await textsIn('.')
    await expect(turnDesign(design, 'main-menu')).rejects.toThrow('already the name')
    await expect(turnDesign(join(root, 'brands/acme'))).rejects.toThrow('It is a brand')
    await put('web/design/web/notes.txt', 'Mine')
    await expect(turnDesign(design)).rejects.toThrow('already a directory "web"')
    await rm(join(root, 'web/design/web'), { recursive: true })
    expect(await textsIn('.')).toEqual(before)
  })

  it('keeps the files that are not of the design', async () => {
    await put('web/design/home/notes.txt', 'Mine')
    const { notes } = await turnDesign(design)
    expect(notes.join('\n')).toContain('"home" has files that are not of the design')
    expect(await read('web/design/home/notes.txt')).toBe('Mine')
  })
})

/** What the editor asks for. */
const asked = async <T>(act: (post: (path: string, body: object) => Promise<Response>) => Promise<T>): Promise<T> => {
  const server = await startHttp(design, { port: 0 })
  try {
    return await act((path, body) => fetch(`${server.url}api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
  } finally {
    await server.close()
  }
}

it('the editor turns a design with views in one step, which can be undone', async () => {
  const before = await textsIn('web/design')
  await asked(async (post) => {
    expect((await post('turn', {})).status).toBe(200)
    expect(await read('web/design/web/home.html')).toContain('<template state="home"')
    expect(await read('web/design/home/home.html')).toBeUndefined()
    expect((await post('undo', {})).status).toBe(200)
  })
  expect(await textsIn('web/design')).toEqual(before)
})

describe('a design with apps', () => {
  beforeEach(async () => { await turnDesign(design) })

  it('is one of the first screen', async () => {
    const { entries } = await findEntries(root)
    expect(entries.map(({ name, components }) => [name, components])).toEqual([['Acme', 1], ['Web', 2]])
  })

  it('gives another name to a state or to the app, and back', async () => {
    const before = await textsIn('web/design')
    expect((await usesOf(design, 'component', 'web/team')).components).toEqual(['main-menu'])
    expect(await applyName(design, { action: 'rename', kind: 'component', name: 'web/team', to: 'people' })).toMatchObject({ ok: true })
    expect(await read('web/design/main-menu/main-menu.html')).toContain('<a state="people">')
    expect(await read('web/design/web/team.html')).toBeUndefined()
    expect(JSON.parse((await read('web/design/web/web.app.json'))!).states.people.title).toBe('Team')
    await takeStep(design, 'undo')
    expect(await textsIn('web/design')).toEqual(before)
    expect(await applyName(design, { action: 'rename', kind: 'component', name: 'web', to: 'the-site' })).toMatchObject({ ok: true })
    expect(await read('web/design/the-site/the-site.app.json')).toBeDefined()
    await takeStep(design, 'undo')
    expect(await textsIn('web/design')).toEqual(before)
    expect(await applyName(design, { action: 'remove', kind: 'component', name: 'web/team' })).toMatchObject({ ok: false, message: expect.stringContaining('"main-menu"') })
  })

  it('has components of its own, and the brand stays as it is', async () => {
    const create = { op: 'create', html: '<p>New</p>' } as const
    expect(await applyChange(design, 'app-note', undefined, [create], true)).toMatchObject({ ok: false, message: expect.stringContaining('only how it looks') })
    await put('brands/acme/app-note/app-note.html', '<template component="app-note"><i></i></template>\n')
    await put('brands/acme/app-note/app-note.fixtures.json', fixtures())
    expect(Object.keys((await loadProject(design)).components)).not.toContain('app-note')
    expect(await applyChange(design, 'app-note', undefined, [create])).toMatchObject({ ok: true })
    expect(await read('web/design/app-note/app-note.html')).toContain('New')
    expect(await read('brands/acme/app-note/app-note.html')).toContain('<i>')
  })

  it('makes an app of a component, with what it needs and what it tells', async () => {
    await put('web/design/pay-form/pay-form.html', `<template component="pay-form" props="total: number; note?: string; size: 'sm' | 'md' = 'md'">\n  <form data-size="{size}"><p>{note}</p><button type="button" on-click="pay(total)">{total}</button></form>\n</template>\n`)
    await put('web/design/pay-form/pay-form.css', 'p { color: red; }\n')
    await put('web/design/pay-form/pay-form.fixtures.json', fixtures({ total: 3 }))
    const revised = async (name: string, op: object) =>
      applyChange(design, name, revisionOf((await loadProject(design)).components[name]!), [op as never])
    expect(await revised('pay-form', { op: 'turnIntoApp', state: 'form' })).toMatchObject({ ok: true })
    expect(JSON.parse((await read('web/design/pay-form/pay-form.app.json'))!)).toEqual({
      needs: { total: 'number', 'note?': 'string', size: "'sm' | 'md' = 'md'" }, tells: { pay: 'number' }, start: 'form', states: { form: { on: { pay: { tell: 'pay', value: '$value' } } } },
    })
    expect(await read('web/design/pay-form/form.html')).toContain('<template state="form" props="total: number;')
    expect(await read('web/design/pay-form/form.css')).toBe('p { color: red; }\n')
    expect(await read('web/design/pay-form/pay-form.html')).toBeUndefined()

    // What remembers something is a component inside of the state, and what others are put in is not an app.
    await put('web/design/fold-box/fold-box.html', '<template component="fold-box" props="name: string" remembers="isOpen: boolean = false"><button type="button" aria-expanded="{isOpen}" on-click="isOpen = !isOpen">{name}</button></template>\n')
    await put('web/design/fold-box/fold-box.fixtures.json', fixtures({ name: 'Fold' }))
    expect(await revised('fold-box', { op: 'turnIntoApp' })).toMatchObject({ ok: true })
    expect(await read('web/design/fold-box/main.html')).toContain('<fold-box-main name="{name}"></fold-box-main>')
    expect(await read('web/design/fold-box-main/fold-box-main.html')).toContain('remembers=')
    await put('web/design/card-box/card-box.html', '<template component="card-box"><div><slot></slot></div></template>\n')
    await put('web/design/card-box/card-box.fixtures.json', fixtures())
    expect(await revised('card-box', { op: 'turnIntoApp' })).toMatchObject({ ok: false, message: expect.stringContaining('nothing goes inside of an app from outside') })
    expect((await loadProject(design)).components['card-box']).toBeDefined()
  })

  it('says which app is exported when there are several', async () => {
    expect(await applyChange(design, 'shop', undefined, [{ op: 'createApp' }])).toMatchObject({ ok: true })
    expect(await applyChange(design, 'shop/start', undefined, [{ op: 'create', html: '<p>Shop</p>' }])).toMatchObject({ ok: true })
    expect((await exportToSite(design)).errors.join()).toContain('it needs to say which one is exported, in "app": shop, web')
    const settings = JSON.parse((await read('web/design/onesight.json'))!) as object
    await asked(async (post) => {
      expect((await post('app', { app: 'other' })).status).toBe(422)
      expect((await post('app', { app: 'web' })).status).toBe(200)
    })
    expect(JSON.parse((await read('web/design/onesight.json'))!)).toEqual({ ...settings, app: 'web' })
    expect((await exportToSite(design)).errors).toEqual([])
    expect(await read('web/src/design/team/team.types.ts')).toBeDefined()
    expect(await read('web/src/design/start/start.types.ts')).toBeUndefined()
  })
})

it('an assistant makes an app of several states, one inside another', async () => {
  const empty = join(root, 'empty')
  await put('empty/onesight.json', '{}')
  const [near, far] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '0.0.0' })
  await Promise.all([createServer(empty).connect(far), client.connect(near)])
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; failed: boolean }> => {
    const result = await client.callTool({ name, arguments: args })
    return { text: (result.content as { text: string }[]).map(({ text }) => text).join('\n'), failed: result.isError === true }
  }
  const revision = async (component: string): Promise<string> => /revision: (\w+)/.exec((await call('read_component', { component })).text)![1]!
  const apply = async (component: string, ops: object[], isNew = false): Promise<string> => {
    const { text, failed } = await call('apply_ops', { component, ops, ...(!isNew && { revision: await revision(component) }) })
    expect(failed, text).toBe(false)
    return text
  }
  try {
    expect((await call('apply_ops', { component: 'pay-now/card', ops: [{ op: 'create', html: '<p></p>' }] })).text).toContain('Create it first, with "createApp"')
    await apply('pay-now', [{ op: 'createApp' }, { op: 'setApp', settings: { needs: { total: 'number' }, keeps: { name: 'string' }, tells: { finished: 'string' } } }], true)
    await apply('pay-now/card', [{ op: 'create', html: '<main><p>{total}</p><input on-change="write($value)"></main>' }, { op: 'addProp', name: 'total', type: 'number', fixture: 1 }], true)
    await apply('pay-now/thanks', [{ op: 'create', html: '<button type="button" on-click="close()">{name}</button>' }, { op: 'addProp', name: 'name', type: 'string', fixture: 'Ada' }], true)
    const wrong = await call('apply_ops', { component: 'pay-now/card', revision: await revision('pay-now/card'), ops: [{ op: 'setState', settings: { on: { write: { go: 'thanks' } } } }] })
    expect(wrong).toMatchObject({ failed: true, text: expect.stringContaining('the app may not have it yet') })
    await apply('pay-now/thanks', [{ op: 'setState', settings: { on: { close: { tell: 'finished', value: '{name}' } } } }])
    const text = await apply('pay-now/card', [{ op: 'setState', settings: { on: { write: { go: 'thanks', keep: { name: '$value' } } } } }])
    expect(text).toContain('--- card.html ---')
    expect(text).toContain('--- what it does ---')
    expect((await call('read_component', { component: 'pay-now' })).text).toContain('card (/): goes to thanks (with write)')

    await apply('web', [{ op: 'createApp' }], true)
    await apply('web/home', [{ op: 'create', html: '<main><pay-now total="3" on-finished="done($value)"></pay-now></main>' }], true)
    const listed = (await call('list_components')).text
    expect(listed).toContain('pay-now\n  in: web/home\n  needs: total: number\n  tells: finished(string)')
    expect(listed).toContain('--- states of the apps ---')
    expect((await call('apply_ops', { component: 'web/home', revision: await revision('web/home'), ops: [{ op: 'setView', settings: {} }] })).text).toContain('setState')
    expect((await call('export', { target: 'vue', component: 'web/home' })).text).toContain('has the app "pay-now" inside')
  } finally {
    await client.close()
  }
})
