import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Found, RunningServer } from './rust.js'
import { HomeError, createEntry, findEntries, loadProject, removeEntry, renameEntry, restoreEntry, startHome } from './rust.js'

let folder: string
beforeEach(async () => { folder = await realpath(await mkdtemp(join(tmpdir(), 'onesight-home-'))) })
afterEach(() => rm(folder, { recursive: true }))
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(folder, path)), { recursive: true })
  await writeFile(join(folder, path), text)
}
const read = (path: string): Promise<string> => readFile(join(folder, path), 'utf8')
const component = (name: string): string => `<template component="${name}"><p>a</p></template>`
const brief = ({ entries }: Found): unknown[] => entries.map(({ path, name, brand, isBrand, components }) => [path, name, isBrand ? 'is a brand' : brand, components])

describe('the first screen', () => {
  it('finds apps and brands, and not what is exported or installed', async () => {
    await put('brands/acme/brand.json', '{ "name": "Acme" }')
    await put('web/design/onesight.json', '{ "brand": "../../brands/acme" }')
    await put('web/design/x-a/x-a.html', component('x-a'))
    await put('web/src/design/x-a/x-a.html', '<!-- Generated --><p>a</p>')
    await put('web/node_modules/lib/onesight.json', '{}')
    await put('shop/x-b/x-b.html', component('x-b'))
    await put('other/readme.md', 'a')
    await put('package.json', '{}')
    expect(brief(await findEntries(folder))).toEqual([['brands/acme', 'Acme', 'is a brand', 0], ['shop', 'shop', null, 1], ['web/design', 'web', 'brands/acme', 1]])
  })

  it('creates a brand and an app that uses it, where there is no repository', async () => {
    const brand = await createEntry(folder, 'brand', ' Café Ñandú ')
    expect(brand).toBe('brands/cafe-nandu')
    const app = await createEntry(folder, 'app', 'Web', '', brand)
    expect(JSON.parse(await read('apps/web/onesight.json'))).toEqual({ name: 'Web', public: 'public', brand: '../../brands/cafe-nandu' })
    expect(await read('onesight.project.json')).toBe('{}\n')
    await put('brands/cafe-nandu/tokens.css', ':root { --color-a: red; }')
    expect((await loadProject(join(folder, app))).tokens).toContain('--color-a')
    expect(brief(await findEntries(folder))).toEqual([[brand, 'Café Ñandú', 'is a brand', 0], ['apps/web', 'Web', brand, 0]])

    await expect(createEntry(folder, 'app', 'web')).rejects.toThrow('There is already something in "apps/web".')
    await expect(createEntry(folder, 'app', '../..')).rejects.toThrow(HomeError)
    await expect(createEntry(folder, 'app', 'b', '', '../other')).rejects.toThrow('The project has no brand')
  })
})

describe('projects', () => {
  const projects = async (): Promise<unknown[]> => (await findEntries(folder)).projects.map(({ path, name }) => [path, name])
  const inside = async (): Promise<unknown[]> => (await findEntries(folder)).entries.map(({ path, project }) => [path, project])

  it('have several brands and several apps, and do not reach each other', async () => {
    const acme = await createEntry(folder, 'project', 'Acme & co')
    const other = await createEntry(folder, 'project', 'Other')
    expect([acme, await read('acme-co/onesight.project.json')]).toEqual(['acme-co', '{\n  "name": "Acme & co"\n}\n'])
    const [main, kids] = [await createEntry(folder, 'brand', 'Main', acme), await createEntry(folder, 'brand', 'Kids', acme)]
    for (const [name, brand] of [['Web', main], ['Shop', main], ['Games', kids]] as const) await createEntry(folder, 'app', name, acme, brand)
    expect(await projects()).toEqual([['acme-co', 'Acme & co'], ['other', 'Other']])
    expect(brief(await findEntries(folder))).toEqual([
      ['acme-co/apps/games', 'Games', 'acme-co/brands/kids', 0], ['acme-co/brands/kids', 'Kids', 'is a brand', 0], ['acme-co/brands/main', 'Main', 'is a brand', 0],
      ['acme-co/apps/shop', 'Shop', 'acme-co/brands/main', 0], ['acme-co/apps/web', 'Web', 'acme-co/brands/main', 0],
    ])

    await expect(createEntry(folder, 'app', 'Web', other, main)).rejects.toThrow('The project has no brand in "acme-co/brands/main".')
    await expect(createEntry(folder, 'app', 'Web', 'nothing')).rejects.toThrow('There is no project in "nothing".')
    await put('other/apps/web/onesight.json', '{ "brand": "../../../acme-co/brands/main" }')
    await put('acme-co/brands/main/tokens.css', ':root { --color-a: red; }')
    expect((await loadProject(join(folder, 'acme-co/apps/web'))).tokens).toContain('--color-a')
    expect((await loadProject(join(folder, 'other/apps/web'))).tokens).not.toContain('--color-a')
  })

  it('are the repositories with a design, and the directory itself for what is in none', async () => {
    await put('site/.git/HEAD', 'a')
    await put('site/onesight.json', '{}')
    await put('site/brands/acme/brand.json', '{ "name": "Acme" }')
    await put('code/.git/HEAD', 'a')
    await put('code/main.ts', 'a')
    expect(await projects()).toEqual([['site', 'site']])
    await put('loose/onesight.json', '{}')
    expect(await projects()).toEqual(expect.arrayContaining([['', folder.split('/').at(-1)], ['site', 'site']]))
    expect(await inside()).toEqual([['site/brands/acme', 'site'], ['loose', ''], ['site', 'site']])
    // The app and the project are in the same directory, and each one has its name.
    await renameEntry(folder, 'project', 'site', 'Acme')
    await renameEntry(folder, 'app', 'site', 'Web')
    expect([await read('site/onesight.project.json'), JSON.parse(await read('site/onesight.json'))]).toEqual(['{\n  "name": "Acme"\n}\n', { name: 'Web' }])
  })

  it('are deleted when nothing is left in them', async () => {
    const path = await createEntry(folder, 'project', 'Acme')
    const app = await createEntry(folder, 'app', 'Web', path)
    await expect(removeEntry(folder, 'project', path)).rejects.toThrow('"Acme" has "Web". Delete those first.')
    await removeEntry(folder, 'app', app)
    await put('acme/notes.md', 'a')
    await expect(removeEntry(folder, 'project', path)).rejects.toThrow('files that are not of the design (notes.md)')
    await rm(join(folder, 'acme/notes.md'))
    const id = await removeEntry(folder, 'project', path)
    expect(await projects()).toEqual([])
    await restoreEntry(folder, id)
    expect(await projects()).toEqual([['acme', 'Acme']])
  })
})

