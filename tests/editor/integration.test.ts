import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { startHttp, type RunningServer } from '../server/rust.js'
import { allow, editorDirectory, page, settled } from './harness.js'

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
  await write('design/web/team.html', '<template state="team" props="name: string; isOpen: boolean">\n  <main><b hidden="{!isOpen}">{name}</b><button type="button" on-click="leave()">Out</button><button type="button" on-click="toggle()">Show</button></main>\n</template>\n')
  await write('design/web/team.fixtures.json', '{ "default": { "props": { "name": "Ada", "isOpen": true } } }\n')
  await write('design/web/about.html', '<template state="about"><main><h1>About</h1></main></template>\n')
  await write('design/web/about.fixtures.json', '{ "default": { "props": {} } }\n')
  await write('design/web/web.app.json', '{ "start": "team", "states": { "team": { "keeps": { "isOpen": false }, "on": { "toggle": { "toggle": "isOpen" } } } } }\n')
  running = await startHttp(join(site, 'design'), { port: 0, editorDirectory })
  await page.goto(`${running.url}#%2Fexport`)
})
afterEach(async () => {
  // It would go on asking to a server that is closed.
  await page.goto('about:blank')
  await running.close()
  await rm(site, { recursive: true })
})

it('exports an application, and begins the code of its states', async () => {
  // What the site uses is offered.
  await page.getByRole('button', { name: 'Vue', exact: true }).click()
  const vue = page.getByRole('region', { name: 'Vue' })
  await vue.waitFor()
  expect(await read('design/onesight.json')).toBe('{\n    "margin": 0,\n  "export": {\n    "vue": "../src/design"\n  }\n}\n')
  await expect.poll(() => read('src/design/team/team.vue')).toContain('Generated from team.')

  await vue.getByRole('button', { name: /^Application/ }).click()
  const item = (name: string) => vue.getByRole('listitem').filter({ has: page.getByRole('button', { name, exact: true }) })
  await expect.poll(settings).toMatchObject({ export: { vue: { as: 'application' } } })
  const left = vue.getByRole('list', { name: 'What is left to code' })
  await left.getByText('Bring "name": now it shows the example.').waitFor()
  await left.getByText('Say what "leave" does.').waitFor()
  await left.getByText('It goes in src/design/team/team.code.ts').waitFor()
  // Only what somebody has to do.
  expect(await left.getByRole('listitem').count()).toBe(1)
  expect(await settings()).toMatchObject({ export: { vue: { to: '../src/design', as: 'application' } } })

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
  await left.getByText('Its code is started').waitFor()
  const code = (await read('src/design/team/team.code.ts'))!
  expect(code).toContain("import type { Handlers, Load } from './team.types'")
  expect(code).toContain('  leave: async ({ params, data, actions }) => {},')
  // Someone writes it, and comes back.
  await write('src/design/team/team.code.ts', code.slice(code.indexOf('\n') + 1))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await vue.getByText('No code is needed.').waitFor()
  await vue.getByText('Add code to other pages').click()
  await item('team').getByText('Ready, in src/design/team/team.code.ts').waitFor()

  await vue.getByRole('button', { name: 'Start the code of all the pages' }).click()
  await expect.poll(() => read('src/design/shared.code.ts')).toContain("from './shared.types'")
  await item('team').getByRole('button', { name: 'team', exact: true }).click()
  await expect.poll(() => page.getByRole('heading', { level: 1 }).textContent()).toBe('team')
  expect(await mode('Apps').getAttribute('aria-pressed')).toBe('true')
})

