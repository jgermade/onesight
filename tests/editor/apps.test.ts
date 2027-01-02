import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { directory, file, open, page, pick, preview, root, server, settled } from './harness.js'

const inspector = () => page.getByLabel('Inspector')
const states = () => page.getByRole('list', { name: 'States' })
const tried = () => page.frameLocator('iframe[title="The app"]')
const insert = async (name: string): Promise<void> => {
  await page.locator('.insert').getByRole('button', { name, exact: true }).click()
  await settled()
}
/** A text of the selected element. */
const say = async (text: string): Promise<void> => {
  const field = inspector().locator('.content textarea')
  await field.fill(text)
  await field.press('Enter')
  await settled()
}
/** Back to the map of the app. */
const toMap = async (): Promise<void> => {
  await page.getByLabel('Trail').getByRole('button', { name: 'check-out' }).click()
  await page.getByRole('group', { name: 'Map' }).waitFor()
}
const openState = async (name: string): Promise<void> => {
  await states().getByRole('button', { name, exact: true }).click()
  await preview('main').waitFor()
}
const choose = async (label: string, value: string): Promise<void> => {
  await inspector().getByLabel(label, { exact: true }).selectOption(value)
  await settled()
}

it('makes a check out of six states and tries it, without writing a file', async () => {
  await page.goto(server.url)
  await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Apps' }).click()
  await page.getByRole('group', { name: 'To start with' }).getByRole('button', { name: 'Check out' }).click()
  await page.getByRole('heading', { name: 'What does check-out show first?' }).waitFor()

  // The first one has a name that is offered, and the others are typed.
  for (const name of ['cart', 'card', 'review', 'paying', 'failed', 'thanks']) {
    if (name !== 'cart') await page.getByRole('button', { name: 'New state' }).click()
    await page.getByRole('form', { name: 'New state' }).first().getByLabel('Name').fill(name)
    await page.keyboard.press('Enter')
    await preview('main').waitFor()
    await expect.poll(() => page.getByRole('heading', { level: 1 }).textContent()).toBe(name)
    await insert('Heading')
    await pick('h2')
    await say(name === 'review' ? 'Is it right?' : `This is ${name}`)
    await page.keyboard.press('Escape')
  }
  await toMap()
  expect(await page.getByRole('group', { name: 'Map' }).getByRole('article').count()).toBe(6)

  // What the app is for, and what it has while it lasts.
  const add = async (title: string, name: string, type: string, more: () => Promise<void> = async () => {}): Promise<void> => {
    const part = inspector().getByRole('region', { name: title })
    await part.getByRole('button', { name: /^Add to/ }).click()
    await part.getByLabel('Name').fill(name)
    await part.locator('.variant select').selectOption(type)
    await more()
    await part.getByRole('button', { name: 'Add', exact: true }).click()
    await settled()
  }
  await add('What it keeps', 'card', 'string')
  await add('What it keeps', 'receipt', 'string')
  await add('What it asks for', 'pay', 'string', async () => { await inspector().getByRole('checkbox', { name: 'card' }).check() })
  await add('What it tells', 'finished', 'string')

  /** A button of a state, and where it goes. */
  const button = async (state: string, text: string, to: string): Promise<void> => {
    await openState(state)
    await pick('main')
    await page.keyboard.press('Escape')
    await insert('Button')
    await pick('main > button')
    await say(text)
    await choose(`Where ${text} goes`, to)
    await page.keyboard.press('Escape')
  }
  await button('cart', 'Pay', 'card')
  await button('card', 'Next', 'review')
  await button('review', 'Yes', 'paying')
  await button('failed', 'Again', 'card')
  await button('thanks', 'Close', 'tell:finished')
  await pick('main > button')
  // It needs what goes with it, so it is said before it is saved.
  await choose('What finished does', 'tell finished')
  await inspector().getByLabel('finished for finished').fill('{receipt}')
  await page.keyboard.press('Enter')
  await settled()

  // What is written in a field of a component stays in the app.
  await openState('card')
  await insert('text-field')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await states().getByRole('button', { name: 'card', exact: true }).click()
  await choose('What change does', 'keep card')

  // The next state shows it.
  await openState('review')
  await inspector().getByRole('region', { name: 'Properties' }).getByRole('button', { name: 'Add' }).click()
  await choose('What the app has', 'card')
  await insert('Text')
  await pick('main > p')
  await say('With {card}')
  await page.keyboard.press('Escape')

  await openState('paying')
  await choose('What it asks for', 'pay')
  await choose('What done does', 'go thanks')
  await choose('What done keeps too', 'receipt')
  await choose('What failed does', 'go failed')
  await expect.poll(async () => JSON.parse(await file('check-out/check-out.app.json')).states.paying).toEqual({
    ask: 'pay', done: { go: 'thanks', keep: { receipt: '$value' } }, failed: { go: 'failed' },
  })

  // And it is used, from the beginning to the end.
  await toMap()
  await page.getByRole('button', { name: 'Try' }).click()
  const press = (name: string) => tried().getByRole('button', { name }).click()
  const title = () => tried().locator('h2').textContent()
  await press('Pay')
  await tried().getByRole('textbox').fill('4242')
  await tried().getByRole('textbox').blur()
  await press('Next')
  await expect.poll(() => tried().locator('p').textContent()).toBe('With 4242')
  await press('Yes')
  const asked = page.getByRole('group', { name: 'It asks for pay' })
  await asked.getByRole('button', { name: 'Failed' }).click()
  await expect.poll(title).toBe('This is failed')
  await press('Again')
  await press('Next')
  await press('Yes')
  await asked.getByRole('button', { name: 'Done' }).click()
  await expect.poll(title).toBe('This is thanks')
  await press('Close')
  await expect.poll(() => page.getByRole('status').textContent()).toMatch(/^check-out tells finished\(".+"\)\.$/)
  expect((await readdir(join(directory, 'check-out'))).filter((name) => name.endsWith('.html')).length).toBe(6)
}, 90_000)