describe('what the first screen changes', () => {
  beforeEach(async () => {
    await put('brands/acme/brand.json', '{ "name": "Acme", "$note": "a" }')
    await put('web/onesight.json', '{\n    "margin": 0,\n    "brand": "../brands/acme"\n}\n')
    await put('web/x-a/x-a.html', component('x-a'))
    await put('web/public/a.svg', '<svg/>')
    await put('package.json', '{}')
  })

  it('has another name, and is in the same place', async () => {
    await renameEntry(folder, 'app', 'web', ' The "$1" web ')
    expect(await read('web/onesight.json')).toBe('{\n    "name": "The \\"$1\\" web",\n    "margin": 0,\n    "brand": "../brands/acme"\n}\n')
    await renameEntry(folder, 'app', 'web', 'Web')
    expect(await read('web/onesight.json')).toBe('{\n    "name": "Web",\n    "margin": 0,\n    "brand": "../brands/acme"\n}\n')
    await renameEntry(folder, 'brand', 'brands/acme', 'Ácme')
    expect(await read('brands/acme/brand.json')).toBe('{ "name": "Ácme", "$note": "a" }')
    // Without settings, it has the name of the directory.
    await put('shop/x-b/x-b.html', component('x-b'))
    await renameEntry(folder, 'app', 'shop', 'Shop')
    expect(JSON.parse(await read('shop/onesight.json'))).toEqual({ name: 'Shop' })
    await expect(renameEntry(folder, 'app', 'web', ' ')).rejects.toThrow(HomeError)
    await expect(renameEntry(folder, 'app', '../web', 'a')).rejects.toThrow(HomeError)
  })

  it('goes to the trash, and comes back', async () => {
    await expect(removeEntry(folder, 'brand', 'brands/acme')).rejects.toThrow('"Acme" is the brand of "web".')
    await mkdir(join(folder, 'web/x-gone'))
    const id = await removeEntry(folder, 'app', 'web')
    expect(brief(await findEntries(folder))).toEqual([['brands/acme', 'Acme', 'is a brand', 0]])
    expect(await read('.onesight/.gitignore')).toBe('*\n')
    const brand = await removeEntry(folder, 'brand', 'brands/acme')
    expect((await findEntries(folder)).entries).toEqual([])
    await restoreEntry(folder, brand)
    await restoreEntry(folder, id)
    expect(await read('web/public/a.svg')).toBe('<svg/>')
    expect(brief(await findEntries(folder))).toEqual([['brands/acme', 'Acme', 'is a brand', 0], ['web', 'web', 'brands/acme', 1]])
    await expect(restoreEntry(folder, id)).rejects.toThrow('not in the trash')
    await expect(restoreEntry(folder, '../web')).rejects.toThrow(HomeError)
  })

  it('stays if it has something else', async () => {
    await put('web/src/main.ts', 'a')
    await expect(removeEntry(folder, 'app', 'web')).rejects.toThrow('files that are not of the design (src)')
    await put('x-c/x-c.html', component('x-c'))
    await expect(removeEntry(folder, 'app', '')).rejects.toThrow('cannot be deleted')
    expect(await read('web/src/main.ts')).toBe('a')
  })
})

