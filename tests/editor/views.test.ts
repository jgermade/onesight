import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { componentButton, directory, file, open, page, pick, preview, root, selectedNode, server } from './harness.js'

const mode = (name: string) => page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: new RegExp(`^${name}`) })
const views = () => page.getByRole('list', { name: 'Views' })
const viewButton = (name: string) => views().getByRole('button', { name: new RegExp(`^${name}`) })
const isPressed = (name: string) => mode(name).getAttribute('aria-pressed')
const title = () => page.getByRole('heading', { level: 1 }).textContent()

beforeEach(async () => {
  await mkdir(join(directory, 'app-layout'))
  const put = (end: string, text: string): Promise<void> => writeFile(join(directory, `app-layout/app-layout.${end}`), text)
  await put('html', '<template component="app-layout" props="title: string">\n  <div class="app">\n    <header class="top">{title}</header>\n    <main><slot></slot></main>\n  </div>\n</template>\n')
  await put('css', '.app { display: grid; gap: 16px; }\n.top { padding: 12px; background: #20242c; color: white; }\n')
  await put('fixtures.json', '{ "default": { "props": { "title": "Acme" } } }\n')
})

it('makes the views of an app, inside a layout, and shows them apart', async () => {
  await open('app-button')
  expect(await isPressed('Components')).toBe('true')
  await mode('Structure').click()
  await page.getByRole('heading', { name: 'Which is the first screen?' }).waitFor()
  expect(page.url()).toMatch(/#%2Fstructure$/)
  const form = page.locator('.welcome').getByRole('form', { name: 'New view' })
  await form.getByLabel('Inside').selectOption('app-layout')
  await form.getByLabel('Name').fill('Users')
  await form.getByLabel('Name').press('Enter')
  await preview('.top').waitFor()
  expect(await file('users/users.html')).toBe('<template view="users">\n  <app-layout title="Title"><div class="users"></div></app-layout>\n</template>\n')
  expect(JSON.parse(await file('views.json'))).toEqual({ start: 'users' })
  expect(await selectedNode().getAttribute('data-node')).toBe('0.0')

  // The palette fills it, and a view is not in it.
  await page.locator('.insert').getByRole('button', { name: 'app-button' }).click()
  await preview('main .users button').waitFor()

  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.keyboard.type('Sign in')
  await page.keyboard.press('Enter')
  await expect.poll(title).toBe('sign-in')
  expect(await file('sign-in/sign-in.html')).toBe('<template view="sign-in">\n  <main class="in"></main>\n</template>\n')
  expect(await page.locator('.insert').getByRole('button', { name: 'users' }).count()).toBe(0)
  expect(await views().locator('.component').allInnerTexts()).toEqual(['users', 'sign-in'])
  await views().getByRole('button', { name: 'Make sign-in the first' }).click()
  await expect.poll(() => views().locator('.component').allInnerTexts()).toEqual(['sign-in', 'users'])
  expect(JSON.parse(await file('views.json')).start).toBe('sign-in')

  await mode('Components').click()
  await expect.poll(title).toBe('app-button')
  expect(await componentButton('users').count()).toBe(0)
  await mode('Structure').click()
  await expect.poll(title).toBe('Map')
  await viewButton('sign-in').click()
  await expect.poll(title).toBe('sign-in')
})

it('gives a page its title and its address in each language', async () => {
  for (const [language, title] of [['es', 'El equipo'], ['en', 'The team']] as const) {
    await mkdir(join(directory, 'texts', language), { recursive: true })
    await writeFile(join(directory, 'texts', language, 'team.yml'), `page:\n  title: ${title}\n`)
  }
  await writeFile(join(directory, 'onesight.json'), '{ "content": { "path": "texts/{language}", "languages": ["es", "en"] } }')
  await mkdir(join(directory, 'team'))
  await writeFile(join(directory, 'team/team.html'), '<template view="team"><main></main></template>\n')
  await writeFile(join(directory, 'team/team.fixtures.json'), '{ "default": { "props": {} } }\n')
  await open('team')
  const settings = async () => JSON.parse(await file('views.json').catch(() => '{}')).views?.team ?? {}
  const inspector = page.getByLabel('Inspector', { exact: true })
  await inspector.getByRole('heading', { name: 'team' }).waitFor()
  await inspector.getByRole('button', { name: 'Connect Title' }).click()
  await page.keyboard.type('equipo')
  await page.keyboard.press('Enter')
  await expect.poll(settings).toEqual({ title: { $content: 'team.yml#page.title' } })
  expect(await inspector.getByRole('button', { name: 'Connect Title' }).innerText()).toBe('El equipo')
  await inspector.getByRole('textbox', { name: 'Description' }).fill('Who we are')
  await inspector.getByRole('textbox', { name: 'Description' }).press('Enter')
  await expect.poll(async () => (await settings()).description).toBe('Who we are')

  await inspector.getByRole('button', { name: 'Add', exact: true }).click()
  await inspector.getByLabel('Name', { exact: true }).fill('page id')
  await inspector.getByRole('form', { name: 'New property' }).getByRole('button', { name: 'Add' }).click()
  await expect.poll(async () => (await settings()).params).toEqual(['pageId'])
  await inspector.getByRole('button', { name: 'Remove pageId' }).click()
  await expect.poll(async () => (await settings()).params).toBeUndefined()
  expect(await file('team/team.html')).toBe('<template view="team"><main></main></template>\n')

  await inspector.getByRole('button', { name: 'One address for each language' }).click()
  await inspector.getByLabel('Address, es').fill('/equipo')
  await inspector.getByLabel('Address, es').press('Enter')
  await expect.poll(async () => (await settings()).path).toEqual({ es: '/equipo', en: '/team' })
  await inspector.getByRole('button', { name: 'The same address in all' }).click()
  await expect.poll(async () => (await settings()).path).toBe('/equipo')
  await inspector.getByRole('button', { name: 'Write the title here' }).click()
  await expect.poll(async () => (await settings()).title).toBeUndefined()
})

it('stays in the mode while going into a component of a view, and says it in the address', async () => {
  await mkdir(join(directory, 'users'))
  await writeFile(join(directory, 'users/users.html'), '<template view="users">\n  <app-layout title="Team"><p>Hello</p></app-layout>\n</template>\n')
  await writeFile(join(directory, 'users/users.fixtures.json'), '{ "default": { "props": {} } }\n')
  await open('users')
  expect(await isPressed('Structure')).toBe('true')
  await pick('.top')
  await page.keyboard.press('Escape')
  await page.locator('[data-node="0"]').click()
  await page.getByLabel('Inspector').getByRole('button', { name: 'Open app-layout' }).click()
  await expect.poll(title).toBe('app-layout')
  expect(await isPressed('Structure')).toBe('true')
  await page.getByLabel('Trail').getByRole('button', { name: 'users' }).click()
  await expect.poll(title).toBe('users')

  // Its name needs no hyphen.
  await viewButton('users').hover()
  await views().getByRole('button', { name: 'Rename users' }).click()
  await page.getByLabel('New name').fill('Team')
  await page.getByLabel('New name').press('Enter')
  await expect.poll(title).toBe('team')
  expect(await file('team/team.html')).toContain('<template view="team">')
  if (process.env.SHOT) await page.screenshot({ path: join(root, '.tmp/views.png') })
  await viewButton('team').hover()
  await views().getByRole('button', { name: 'Delete team' }).click()
  await page.getByRole('form', { name: 'Delete team' }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('heading', { name: 'Which is the first screen?' }).waitFor()
  await page.getByRole('button', { name: 'Undo' }).click()
  await viewButton('team').waitFor()
  expect(await isPressed('Structure')).toBe('true')
})

/** Pulls from an event of a view to a place of the map. */
async function pull(view: string, event: string, to: { x: number; y: number } | string): Promise<void> {
  const from = (await card(view).locator(`[data-event="${event}"]`).boundingBox())!
  const box = typeof to === 'string' ? (await card(to).boundingBox())! : undefined
  const end = box ? { x: box.x + 60, y: box.y + 60 } : to as { x: number; y: number }
  await page.mouse.move(from.x + 9, from.y + 9)
  await page.mouse.down()
  await page.mouse.move((from.x + end.x) / 2, (from.y + end.y) / 2)
  await page.mouse.move(end.x, end.y)
  await page.mouse.up()
}
const card = (view: string) => page.getByRole('article', { name: view, exact: true })
const saved = async (): Promise<{ start: string; views: Record<string, { on?: object }> }> => JSON.parse(await file('views.json'))
const panel = () => page.getByLabel('Inspector')
const app = (selector: string) => page.frameLocator('iframe[title="The app"]').locator(selector)

it('makes an app of four views, connects it and goes through it, without writing a file', async () => {
  await page.goto(`${server.url}#/structure`)
  const form = page.locator('.welcome').getByRole('form', { name: 'New view' })
  await form.getByLabel('Name').fill('Team')
  await form.getByLabel('Name').press('Enter')
  // The table brings the data that it needs, and its events.
  await expect.poll(title).toBe('team')
  await page.locator('.insert').getByRole('button', { name: 'user-list' }).click()
  await preview('main section').waitFor()
  const html = await file('team/team.html')
  expect(html).toContain('users="{users}"')
  const event = /on-(\w+)="(\w+)\(\$value\)"/.exec(html)![2]!
  await page.keyboard.press('Escape')

  // A new view at the end of an arrow. It will need to know which user.
  await page.getByLabel('Trail').getByRole('button', { name: 'Map' }).click()
  const box = (await card('team').boundingBox())!
  await pull('team', event, { x: box.x + 330, y: box.y + 40 })
  await page.getByRole('dialog', { name: 'Connect' }).getByLabel('Name').fill('User detail')
  await page.keyboard.press('Enter')
  await card('user-detail').waitFor()
  await expect.poll(async () => (await saved()).views.team?.on).toEqual({ [event]: { go: 'user-detail' } })
  await card('user-detail').getByRole('button', { name: 'user-detail' }).click()
  await panel().getByRole('button', { name: 'Add', exact: true }).first().click()
  await panel().getByRole('form', { name: 'New property' }).getByLabel('Name').fill('id')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await saved()).views).toEqual({
    team: { on: { [event]: { go: 'user-detail', with: { id: '$value' } } } }, 'user-detail': { params: ['id'] },
  })

  // Two more, and a button and a link to them.
  for (const name of ['Settings', 'Help']) {
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
    await expect.poll(title).toBe(name.toLowerCase())
  }
  await page.getByLabel('Trail').getByRole('button', { name: 'Map' }).click()
  await card('help').getByText('Nothing takes here').waitFor()
  await expect.poll(() => page.locator('.count').textContent()).toBe('2')
  await card('user-detail').getByRole('button', { name: 'Open' }).click()
  await expect.poll(title).toBe('user-detail')
  await page.locator('.insert').getByRole('button', { name: 'Text', exact: true }).click()
  await panel().getByLabel('Content').fill('User {id}')
  await panel().getByLabel('Content').press('Enter')
  await page.locator('[data-node="0"]').click()
  await page.locator('.insert').getByRole('button', { name: 'Button', exact: true }).click()
  await panel().getByLabel('Where Button goes').selectOption('settings')
  await expect.poll(async () => (await saved()).views['user-detail']).toEqual({ params: ['id'], on: { goToSettings: { go: 'settings' } } })
  await page.locator('[data-node="0"]').click()
  await page.locator('.insert').getByRole('button', { name: 'Link', exact: true }).click()
  await panel().getByLabel('Where Link goes').selectOption('help')
  await expect.poll(() => file('user-detail/user-detail.html')).toContain('<a view="help">Link</a>')
  await page.keyboard.press('Escape')
  await page.getByLabel('Trail').getByRole('button', { name: 'Map' }).click()
  await expect.poll(() => page.locator('.arrow').count()).toBe(3)
  expect(await page.locator('.map-lost').count()).toBe(0)
  if (process.env.SHOT) await page.screenshot({ path: join(root, '.tmp/map.png') })

  await page.getByRole('button', { name: 'Try', exact: true }).click()
  await app('section').waitFor()
  await app('li button').first().click()
  await app('p').waitFor()
  expect(await app('p').textContent()).toMatch(/^User .+/)
  if (process.env.SHOT) await page.screenshot({ path: join(root, '.tmp/try.png') })
  await app('a').click()
  const bar = page.getByRole('group', { name: 'Trying the app' })
  await bar.getByText('help', { exact: true }).waitFor()
  await bar.getByRole('button', { name: 'Back' }).click()
  await app('button').click()
  await bar.getByText('settings', { exact: true }).waitFor()
  await bar.getByRole('button', { name: 'Stop' }).click()
  await card('help').waitFor()
})

it('folds the panels at the sides, and remembers it', async () => {
  await open('app-button')
  await page.getByRole('button', { name: 'Make the panel narrow' }).click()
  await page.getByRole('button', { name: 'Make the inspector narrow' }).click()
  expect(await page.getByRole('tree', { name: 'Nodes' }).count()).toBe(0)
  expect((await page.locator('.main').boundingBox())!.width).toBeGreaterThan(1050)
  // What is inserted is still at hand.
  await pick('button')
  await page.locator('.rail').getByRole('button', { name: 'Box' }).waitFor()
  if (process.env.SHOT) await page.screenshot({ path: join(root, '.tmp/narrow.png') })
  await page.reload()
  await page.getByRole('button', { name: 'Show the panel' }).click()
  await page.getByRole('tree', { name: 'Nodes' }).waitFor()
  await page.getByRole('button', { name: 'Show the inspector' }).click()
  await page.getByLabel('Inspector', { exact: true }).waitFor()
})
