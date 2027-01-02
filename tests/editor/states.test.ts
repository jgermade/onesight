import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { componentButton, directory, file, open, page, pick, preview, root, selectedNode, server } from './harness.js'

/** A state of the app "web", and the app itself. */
async function putState(name: string, html: string, props: object = {}): Promise<void> {
  await mkdir(join(directory, 'web'), { recursive: true })
  await writeFile(join(directory, `web/${name}.html`), html)
  await writeFile(join(directory, `web/${name}.fixtures.json`), JSON.stringify({ default: { props } }))
}
async function putApp(app: object = {}): Promise<void> {
  await mkdir(join(directory, 'web'), { recursive: true })
  await writeFile(join(directory, 'web/web.app.json'), JSON.stringify(app))
}
const trail = (name: string) => page.getByLabel('Trail').getByRole('button', { name, exact: true })

const mode = (name: string) => page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: new RegExp(`^${name}`) })
const states = () => page.getByRole('list', { name: 'States' })
const stateButton = (name: string) => states().getByRole('button', { name: new RegExp(`^${name}`) })
const isPressed = (name: string) => mode(name).getAttribute('aria-pressed')
const title = () => page.getByRole('heading', { level: 1 }).textContent()

beforeEach(async () => {
  await mkdir(join(directory, 'app-layout'))
  const put = (end: string, text: string): Promise<void> => writeFile(join(directory, `app-layout/app-layout.${end}`), text)
  await put('html', '<template component="app-layout" props="title: string">\n  <div class="app">\n    <header class="top">{title}</header>\n    <main><slot></slot></main>\n  </div>\n</template>\n')
  await put('css', '.app { display: grid; gap: 16px; }\n.top { padding: 12px; background: #20242c; color: white; }\n')
  await put('fixtures.json', '{ "default": { "props": { "title": "Acme" } } }\n')
})