it('changes where the code goes, says why it cannot, and goes back', async () => {
  allow(/status of 422/)
  // Without a directory it can be downloaded, and nothing is written.
  await page.getByRole('button', { name: 'Astro', exact: true }).click()
  const astro = page.getByRole('region', { name: 'Astro' })
  await expect.poll(settings).toEqual({ margin: 0, export: { astro: {} } })
  const file = page.waitForEvent('download')
  await astro.getByRole('button', { name: 'Download .zip' }).click()
  expect((await file).suggestedFilename()).toMatch(/^onesight-integration-\w+-astro\.zip$/i)
  const to = astro.getByLabel('Its code goes to')
  await to.fill('code')
  await page.keyboard.press('Enter')
  // Among the components it would be read as one.
  await page.getByRole('alert').getByText('needs a directory of its own').waitFor()
  expect(await settings()).toEqual({ margin: 0, export: { astro: {} } })
  await to.fill('../src/web')
  await page.keyboard.press('Enter')
  await expect.poll(settings).toEqual({ margin: 0, export: { astro: '../src/web' } })
  await astro.getByRole('button', { name: /^Web/ }).click()
  await settled()
  await astro.getByLabel('A slash at the end of the addresses').click()
  await expect.poll(settings).toEqual({ margin: 0, export: { astro: { to: '../src/web', as: 'web', endSlash: false } } })
  await settled()
  await astro.getByRole('button', { name: /^Made on each visit/ }).click()
  await expect.poll(settings).toEqual({ margin: 0, export: { astro: { to: '../src/web', as: 'web', render: 'server', endSlash: false } } })
  await expect.poll(() => read('src/web/web.ts')).toContain('function pageAt(')
  await astro.getByText('Say what "leave" does.').waitFor()
  await astro.getByText(/things? to know/).click()
  await astro.getByText('nothing in the design says what "leave" does').waitFor()
  await astro.getByRole('button', { name: 'Stop exporting' }).click()
  await page.getByRole('heading', { name: 'What does the design become?' }).waitFor()
  expect(await read('design/onesight.json')).toBe('{\n    "margin": 0\n}\n')
  await page.getByRole('button', { name: 'Undo' }).click()
  await astro.waitFor()
  expect(await settings()).toMatchObject({ export: { astro: { as: 'web' } } })
})