const write = async (path: string, text: string | object): Promise<void> => {
  await mkdir(dirname(join(directory, path)), { recursive: true })
  await writeFile(join(directory, path), typeof text === 'string' ? text : JSON.stringify(text))
}
const example = (props: object = {}): object => ({ default: { props } })
const shot = async (name: string): Promise<void> => { if (process.env.SHOT) await page.screenshot({ path: join(root, `.tmp/${name}.png`) }) }
const lines = async () => (await page.getByRole('group', { name: 'Hierarchy' }).getByRole('listitem').locator('.app-name').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())

it('has an app in the states of another one, which starts again when somebody comes back', async () => {
  await write('pay-box/pay-box.app.json', { needs: { total: 'number' }, keeps: { card: "string = ''" }, tells: { paid: 'string' }, start: 'form', states: {
    form: { on: { change: { keep: { card: '$value' } }, send: { go: 'sure' } } }, sure: { on: { pay: { tell: 'paid', value: '{card}' }, back: { go: 'form' } } },
  } })
  await write('pay-box/form.html', '<template state="form" props="total: number; card: string"><div><b>{total}</b><input aria-label="Card" value="{card}" on-input="change($value)"><button type="button" on-click="send()">Next</button></div></template>\n')
  await write('pay-box/form.fixtures.json', example({ total: 9, card: '' }))
  await write('pay-box/sure.html', '<template state="sure" props="card: string"><div><i>{card}</i><button type="button" on-click="pay()">Sure</button><button type="button" on-click="back()">No</button></div></template>\n')
  await write('pay-box/sure.fixtures.json', example({ card: '1' }))
  await write('web/web.app.json', { start: 'home', states: { home: { on: { done: { go: 'thanks', with: { card: '$value' } } } }, thanks: { params: ['card'] } } })
  await write('web/home.html', '<template state="home"><main><pay-box total="20" on-paid="done($value)"></pay-box><a state="thanks" with-card="none">Skip</a></main></template>\n')
  await write('web/home.fixtures.json', example())
  await write('web/thanks.html', '<template state="thanks" props="card: string"><main><h1>Thanks {card}</h1><pay-box total="1"></pay-box><a state="home">Home</a></main></template>\n')
  await write('web/thanks.fixtures.json', example({ card: '7' }))
  await write('lost-box/lost-box.app.json', { start: 'only' })
  await write('lost-box/only.html', '<template state="only"><p>Lost</p></template>\n')
  await write('lost-box/only.fixtures.json', example())
  await write('onesight.json', { app: 'web' })

  // In each of its places, and choosing one marks all of them.
  await page.goto(`${server.url}#/apps`)
  await expect.poll(lines).toEqual(['web 2 states', 'pay-box in home · 2 states', 'pay-box in thanks · 2 states', 'lost-box one state'])
  await page.getByRole('region', { name: 'In no place' }).getByText('lost-box').waitFor()
  await page.getByRole('button', { name: 'pay-box in thanks' }).filter({ hasText: 'states' }).last().click()
  expect(await page.locator('.app-line.chosen').count()).toBe(2)
  await inspector().getByRole('heading', { name: 'pay-box' }).waitFor()
  await shot('hierarchy')

  // From the map of an app to the one that is inside, and back.
  await page.getByRole('button', { name: 'Open web' }).click()
  await page.getByRole('article', { name: 'home' }).getByRole('button', { name: 'pay-box' }).click()
  await page.getByRole('article', { name: 'sure' }).waitFor()
  await shot('inside')
  await page.getByLabel('Trail').getByRole('button', { name: 'web', exact: true }).click()
  await page.getByRole('article', { name: 'thanks' }).waitFor()

  await page.getByRole('button', { name: 'Try', exact: true }).click()
  const card = () => tried().getByLabel('Card')
  await expect.poll(() => tried().locator('b').textContent()).toBe('20')
  await card().pressSequentially('42')
  await tried().getByRole('button', { name: 'Next' }).click()
  await expect.poll(() => tried().locator('i').textContent()).toBe('42')
  // Back is the one of the app that moved, which has what was written.
  const bar = page.getByRole('group', { name: 'Trying the app' })
  await bar.getByRole('button', { name: 'Back' }).click()
  await expect.poll(() => card().inputValue()).toBe('42')
  await shot('nested')
  await tried().getByRole('button', { name: 'Next' }).click()
  await tried().getByRole('button', { name: 'Sure' }).click()
  await expect.poll(() => tried().locator('h1').textContent()).toBe('Thanks 42')
  await expect.poll(() => tried().locator('b').textContent()).toBe('1')
  expect(await card().inputValue()).toBe('')
  await tried().getByText('Home').click()
  await expect.poll(() => tried().locator('b').textContent()).toBe('20')
  expect(await card().inputValue()).toBe('')
}, 40_000)