describe('its server', () => {
  let server: RunningServer
  beforeEach(async () => {
    await put('editor/home.html', 'the screen')
    await put('editor/index.html', 'the editor')
    await put('all/package.json', '{}')
    await put('all/web/onesight.json', '{ "public": "public" }')
    await put('all/web/public/a.svg', '<svg/>')
    await put('all/secret/b.svg', '<svg/>')
    server = await startHome(join(folder, 'all'), { port: 0, editorDirectory: join(folder, 'editor') })
  })
  afterEach(() => server.close())
  const post = (path: string, body: unknown, headers = {}): Promise<Response> =>
    fetch(server.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

  const home = async (): Promise<{ entries: { path: string; url: string }[] }> => (await fetch(`${server.url}api/home`)).json() as never

  it('has the editor of each app under its path, without opening it before', async () => {
    expect(await (await fetch(server.url)).text()).toBe('the screen')
    expect((await home()).entries).toMatchObject([{ path: 'web', url: 'web/-/' }])
    expect(await (await fetch(`${server.url}web/-/`)).text()).toBe('the editor')
    const state = (await (await fetch(`${server.url}web/-/api/project`)).json()) as { self: unknown }
    expect(state.self).toEqual({ name: 'web', isBrand: false, home: '../../' })
    expect((await fetch(`${server.url}web/-/a.svg`)).status).toBe(200)
    // The MCP server of each app is next to its editor.
    const answer = await post('web/-/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(((await answer.json()) as { result: { tools: unknown[] } }).result.tools.length).toBeGreaterThan(5)
  })

  it('tells the paths from what is asked to an editor', async () => {
    await put('all/onesight.json', '{ "name": "Root" }')
    await put('all/api/project/onesight.json', '{ "name": "Api" }')
    await put('all/-/Señal/onesight.json', '{ "name": "Mark" }')
    const found = (await home()).entries
    const named = await Promise.all(found.map(async ({ path, url }) => {
      const { self } = (await (await fetch(`${server.url}${url}api/project`)).json()) as { self: { name: string; home: string } }
      expect(new URL(self.home, server.url + url).href).toBe(server.url)
      return [path, url, self.name]
    }))
    expect(named).toEqual(expect.arrayContaining([['', '-/', 'Root'], ['api/project', 'api/project/-/', 'Api'], ['-/Señal', '%2D/Se%C3%B1al/-/', 'Mark'], ['web', 'web/-/', 'web']]))
  })

  it('closes the editor of what is deleted', async () => {
    const stream = await fetch(`${server.url}web/-/api/events?client=a`)
    expect((await post('api/home/remove', { kind: 'app', path: 'web' })).status).toBe(200)
    // It ends.
    expect(await stream.text()).toContain(':')
    expect((await fetch(`${server.url}web/-/api/project`)).status).toBe(404)
  })

  it('lets the apps of a directory without a repository reach their brand', async () => {
    await put('plain/brands/acme/brand.json', '{ "name": "Acme" }')
    await put('plain/web/onesight.json', '{ "brand": "../brands/acme" }')
    await (await startHome(join(folder, 'plain'), { port: 0, editorDirectory: join(folder, 'editor') })).close()
    expect(brief(await findEntries(join(folder, 'plain')))).toEqual([['brands/acme', 'Acme', 'is a brand', 0], ['web', 'web', 'brands/acme', 0]])
  })

  it('gives only what is of an app', async () => {
    expect((await fetch(`${server.url}@files/web/a.svg`)).status).toBe(200)
    for (const path of ['secret/b.svg', 'web%2F..%2Fsecret/b.svg', 'web/%2e%2e%2f%2e%2e%2fsecret%2fb.svg', '..%2Feditor/home.html']) {
      expect((await fetch(`${server.url}@files/${path}`)).status, path).toBe(404)
    }
    expect((await fetch(`${server.url}api/home/design?path=secret`)).status).toBe(404)
    for (const path of ['secret', 'editor', 'web%2F..%2Fsecret', '..%2Fall%2Fweb', 'web%00', '%zz', '']) {
      expect((await fetch(`${server.url}${path}/-/`)).status, path).toBe(404)
    }
    expect((await fetch(`${server.url}web/-/%2e%2e%2fonesight.json`)).status).toBe(404)
    expect((await post('web/-/api/undo', {}, { Origin: 'http://example.com' })).status).toBe(403)
    expect((await post('api/home/create', { kind: 'app', name: 'a' }, { 'Content-Type': 'text/plain' })).status).toBe(415)
    expect((await post('api/home/create', { kind: 'project', name: 'web' })).status).toBe(422)
  })
})
