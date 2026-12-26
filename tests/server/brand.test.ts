import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileProject } from '@onesight/core'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { applyChange, applyValues, chooseBrand, copyFromBrand, createBrand, findBrands, knownValues, listBrandImages, loadLayers, loadProject, loadSite, readSiteFile, revisionOf, saveBrandImage, shareWithBrand, splitLayers, takeStep, withLayer } from './rust.js'

let root: string
let design: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'onesight-brand-')))
  design = join(root, 'one/design')
  await write('package.json', '{}')
  await write('one/design/tokens.css', ':root {\n  --ink: #111;\n  --link: var(--ink);\n  --gap: 8px;\n}\n')
  await write('one/design/app-badge/app-badge.html', '<template component="app-badge"><b class="b">New</b></template>\n')
  await write('one/design/app-badge/app-badge.css', '.b { color: var(--link) }\n')
  await write('one/design/app-card/app-card.html', '<template component="app-card"><p class="p"><app-badge></app-badge></p></template>\n')
  for (const name of ['app-badge', 'app-card']) await write(`one/design/${name}/${name}.fixtures.json`, '{ "default": { "props": {} } }\n')
  await write('two/design/tokens.css', ':root {\n  --ink: navy;\n}\n')
})
afterEach(() => rm(root, { recursive: true }))

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const read = (path: string): Promise<string | undefined> => readFile(join(root, path), 'utf8').catch(() => undefined)
const sources = async () => (await loadSite(design)).sources

it('is created, and another project uses it', async () => {
  expect(await findBrands(design)).toEqual([])
  await write('one/design/onesight.json', '{\n    "margin": 0\n}\n')
  expect(await createBrand(design, ' Acmé Co ')).toMatchObject({ ok: true })
  expect(await read('brands/acme-co/brand.json')).toBe('{\n  "name": "Acmé Co"\n}\n')
  expect(await read('one/design/onesight.json')).toBe('{\n    "brand": "../../brands/acme-co",\n    "margin": 0\n}\n')
  expect(await createBrand(design, 'acme co')).toMatchObject({ ok: false })
  expect(await createBrand(design, '¡!')).toMatchObject({ ok: false, message: 'Give the brand a name.' })
  const other = join(root, 'two/design')
  expect(await findBrands(other)).toEqual([{ name: 'Acmé Co', path: '../../brands/acme-co' }])
  expect(await chooseBrand(other, '../../elsewhere')).toMatchObject({ ok: false })
  expect(await chooseBrand(other, '../../brands/acme-co')).toMatchObject({ ok: true })
  expect((await loadLayers(other)).brand?.name).toBe('Acmé Co')
  expect(await takeStep(design, 'undo')).toMatchObject({ ok: true })
  expect(await read('one/design/onesight.json')).toBe('{\n    "margin": 0\n}\n')
  expect(await read('brands/acme-co/brand.json')).toBeUndefined()
  expect((await loadSite(other)).problems).toEqual(['onesight.json: "../../brands/acme-co" has no brand.json with a "name".'])
})

it('takes a component with what it needs, and gives it to every project', async () => {
  await createBrand(design, 'Acme')
  const before = await loadProject(design)
  expect(await shareWithBrand(design, await sources(), { component: 'app-card' })).toMatchObject({ ok: true })
  expect(await read('one/design/app-card/app-card.html')).toBeUndefined()
  expect(await read('one/design/tokens.css')).toBe(':root {\n  --gap: 8px;\n}\n')
  expect(await read('brands/acme/tokens.css')).toContain('--ink: #111;')
  const after = await loadProject(design)
  expect(after.components).toEqual(before.components)
  expect(compileProject(after).ok).toBe(true)

  const other = join(root, 'two/design')
  await chooseBrand(other, '../../brands/acme')
  expect(Object.keys((await loadProject(other)).components)).toEqual(['app-badge', 'app-card'])
  // Its own values go over the ones of the brand.
  const values = new Map(knownValues(await loadLayers(other), new Map()).map((value) => [value.name, value]))
  expect([...values.keys()].sort()).toEqual(['--ink', '--link'])
  expect(values.get('--link')).toMatchObject({ place: 'brand' })
  expect(values.get('--ink')).toMatchObject({ value: 'navy', place: 'project', brandValue: '#111' })

  // A change in the brand is written there.
  const badge = after.components['app-badge']!
  const change = [{ op: 'setStyle' as const, selector: '.b', declarations: { color: 'red' } }]
  expect(await applyChange(design, 'app-badge', revisionOf(badge), change)).toMatchObject({ ok: true })
  expect(await read('brands/acme/app-badge/app-badge.css')).toContain('red')
  expect((await loadProject(other)).components['app-badge']!.css).toContain('red')

  // And one only here, in a copy.
  expect(await copyFromBrand(other, 'app-badge')).toMatchObject({ ok: true })
  expect(await copyFromBrand(other, 'app-badge')).toMatchObject({ ok: false })
  const copy = (await loadProject(other)).components['app-badge']!
  await applyChange(other, 'app-badge', revisionOf(copy), [{ op: 'setStyle', selector: '.b', declarations: { color: 'blue' } }])
  expect(await read('two/design/app-badge/app-badge.css')).toContain('blue')
  expect(await read('brands/acme/app-badge/app-badge.css')).toContain('red')

  for (const _ of [1, 2]) expect(await takeStep(design, 'undo')).toMatchObject({ ok: true })
  expect(await loadProject(design)).toEqual(before)
  expect(await read('brands/acme/app-card/app-card.html')).toBeUndefined()
})