it('says who uses a component, and makes it an app', async () => {
  await write('web/web.app.json', { start: 'home' })
  await write('plan-list/plan-list.html', '<template component="plan-list" props="users: User[]"><ul><template each="user of users" key="user.id"><li><button type="button" on-click="select(user.id)">{user.name}</button></li></template></ul></template>\n')
  await write('plan-list/plan-list.fixtures.json', example({ users: [{ id: '1', name: 'Ada', email: 'a@b.c' }] }))
  await write('web/home.html', '<template state="home" props="users: User[]"><main><plan-list users="{users}" on-select="open($value)"></plan-list></main></template>\n')
  await write('web/home.fixtures.json', example({ users: [{ id: '1', name: 'Ada', email: 'a@b.c' }] }))
  await open('user-list')
  const uses = () => inspector().getByRole('region', { name: 'Where it is used' })
  await uses().getByText('Nothing uses it.').waitFor()
  await uses().getByText('Others go inside it, so it cannot be an app.').waitFor()
  await open('plan-list')
  await uses().getByRole('button', { name: 'web › home' }).waitFor()
  await uses().getByRole('button', { name: 'Make it an app' }).click()
  await page.getByRole('article', { name: 'main' }).waitFor()
  expect(JSON.parse(await file('plan-list/plan-list.app.json')).needs).toMatchObject({ users: 'User[]' })
  expect(await file('web/home.html')).toContain('<plan-list users="{users}"')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => file('plan-list/plan-list.html').catch(() => '')).toContain('component="plan-list"')
})

it('turns a design with views into an app, with a button', async () => {
  await write('home/home.html', '<template view="home"><main><a view="team">Team</a></main></template>\n')
  await write('home/home.fixtures.json', example())
  await write('team/team.html', '<template view="team"><main><h1>Team</h1></main></template>\n')
  await write('team/team.fixtures.json', example())
  await write('views.json', { start: 'home' })
  await page.goto(server.url)
  await page.getByRole('heading', { name: 'This design has views' }).waitFor()
  await shot('with-views')
  await page.getByRole('button', { name: 'Turn it into an app' }).click()
  await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: /^Apps/ }).click()
  await expect.poll(lines).toEqual(['web 2 states'])
  expect(await file('web/home.html')).toContain('<a state="team">')
})

it('chooses which app is exported', async () => {
  for (const name of ['web', 'shop']) {
    await write(`${name}/${name}.app.json`, { start: 'home' })
    await write(`${name}/home.html`, `<template state="home"><main><p>${name}</p></main></template>\n`)
    await write(`${name}/home.fixtures.json`, example())
  }
  await page.goto(`${server.url}#/export`)
  await page.getByLabel('The app that is exported').locator('select').selectOption('shop')
  await expect.poll(() => file('onesight.json').catch(() => '')).toContain('"app": "shop"')
  await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: /^Apps/ }).click()
  await expect.poll(lines).toEqual(['shop one state', 'web one state'])
  await page.getByRole('region', { name: 'In no place' }).getByText('web').waitFor()
})
