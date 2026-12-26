import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { startHttp, type RunningServer } from '../server/rust.js'
import { allow, editorDirectory, page } from './harness.js'

let site: string
let running: RunningServer
const write = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(site, path)), { recursive: true })
  await writeFile(join(site, path), text)
}
const read = (path: string): Promise<string | undefined> => readFile(join(site, path), 'utf8').catch(() => undefined)
const settings = async (): Promise<unknown> => JSON.parse(await read('design/onesight.json') ?? '{}')
const mode = (name: string) => page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: new RegExp(`^${name}`) })

beforeEach(async () => {
  site = await mkdtemp(join(tmpdir(), 'onesight-integration-'))
  await write('package.json', '{ "dependencies": { "vue": "^3.5.0" } }')
  await write('src/main.ts', '')
  await write('design/onesight.json', '{\n    "margin": 0\n}\n')
  await write('design/team/team.html', '<template view="team" props="name: string; isOpen: boolean">\n  <main><b hidden="{!isOpen}">{name}</b><button type="button" on-click="leave()">Out</button><button type="button" on-click="toggle()">Show</button></main>\n</template>\n')
  await write('design/team/team.fixtures.json', '{ "default": { "props": { "name": "Ada", "isOpen": true } } }\n')
  await write('design/about/about.html', '<template view="about"><main><h1>About</h1></main></template>\n')
  await write('design/about/about.fixtures.json', '{ "default": { "props": {} } }\n')
  await write('design/views.json', '{ "start": "team", "views": { "team": { "state": { "isOpen": false }, "on": { "toggle": { "toggle": "isOpen" } } } } }\n')
  running = await startHttp(join(site, 'design'), { port: 0, editorDirectory })
  await page.goto(`${running.url}#%2Fintegration`)
})
afterEach(async () => {
  // It would go on asking to a server that is closed.
  await page.goto('about:blank')
  await running.close()
  await rm(site, { recursive: true })
})

it('exports an application, and begins the code of its views', async () => {
  // What the site uses is offered.
  await page.getByRole('button', { name: 'Export to Vue, in ../src/design' }).click()
  const vue = page.getByRole('region', { name: 'Vue' })
  await vue.waitFor()
  expect(await read('design/onesight.json')).toBe('{\n    "margin": 0,\n  "export": {\n    "vue": "../src/design"\n  }\n}\n')
  await expect.poll(() => read('src/design/team/team.vue')).toContain('Generated from team.')

  await vue.getByRole('button', { name: /^Application/ }).click()
  const item = (name: string) => vue.getByRole('listitem').filter({ has: page.getByRole('button', { name, exact: true }) })
  await item('team').getByText('Needs code', { exact: true }).waitFor()
  await item('team').locator('.need').first().hover()
  expect(await settings()).toMatchObject({ export: { vue: { to: '../src/design', as: 'application' } } })
  expect(await item('team').locator('.need').allInnerTexts()).toEqual(['name', 'leave()'])
  expect(await item('about').locator('.state').innerText()).toBe('Needs no code')

  await vue.getByRole('button', { name: /^With addresses/ }).click()
  await expect.poll(settings).toEqual({ margin: 0, export: { vue: { to: '../src/design', as: 'application', router: 'history' } } })
  await vue.getByLabel('A slash at the end of the addresses').click()
  await expect.poll(settings).toMatchObject({ export: { vue: { router: 'history', endSlash: true } } })
  await expect.poll(() => read('src/design/addresses.ts')).toContain('"/about/"')
  await vue.getByRole('button', { name: /^Without addresses/ }).click()
  await expect.poll(settings).toEqual({ margin: 0, export: { vue: { to: '../src/design', as: 'application' } } })
  // What it does not need any more goes away.
  await expect.poll(() => read('src/design/addresses.ts')).toBeUndefined()

  await vue.getByRole('button', { name: 'Start the code of team' }).click()
  await item('team').getByText('Started').waitFor()
  const code = (await read('src/design/team/team.code.ts'))!
  expect(code).toContain("import type { Handlers, Load } from './team.types'")
  expect(code).toContain('  leave: async ({ params, data, actions }) => {},')
  // Someone writes it, and comes back.
  await write('src/design/team/team.code.ts', code.slice(code.indexOf('\n') + 1))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await item('team').getByText('Ready').waitFor()

  await vue.getByRole('button', { name: 'Start the code of all the views' }).click()
  await expect.poll(() => read('src/design/shared.code.ts')).toContain("from './shared.types'")
  await item('team').getByRole('button', { name: 'team', exact: true }).click()
  await expect.poll(() => page.getByRole('heading', { level: 1 }).textContent()).toBe('team')
  expect(await mode('Structure').getAttribute('aria-pressed')).toBe('true')
})

it('changes where the code goes, says why it cannot, and goes back', async () => {
  allow(/status of 422/)
  await page.getByRole('button', { name: 'Another place' }).click()
  const form = page.getByRole('form', { name: 'New export' })
  await form.getByLabel('Framework').selectOption('astro')
  await form.getByLabel('Directory').fill('code')
  await form.getByRole('button', { name: 'Export' }).click()
  // Among the components it would be read as one.
  await page.getByRole('alert').getByText('needs a directory of its own').waitFor()
  expect(await settings()).toEqual({ margin: 0 })

  await page.getByRole('button', { name: 'Another place' }).click()
  await form.getByLabel('Framework').selectOption('astro')
  await form.getByLabel('Directory').fill('../src/web')
  await form.getByRole('button', { name: 'Export' }).click()
  const astro = page.getByRole('region', { name: 'Astro' })
  await astro.getByRole('button', { name: /^Web/ }).click()
  await astro.getByLabel('A slash at the end of the addresses').click()
  await expect.poll(settings).toEqual({ margin: 0, export: { astro: { to: '../src/web', as: 'web', endSlash: false } } })
  await astro.getByRole('button', { name: /^Made on each visit/ }).click()
  await expect.poll(settings).toEqual({ margin: 0, export: { astro: { to: '../src/web', as: 'web', render: 'server', endSlash: false } } })
  await expect.poll(() => read('src/web/web.ts')).toContain('function pageAt(')
  await astro.getByText(/things? to know/).click()
  await astro.getByText('nothing in the design says what "leave" does').waitFor()
  await astro.getByRole('button', { name: 'Stop exporting' }).click()
  await page.getByRole('heading', { name: 'Where does the design go?' }).waitFor()
  expect(await read('design/onesight.json')).toBe('{\n    "margin": 0\n}\n')
  await page.getByRole('button', { name: 'Undo' }).click()
  await astro.waitFor()
  expect(await settings()).toMatchObject({ export: { astro: { as: 'web' } } })
})

it('shows what an assistant changes in the exports, and undoes it', async () => {
  await page.getByRole('heading', { name: 'Where does the design go?' }).waitFor()
  const answer = await fetch(`${running.url}mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_export', arguments: { target: 'vue', settings: { to: '../src/design', as: 'application' } } } }),
  })
  expect((await answer.json()).result.content[0].text).toBe('Saved: onesight.json')
  const vue = page.getByRole('region', { name: 'Vue' })
  await vue.waitFor()
  expect(await vue.getByRole('button', { name: /^Application/ }).getAttribute('aria-pressed')).toBe('true')
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.getByRole('heading', { name: 'Where does the design go?' }).waitFor()
  expect(await settings()).toEqual({ margin: 0 })
})