it('writes the code of a state, which is kept with the design', async () => {
  await write('design/onesight.json', '{ "export": { "astro": { "as": "web" } } }\n')
  await write('design/web/team.html', '<template state="team"><main><button type="button" on-click="leave()">Out</button></main></template>\n')
  await write('design/web/team.fixtures.json', '{ "default": { "props": {} } }\n')
  await write('design/web/web.app.json', '{ "start": "team" }\n')
  await page.reload()
  const start = page.getByRole('button', { name: 'Write the code of team' })
  const dialog = page.getByRole('dialog', { name: 'Code of team' })
  // The one that has the text, under the editor of VS Code.
  const field = dialog.locator('textarea').first()
  const lines = dialog.locator('.monaco-editor .view-lines')
  const type = async (text: string): Promise<void> => {
    await lines.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText(text)
  }
  await start.click()
  await lines.waitFor()
  expect(await field.inputValue()).toBe("import type { Handlers } from './team.types'\n\nexport const on: Handlers = {\n  leave: async ({ form, state, set, language }) => {\n    \n  },\n}\n")
  // To look at it writes nothing.
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  expect(await read('design/web/team.client.ts')).toBeUndefined()
  await start.click()
  await type("import type { Handlers } from './team.types'\nexport const on: Handlers = { leave: 1 }")
  // It knows what the state has.
  await dialog.locator('.squiggly-error').waitFor()
  await type("export const on = { leave: () => history.back() }")
  await expect.poll(() => dialog.locator('.squiggly-error').count()).toBe(0)
  // It is opened again while it is being saved, and has what was written.
  await page.route('**/api/ops', async (route) => {
    await new Promise((done) => setTimeout(done, 600))
    await route.continue()
  }, { times: 1 })
  await dialog.getByRole('button', { name: 'Save and close' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await start.click()
  await dialog.waitFor()
  expect(await field.inputValue()).toBe('export const on = { leave: () => history.back() }\n')
  await page.keyboard.press('Escape')
  await expect.poll(() => read('design/web/team.client.ts')).toBe('export const on = { leave: () => history.back() }\n')
  await page.getByText('No code is needed.').waitFor()

  // It is also with the events of the state.
  await page.goto(`${running.url}#web/team`)
  await page.getByRole('button', { name: 'Its code' }).click()
  await type('export const on = { leave: () => close() }')
  // Somebody else writes it at the same time.
  await write('design/web/team.client.ts', '// Theirs: leave\n')
  await settled()
  await expect.poll(async () => { await new Promise((done) => setTimeout(done, 300)); return (await (await fetch(`${running.url}api/project`)).json()).project.components['web/team'].code }).toBe('// Theirs: leave\n')
  await page.keyboard.press('Escape')
  await dialog.getByRole('alert').getByText('Somebody else changed this code').waitFor()
  expect(await read('design/web/team.client.ts')).toBe('// Theirs: leave\n')
  expect(await field.inputValue()).toContain('close()')
  await page.keyboard.press('Escape')
  await expect.poll(() => read('design/web/team.client.ts')).toBe('export const on = { leave: () => close() }\n')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => read('design/web/team.client.ts')).toBe('// Theirs: leave\n')
})

it('writes the code in a plain field when the editor of VS Code does not arrive', async () => {
  allow(/ERR_FAILED|Failed to fetch|status of 404/)
  await page.route('**/assets/monaco-*.js', (route) => route.abort())
  await write('design/onesight.json', '{ "export": { "astro": { "as": "web" } } }\n')
  await page.reload()
  await page.getByRole('button', { name: 'Write the code of team' }).click()
  const field = page.getByRole('dialog', { name: 'Code of team' }).getByRole('textbox')
  await field.fill('// leave')
  await page.keyboard.press('Escape')
  await expect.poll(() => read('design/web/team.client.ts')).toBe('// leave\n')
})

it('shows at once the font and the margin that an assistant sets, and undoes them', async () => {
  const set = async (name: string, args: object): Promise<string> => {
    const answer = await fetch(`${running.url}mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    return (await answer.json()).result.content[0].text
  }
  await mkdir(join(site, 'public/fonts'), { recursive: true })
  await copyFile(new URL('../../node_modules/@fontsource-variable/onest/files/onest-latin-wght-normal.woff2', import.meta.url), join(site, 'public/fonts/brand.woff2'))
  await write('design/onesight.json', '{ "public": "../public" }\n')
  await write('design/web/about.css', 'h1 { font-family: "Brand Sans" }\n')
  await page.goto(`${running.url}#web/about`)
  await page.reload()
  const canvas = page.frameLocator('iframe[title="Preview"]')
  const title = canvas.getByRole('heading', { name: 'About' })
  await title.waitFor()
  const fonts = () => title.evaluate((node) => [...node.ownerDocument.fonts].map(({ family, status }) => `${family.replaceAll('"', '')} ${status}`))
  const left = () => canvas.locator('main').evaluate((node) => node.getBoundingClientRect().left)
  const usual = await left()
  expect(await fonts()).toEqual([])
  expect(await set('set_font', { family: 'Brand Sans', files: [{ src: '/fonts/brand.woff2', weight: '100 900' }] })).toBe('Saved: onesight.json')
  await expect.poll(fonts).toEqual(['Brand Sans loaded'])
  await set('set_margin', { margin: 0 })
  await expect.poll(left).toBe(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(left).toBe(usual)
  await expect.poll(fonts).toEqual(['Brand Sans loaded'])
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(fonts).toEqual([])
  expect(await settings()).toEqual({ public: '../public' })
})

it('shows what an assistant changes in the exports, and undoes it', async () => {
  await page.getByRole('heading', { name: 'What does the design become?' }).waitFor()
  const answer = await fetch(`${running.url}mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_export', arguments: { target: 'vue', settings: { to: '../src/design', as: 'application' } } } }),
  })
  expect((await answer.json()).result.content[0].text).toBe('Saved: onesight.json')
  const vue = page.getByRole('region', { name: 'Vue' })
  await vue.waitFor()
  expect(await vue.getByRole('button', { name: /^Application/ }).getAttribute('aria-pressed')).toBe('true')
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.getByRole('heading', { name: 'What does the design become?' }).waitFor()
  expect(await settings()).toEqual({ margin: 0 })
})
