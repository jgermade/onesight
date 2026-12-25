import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Entry } from '../src/home.js'
import { HomeError, createEntry, findEntries, startHome } from '../src/home.js'
import type { RunningServer } from '../src/index.js'
import { loadProject } from '../src/files.js'

let folder: string
beforeEach(async () => { folder = await realpath(await mkdtemp(join(tmpdir(), 'onesight-home-'))) })
afterEach(() => rm(folder, { recursive: true }))
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(folder, path)), { recursive: true })
  await writeFile(join(folder, path), text)
}
const read = (path: string): Promise<string> => readFile(join(folder, path), 'utf8')
const component = (name: string): string => `<template component="${name}"><p>a</p></template>`
const brief = (entries: readonly Entry[]): unknown[] => entries.map(({ path, name, brand, isBrand, components }) => [path, name, isBrand ? 'is a brand' : brand, components])

describe('the first screen', () => {
  it('finds projects and brands, and not what is exported or installed', async () => {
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

  it('creates a brand and a project that uses it, where there is no repository', async () => {
    const brand = await createEntry(folder, 'brand', ' Café Ñandú ')
    expect(brand).toBe('brands/cafe-nandu')
    const project = await createEntry(folder, 'project', 'Web', brand)
    expect(JSON.parse(await read('web/onesight.json'))).toEqual({ name: 'Web', public: 'public', brand: '../brands/cafe-nandu' })
    expect(await read('onesight.workspace.json')).toBe('{}\n')
    await put('brands/cafe-nandu/tokens.css', ':root { --color-a: red; }')
    expect((await loadProject(join(folder, project))).tokens).toContain('--color-a')
    expect(brief(await findEntries(folder))).toEqual([[brand, 'Café Ñandú', 'is a brand', 0], ['web', 'Web', brand, 0]])

    await expect(createEntry(folder, 'project', 'web')).rejects.toThrow('There is already something in "web".')
    await expect(createEntry(folder, 'project', '../..')).rejects.toThrow(HomeError)
    await expect(createEntry(folder, 'project', 'b', '../other')).rejects.toThrow('There is no brand')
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

  it('opens each project in a server of its own, once', async () => {
    expect(await (await fetch(server.url)).text()).toBe('the screen')
    const first = (await (await post('api/home/open', { path: 'web' })).json()) as { url: string }
    expect(await (await post('api/home/open', { path: 'web' })).json()).toEqual(first)
    expect(first.url).not.toBe(server.url)
    expect(await (await fetch(first.url)).text()).toBe('the editor')
    const state = (await (await fetch(`${first.url}api/project`)).json()) as { self: unknown }
    expect(state.self).toEqual({ name: 'web', isBrand: false, home: server.url })
  })

  it('lets the projects of a directory without a repository reach their brand', async () => {
    await put('plain/brands/acme/brand.json', '{ "name": "Acme" }')
    await put('plain/web/onesight.json', '{ "brand": "../brands/acme" }')
    await (await startHome(join(folder, 'plain'), { port: 0, editorDirectory: join(folder, 'editor') })).close()
    expect(brief(await findEntries(join(folder, 'plain')))).toEqual([['brands/acme', 'Acme', 'is a brand', 0], ['web', 'web', 'brands/acme', 0]])
  })

  it('gives only what is of a project', async () => {
    expect((await fetch(`${server.url}@project/web/a.svg`)).status).toBe(200)
    for (const path of ['secret/b.svg', 'web%2F..%2Fsecret/b.svg', 'web/%2e%2e%2f%2e%2e%2fsecret%2fb.svg', '..%2Feditor/home.html']) {
      expect((await fetch(`${server.url}@project/${path}`)).status, path).toBe(404)
    }
    expect((await fetch(`${server.url}api/home/project?path=secret`)).status).toBe(404)
    expect((await post('api/home/open', { path: 'secret' })).status).toBe(404)
    expect((await post('api/home/open', { path: 'web' }, { Origin: 'http://example.com' })).status).toBe(403)
    expect((await post('api/home/create', { kind: 'project', name: 'a' }, { 'Content-Type': 'text/plain' })).status).toBe(415)
    expect((await post('api/home/create', { kind: 'project', name: 'web' })).status).toBe(422)
  })
})