it('makes the states of an app, inside a layout, and shows them apart', async () => {
  await open('app-button')
  expect(await isPressed('Components')).toBe('true')
  await mode('Apps').click()
  await page.getByRole('heading', { name: 'What does the design do?' }).waitFor()
  expect(page.url()).toMatch(/#%2Fapps$/)
  await page.getByRole('button', { name: 'Web', exact: true }).click()
  await page.getByRole('heading', { name: 'What does web show first?' }).waitFor()
  expect(page.url()).toMatch(/#%2Fapps%2Fweb$/)
  const form = page.locator('.welcome').getByRole('form', { name: 'New state' })
  await form.getByLabel('Inside').selectOption('app-layout')
  await form.getByLabel('Name').fill('Users')
  await form.getByLabel('Name').press('Enter')
  await preview('.top').waitFor()
  expect(await file('web/users.html')).toBe('<template state="users" props="title: string">\n  <app-layout title="{title}"><div class="users"></div></app-layout>\n</template>\n')
  expect(JSON.parse(await file('web/users.fixtures.json')).default.props).toEqual({ title: 'Acme' })
  expect(JSON.parse(await file('web/web.app.json'))).toEqual({ start: 'users' })
  expect(await selectedNode().getAttribute('data-node')).toBe('0.0')

  // The palette fills it, and a state is not in it.
  await page.locator('.insert').getByRole('button', { name: 'app-button' }).click()
  await preview('main .users button').waitFor()

  await page.getByRole('button', { name: 'New state' }).click()
  await page.keyboard.type('Sign in')
  await page.keyboard.press('Enter')
  await expect.poll(title).toBe('sign-in')
  expect(await file('web/sign-in.html')).toBe('<template state="sign-in">\n  <main class="in"></main>\n</template>\n')
  expect(await page.locator('.insert').getByRole('button', { name: 'users' }).count()).toBe(0)
  expect(await states().locator('.component').allInnerTexts()).toEqual(['users', 'sign-in'])
  await states().getByRole('button', { name: 'Make sign-in the first' }).click()
  await expect.poll(() => states().locator('.component').allInnerTexts()).toEqual(['sign-in', 'users'])
  expect(JSON.parse(await file('web/web.app.json')).start).toBe('sign-in')

  await mode('Components').click()
  await expect.poll(title).toBe('app-button')
  expect(await componentButton('users').count()).toBe(0)
  await mode('Apps').click()
  await expect.poll(title).toBe('Apps')
  await page.getByRole('group', { name: 'Hierarchy' }).getByRole('button', { name: 'Open web' }).click()
  await expect.poll(title).toBe('web')
  await stateButton('sign-in').click()
  await expect.poll(title).toBe('sign-in')
})

it('gives a page its title and its address in each language', async () => {
  for (const [language, title] of [['es', 'El equipo'], ['en', 'The team']] as const) {
    await mkdir(join(directory, 'texts', language), { recursive: true })
    await writeFile(join(directory, 'texts', language, 'team.yml'), `page:\n  title: ${title}\n`)
  }
  await writeFile(join(directory, 'onesight.json'), '{ "content": { "path": "texts/{language}", "languages": ["es", "en"] } }')
  await putState('team', '<template state="team"><main></main></template>\n')
  await putApp()
  await open('web/team')
  const settings = async () => JSON.parse(await file('web/web.app.json')).states?.team ?? {}
  const inspector = page.getByLabel('Inspector', { exact: true })
  await inspector.getByRole('heading', { name: 'team' }).waitFor()
  await inspector.getByRole('button', { name: 'Connect Title' }).click()
  await page.keyboard.type('equipo')
  await page.keyboard.press('Enter')
  await expect.poll(settings).toEqual({ title: { $content: 'team.yml#page.title' } })
  await expect.poll(() => inspector.getByRole('button', { name: 'Connect Title' }).innerText()).toBe('El equipo')
  await inspector.getByRole('textbox', { name: 'Description' }).fill('Who we are')
  await inspector.getByRole('textbox', { name: 'Description' }).press('Enter')
  await expect.poll(async () => (await settings()).description).toBe('Who we are')

  await inspector.getByRole('button', { name: 'Add', exact: true }).click()
  await inspector.getByLabel('Name', { exact: true }).fill('page id')
  await inspector.getByRole('form', { name: 'New property' }).getByRole('button', { name: 'Add' }).click()
  await expect.poll(async () => (await settings()).params).toEqual(['pageId'])
  await inspector.getByRole('button', { name: 'Remove pageId' }).click()
  await expect.poll(async () => (await settings()).params).toBeUndefined()
  expect(await file('web/team.html')).toBe('<template state="team"><main></main></template>\n')

  await inspector.getByRole('button', { name: 'One address for each language' }).click()
  await inspector.getByLabel('Address, es').fill('/equipo')
  await inspector.getByLabel('Address, es').press('Enter')
  await expect.poll(async () => (await settings()).path).toEqual({ es: '/equipo', en: '/team' })
  await inspector.getByRole('button', { name: 'The same address in all' }).click()
  await expect.poll(async () => (await settings()).path).toBe('/equipo')
  await inspector.getByRole('button', { name: 'Write the title here' }).click()
  await expect.poll(async () => (await settings()).title).toBeUndefined()
})

it('stays in the mode while going into a component of a state, and says it in the address', async () => {
  await putState('users', '<template state="users">\n  <app-layout title="Team"><p>Hello</p></app-layout>\n</template>\n')
  await putApp()
  await open('web/users')
  expect(await isPressed('Apps')).toBe('true')
  await pick('.top')
  await page.keyboard.press('Escape')
  await page.locator('[data-node="0"]').click()
  await page.getByLabel('Inspector').getByRole('button', { name: 'Open app-layout' }).click()
  await expect.poll(title).toBe('app-layout')
  expect(await isPressed('Apps')).toBe('true')
  await trail('users').click()
  await expect.poll(title).toBe('users')

  // Its name needs no hyphen.
  await stateButton('users').hover()
  await states().getByRole('button', { name: 'Rename users' }).click()
  await page.getByLabel('New name').fill('Team')
  await page.getByLabel('New name').press('Enter')
  await expect.poll(title).toBe('team')
  expect(await file('web/team.html')).toContain('<template state="team">')
  if (process.env.SHOT) await page.screenshot({ path: join(root, '.tmp/states.png') })
  await stateButton('team').hover()
  await states().getByRole('button', { name: 'Delete team' }).click()
  await page.getByRole('form', { name: 'Delete team' }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('heading', { name: 'What does web show first?' }).waitFor()
  await page.getByRole('button', { name: 'Undo' }).click()
  await stateButton('team').waitFor()
  expect(await isPressed('Apps')).toBe('true')
})

it('tells the links of the header once in the map, and shows the arrows back of the state that is looked at', async () => {
  const names = ['home', 'offers', 'legal']
  await mkdir(join(directory, 'site-menu'))
  await writeFile(join(directory, 'site-menu/site-menu.fixtures.json'), '{ "default": { "props": {} } }\n')
  await writeFile(join(directory, 'site-menu/site-menu.html'), '<template component="site-menu"><nav><a state="home">Home</a><a state="legal">Legal</a></nav></template>\n')
  const own: Record<string, string> = { home: '<a state="offers">o</a>', offers: '<p><a state="home">h</a></p>', legal: '' }
  for (const name of names) await putState(name, `<template state="${name}"><main><site-menu></site-menu>${own[name]}</main></template>\n`)
  await putApp({ start: 'home' })
  await page.goto(`${server.url}#/apps/web`)
  const shared = page.getByRole('region', { name: 'Shared links' })
  await shared.getByRole('heading', { name: 'site-menu' }).waitFor()
  expect(await shared.getByRole('button').allTextContents()).toEqual(['home', 'legal'])
  expect(await card('home').getByRole('listitem').allTextContents()).toHaveLength(1)
  await expect.poll(() => page.locator('.arrow').count()).toBe(1)
  await card('offers').hover()
  await expect.poll(() => page.locator('.arrow.lit').count()).toBe(2)
  await shared.getByRole('button', { name: 'legal' }).hover()
  await expect.poll(() => card('legal').getAttribute('class')).toContain('over')
  await shared.getByRole('button', { name: 'legal' }).click()
  await expect.poll(() => card('legal').getAttribute('class')).toContain('chosen')
})

/** Pulls from an event of a state to a place of the map. */
async function pull(state: string, event: string, to: { x: number; y: number } | string): Promise<void> {
  const from = (await card(state).locator(`[data-event="${event}"]`).boundingBox())!
  const box = typeof to === 'string' ? (await card(to).boundingBox())! : undefined
  const end = box ? { x: box.x + 60, y: box.y + 60 } : to as { x: number; y: number }
  await page.mouse.move(from.x + 9, from.y + 9)
  await page.mouse.down()
  await page.mouse.move((from.x + end.x) / 2, (from.y + end.y) / 2)
  await page.mouse.move(end.x, end.y)
  await page.mouse.up()
}
const card = (state: string) => page.getByRole('article', { name: state, exact: true })
const saved = async (): Promise<{ start: string; states: Record<string, { on?: object }> }> => JSON.parse(await file('web/web.app.json'))
const panel = () => page.getByLabel('Inspector')
const app = (selector: string) => page.frameLocator('iframe[title="The app"]').locator(selector)

it('makes an app of four states, connects it and goes through it, without writing a file', async () => {
  await putApp()
  await page.goto(`${server.url}#/apps/web`)
  const form = page.locator('.welcome').getByRole('form', { name: 'New state' })
  await form.getByLabel('Name').fill('Team')
  await form.getByLabel('Name').press('Enter')
  // The table brings the data that it needs, and its events.
  await expect.poll(title).toBe('team')
  await page.locator('.insert').getByRole('button', { name: 'user-list' }).click()
  await preview('main section').waitFor()
  const html = await file('web/team.html')
  expect(html).toContain('users="{users}"')
  const event = /on-(\w+)="(\w+)\(\$value\)"/.exec(html)![2]!
  await page.keyboard.press('Escape')

  // A new state at the end of an arrow. It will need to know which user.
  await trail('web').click()
  const box = (await card('team').boundingBox())!
  await pull('team', event, { x: box.x + 330, y: box.y + 40 })
  await page.getByRole('dialog', { name: 'Connect' }).getByLabel('Name').fill('User detail')
  await page.keyboard.press('Enter')
  await card('user-detail').waitFor()
  await expect.poll(async () => (await saved()).states.team?.on).toEqual({ [event]: { go: 'user-detail' } })
  await card('user-detail').getByRole('button', { name: 'user-detail' }).click()
  await panel().getByRole('button', { name: 'Add', exact: true }).first().click()
  await panel().getByRole('form', { name: 'New property' }).getByLabel('Name').fill('id')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await saved()).states).toEqual({
    team: { on: { [event]: { go: 'user-detail', with: { id: '$value' } } } }, 'user-detail': { params: ['id'] },
  })

  // Two more, and a button and a link to them.
  for (const name of ['Settings', 'Help']) {
    await page.getByRole('button', { name: 'New state' }).click()
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
    await expect.poll(title).toBe(name.toLowerCase())
  }
  await trail('web').click()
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
  await expect.poll(async () => (await saved()).states['user-detail']).toEqual({ params: ['id'], on: { goToSettings: { go: 'settings' } } })
  await page.locator('[data-node="0"]').click()
  await page.locator('.insert').getByRole('button', { name: 'Link', exact: true }).click()
  await panel().getByLabel('Where Link goes').selectOption('help')
  await expect.poll(() => file('web/user-detail.html')).toContain('<a state="help">Link</a>')
  await page.keyboard.press('Escape')
  await trail('web').click()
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

it('tries a state with a component that remembers, and it goes on when the state changes', async () => {
  const write = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(join(directory, path)), { recursive: true })
    await writeFile(join(directory, path), text)
  }
  await write('fold-box/fold-box.html', `<template component="fold-box" remembers="isOpen: boolean = false; text: string = ''">
  <div class="fold"><button type="button" on-click="isOpen = !isOpen">Fold</button><template if="isOpen"><input value="{text}" on-input="text = $value"><output>{text}</output><a href="/x">Out</a></template></div>
</template>
`)
  await write('fold-box/fold-box.fixtures.json', '{ "default": { "props": {} } }\n')
  await putState('folds', '<template state="folds" props="isOn: boolean">\n  <main><fold-box></fold-box><button type="button" class="more" aria-pressed="{isOn}" on-click="change()">More</button></main>\n</template>\n', { isOn: false })
  await putApp({ start: 'folds', states: { folds: { keeps: { isOn: false }, on: { change: { toggle: 'isOn' } } } } })
  await open('web/folds')
  await page.getByRole('button', { name: 'Try', exact: true }).click()
  await app('.fold button').click()
  await app('.fold input').pressSequentially('hey')
  expect(await app('output').textContent()).toBe('hey')
  await app('.more').click()
  await app('.more[aria-pressed="true"]').waitFor()
  expect(await app('output').textContent()).toBe('hey')
  await app('.fold a').click()
  await page.getByText('It is a link to /x.').waitFor()
  await app('.fold button').click()
  await expect.poll(() => app('output').count()).toBe(0)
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

it('puts a state in a layout, inside of another, and takes it out', async () => {
  await mkdir(join(directory, 'other-layout'))
  await writeFile(join(directory, 'other-layout/other-layout.html'), '<template component="other-layout" props="title: string">\n  <div><b class="other">{title}</b><button type="button" on-click="leave()">Out</button><slot></slot></div>\n</template>\n')
  await writeFile(join(directory, 'other-layout/other-layout.fixtures.json'), '{ "default": { "props": { "title": "Other" } } }\n')
  await putState('users', '<template state="users">\n  <main class="all"><p>Hello</p></main>\n</template>\n')
  await putApp()
  await open('web/users')
  const inspector = page.getByLabel('Inspector', { exact: true })
  const inside = inspector.getByLabel('Put it inside')
  const list = () => inspector.getByRole('list', { name: 'What it is inside' }).getByRole('listitem').locator('span').allInnerTexts()
  await inside.selectOption('app-layout')
  await preview('.top + main .all').waitFor()
  expect(await preview('.top').innerText()).toBe('Acme')
  // It goes around the one that is there. The data that the state already has is not brought again.
  await inside.selectOption('other-layout')
  await preview('.other ~ .app .all').waitFor()
  expect(await preview('.other').innerText()).toBe('Acme')
  await expect.poll(list).toEqual(['other-layout', 'app-layout'])
  await inspector.getByText('1 more for other-layout and app-layout').waitFor()
  const html = await file('web/users.html')
  expect(html).toContain('props="title: string"')
  expect(html).toContain('on-leave="leave()"')
  await inspector.getByRole('button', { name: 'Take it out of app-layout' }).click()
  await preview('.other ~ .all').waitFor()
  await inspector.getByRole('button', { name: 'Take it out of other-layout' }).click()
  await expect.poll(() => file('web/users.html')).toBe('<template state="users" props="title: string">\n  <main class="all"><p>Hello</p></main>\n</template>\n')
  await page.getByRole('button', { name: 'Undo' }).click()
  await preview('.other ~ .all').waitFor()
})

it('does in a new state what the others do with their layout', async () => {
  await writeFile(join(directory, 'app-layout/app-layout.html'), '<template component="app-layout" props="title: string; isOpen: boolean">\n  <div class="app"><button type="button" class="top" aria-expanded="{isOpen}" on-click="menu()">{title}</button><main><slot></slot></main></div>\n</template>\n')
  await writeFile(join(directory, 'app-layout/app-layout.fixtures.json'), '{ "default": { "props": { "title": "Acme", "isOpen": true } } }\n')
  await putState('users', '<template state="users" props="name: string; isMenuOpen: boolean">\n  <app-layout title="{name}" isOpen="{isMenuOpen}" on-menu="toggleMenu()"><p>Hello</p></app-layout>\n</template>\n', { 'name': 'Acme', 'isMenuOpen': true })
  await putApp({ start: 'users', states: { users: { keeps: { isMenuOpen: false }, on: { toggleMenu: { toggle: 'isMenuOpen' } } } } })
  await open('web/users')
  await page.getByRole('button', { name: 'New state' }).click()
  const form = page.getByRole('form', { name: 'New state' })
  await form.getByLabel('Inside').selectOption('app-layout')
  await form.getByLabel('Name').fill('About')
  await form.getByLabel('Name').press('Enter')
  await preview('.about').waitFor()
  expect(JSON.parse(await file('web/web.app.json')).states.about).toEqual({ keeps: { isOpen: false }, on: { menu: { toggle: 'isOpen' } } })
})

it('saves two changes of a state that are made at once', async () => {
  await putState('users', '<template state="users" props="isOpen: boolean; isMore: boolean">\n  <main hidden="{isOpen}"><p hidden="{isMore}">Hello</p><button type="button" on-click="open()">A</button><button type="button" on-click="more()">B</button></main>\n</template>\n', { 'isOpen': false, 'isMore': false })
  await putApp()
  await open('web/users')
  // The first one is still on its way when the second one is made.
  await page.route('**/api/ops', async (route) => {
    await new Promise((done) => setTimeout(done, 300))
    await route.continue()
  })
  const inspector = page.getByLabel('Inspector', { exact: true })
  await inspector.getByLabel('What open does').selectOption('toggle isOpen')
  await inspector.getByLabel('What more does').selectOption('toggle isMore')
  await expect.poll(async () => JSON.parse(await file('web/web.app.json')).states?.users).toEqual({
    keeps: { isOpen: false, isMore: false }, on: { open: { toggle: 'isOpen' }, more: { toggle: 'isMore' } },
  })
})

it('closes a menu with Escape, or with a click out of it, with one option', async () => {
  await putState('users', '<template state="users" props="isMenuOpen: boolean">\n  <main><button type="button" class="menu" on-click="menu()">Menu</button><template if="isMenuOpen"><nav class="nav">Items</nav></template><p class="text">Hello</p></main>\n</template>\n', { 'isMenuOpen': true })
  await putApp({ start: 'users', states: { users: { keeps: { isMenuOpen: false }, on: { menu: { toggle: 'isMenuOpen' } } } } })
  await open('web/users')
  const option = page.getByLabel('Close it with Escape')
  await preview('.text').click()
  await page.getByLabel('Where Hello goes').waitFor()
  expect(await option.count()).toBe(0)
  await preview('.nav').click()
  await option.check()
  const acts = async (): Promise<unknown> => JSON.parse(await file('web/web.app.json')).states.users.on
  await expect.poll(acts).toEqual({ menu: { toggle: 'isMenuOpen' }, closeMenu: { keep: { isMenuOpen: false } } })
  expect(await file('web/users.html')).toContain('<nav class="nav" on-escape="closeMenu()" on-outside="closeMenu()">')

  await page.getByRole('button', { name: 'Try', exact: true }).click()
  const app = page.frameLocator('iframe[title="The app"]')
  for (const close of [() => page.keyboard.press('Escape'), () => app.locator('.text').click(), () => app.locator('.menu').click()]) {
    await app.locator('.menu').click()
    await app.locator('.nav').click()
    await page.waitForTimeout(40)
    expect(await app.locator('.nav').count()).toBe(1)
    await close()
    await page.waitForTimeout(40)
    expect(await app.locator('.nav').count()).toBe(0)
  }
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await preview('.nav').click()
  await option.uncheck()
  await expect.poll(acts).toEqual({ menu: { toggle: 'isMenuOpen' } })
  expect(await file('web/users.html')).toContain('<nav class="nav">Items</nav>')
})

it('writes a text in what is inserted only if there would be nothing to see', async () => {
  for (const [name, inside] of [['plain-box', '<div><p><slot></slot></p></div>'], ['two-boxes', '<main></main>']] as const) {
    await mkdir(join(directory, name))
    await writeFile(join(directory, name, `${name}.html`), `<template component="${name}">\n  ${inside}\n</template>\n`)
    await writeFile(join(directory, name, `${name}.css`), 'main {\n  padding: 20px;\n}\n')
    await writeFile(join(directory, name, `${name}.fixtures.json`), '{ "default": { "props": {} } }\n')
  }
  await open('two-boxes')
  for (const name of ['plain-box', 'app-layout']) {
    await page.locator('[data-node="0"]').click()
    await page.locator('.insert').getByRole('button', { name }).click()
    await expect.poll(() => file('two-boxes/two-boxes.html')).toContain(`<${name}`)
  }
  expect(await file('two-boxes/two-boxes.html')).toContain('<plain-box>Plain box</plain-box>')
  expect(await file('two-boxes/two-boxes.html')).toMatch(/<app-layout [^>]*><\/app-layout>/)
})