it('has its values changed for all, or only here', async () => {
  await createBrand(design, 'Acme')
  await shareWithBrand(design, await sources(), { values: ['--link'] })
  const change = async (name: string, before: string | null, value: string | null, here?: boolean) => applyValues(design, await sources(), [{ name, before, value, here }])
  expect(await change('--ink', '#111', 'black')).toMatchObject({ ok: true })
  expect(await read('brands/acme/tokens.css')).toContain('--ink: black;')
  expect(await change('--ink', 'black', null)).toMatchObject({ ok: false, message: '"--ink" is of the brand, and other apps can use it.' })
  expect(await change('--ink', 'black', 'red', true)).toMatchObject({ ok: true })
  expect(await read('one/design/tokens.css')).toContain('--ink: red;')
  expect(await read('brands/acme/tokens.css')).toContain('--ink: black;')
  // Without its own, the one of the brand is back, although it is used.
  expect(await change('--ink', 'red', null)).toMatchObject({ ok: true })
  expect(knownValues(await loadLayers(design), new Map()).find(({ name }) => name === '--ink')).toMatchObject({ value: 'black', place: 'brand' })
})

it('does not take what other apps would miss', async () => {
  expect(await shareWithBrand(design, new Map(), { component: 'app-card' })).toMatchObject({ ok: false, message: 'This app has no brand yet.' })
  await createBrand(design, 'Acme')
  await write('one/site.css', ':root { --site: red }')
  await write('one/design/onesight.json', '{ "brand": "../../brands/acme", "styles": ["../site.css"] }')
  await write('one/design/app-badge/app-badge.css', '.b { color: var(--site) }\n')
  expect(await shareWithBrand(design, await sources(), { component: 'app-badge' })).toMatchObject({ ok: false, message: expect.stringContaining('"--site" is in the styles of the site (../site.css)') })
  await write('one/design/types.ts', 'export interface User {\n  name: string\n}\n')
  await write('one/design/app-user/app-user.html', '<template component="app-user" props="user: User"><p>{user.name}</p></template>\n')
  await write('one/design/app-user/app-user.fixtures.json', '{ "default": { "props": { "user": { "name": "Ana" } } } }\n')
  expect(await shareWithBrand(design, await sources(), { component: 'app-user' })).toMatchObject({ ok: false, message: 'It needs something that the brand does not have.' })
})

it('has images for its apps', async () => {
  await createBrand(design, 'Acme')
  const logo = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
  expect(await saveBrandImage(await loadSite(design), 'Logo.svg', logo)).toBe('/@brand/images/logo.svg')
  const site = await loadSite(design)
  expect(await listBrandImages(site)).toEqual([{ url: '/@brand/images/logo.svg', bytes: logo.length }])
  expect((await readSiteFile(site, '/@brand/images/logo.svg'))?.content.equals(logo)).toBe(true)
  expect(await readSiteFile(site, '/@brand/../../package.json')).toBeUndefined()
})

it('tells which layer changed in a text of both', () => {
  const both = withLayer('a', 'b\n')
  expect(both).toBe('a\nb\n')
  expect(splitLayers(both, 'a', 'b\n')).toEqual({ under: 'a', over: 'b\n' })
  expect(splitLayers('a\nc\n', 'a', 'b\n')).toEqual({ under: 'a', over: 'c\n' })
  expect(splitLayers('x\nb\n', 'a', 'b\n')).toEqual({ under: 'x\n', over: 'b\n' })
  expect(splitLayers('x\ny', 'a', 'b')).toBeUndefined()
  expect(splitLayers('a\n\nc', 'a\n', '')).toEqual({ under: 'a\n', over: 'c' })
})

it('takes a new component that needs nothing of the app', async () => {
  const make = (html: string, style = 'blue') => applyChange(design, 'x-new', undefined, [
    { op: 'create', html }, { op: 'setStyle', selector: 'p', declarations: { color: style } },
  ], true)
  expect(await make('<p>a</p>')).toMatchObject({ ok: false, message: 'This app has no brand yet.' })
  await createBrand(design, 'Acme')
  expect(await make('<p><app-badge></app-badge></p>')).toMatchObject({ ok: false, message: 'It needs something that the brand does not have.' })
  expect(await make('<p>a</p>', 'var(--ink)')).toMatchObject({ ok: false, message: expect.stringContaining('--ink') })
  expect(await make('<p>a</p>')).toMatchObject({ ok: true })
  expect(await read('one/design/x-new/x-new.html')).toBeUndefined()
  expect(await read('brands/acme/x-new/x-new.css')).toContain('blue')
  await takeStep(design, 'undo')
  expect(await read('brands/acme/x-new/x-new.html')).toBeUndefined()
})
