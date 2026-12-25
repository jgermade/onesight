import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { loadLayers } from '../src/files.js'
import { loadSite } from '../src/index.js'
import type { ValueChange } from '../src/workspace.js'
import { applyValues, knownValues, takeStep } from '../src/workspace.js'

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'onesight-values-')))
  await write('package.json', '{}')
  await write('design/box-a/box-a.html', '<template component="box-a"><p class="a">A</p></template>\n')
  await write('design/box-a/box-a.css', '.a { color: var(--ink) }\n')
})
afterEach(() => rm(root, { recursive: true }))

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const read = (path: string): Promise<string> => readFile(join(root, path), 'utf8')
const change = async (...changes: ValueChange[]) => applyValues(join(root, 'design'), (await loadSite(join(root, 'design'))).sources, changes)

it('writes new values in the project, and undoes them', async () => {
  expect(await change({ name: '--space-1', before: null, value: '4px' }, { name: '--space-2', before: null, value: '8px' })).toMatchObject({ ok: true, files: ['tokens.css'] })
  expect(await read('design/tokens.css')).toBe(':root {\n  --space-1: 4px;\n  --space-2: 8px;\n}\n')
  expect(await takeStep(join(root, 'design'), 'undo')).toMatchObject({ ok: true })
  expect(await read('design/tokens.css')).toBe('')
})

it('changes the ones of the site where they are', async () => {
  await write('design/onesight.json', '{ "styles": ["../src/global.css"] }')
  await write('src/global.css', '@import "./values.css";\nbody { margin: 0 }\n')
  await write('src/values.css', ':root {\n  --ink: #111;\n}\n')
  const site = await loadSite(join(root, 'design'))
  expect(knownValues(await loadLayers(join(root, 'design')), site.sources)).toEqual([{ name: '--ink', value: '#111', file: join(root, 'src/values.css'), place: 'site', brandValue: undefined, uses: 1 }])
  expect(await change({ name: '--ink', before: '#111', value: 'navy' }, { name: '--paper', before: null, value: 'white' })).toMatchObject({ ok: true })
  expect(await read('src/values.css')).toBe(':root {\n  --ink: navy;\n  --paper: white;\n}\n')
  expect(await read('src/global.css')).toBe('@import "./values.css";\nbody { margin: 0 }\n')
  // Nobody loses a change, or a value in use.
  expect(await change({ name: '--ink', before: '#111', value: 'red' })).toMatchObject({ ok: false, reason: 'conflict' })
  expect(await change({ name: '--paper', before: null, value: 'red' })).toMatchObject({ ok: false, reason: 'conflict' })
  expect(await change({ name: '--ink', before: 'navy', value: null })).toMatchObject({ ok: false, message: '"--ink" is used 1 times. Change those first.' })
  // All or none.
  expect(await change({ name: '--paper', before: 'white', value: null }, { name: '--x', before: null, value: 'a; b' })).toMatchObject({ ok: false, reason: 'invalid' })
  expect(await read('src/values.css')).toContain('--paper')
  expect(await change({ name: '--paper', before: 'white', value: null })).toMatchObject({ ok: true })
  await takeStep(join(root, 'design'), 'undo')
  await takeStep(join(root, 'design'), 'undo')
  expect(await read('src/values.css')).toBe(':root {\n  --ink: #111;\n}\n')
})
