import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { allow, directory, field, file, open, page, preview, row } from './harness.js'

/* Connecting what is drawn to its data, with the mouse and the keyboard. */

const inspector = () => page.getByLabel('Inspector', { exact: true })
const connect = async (what: string, search: string): Promise<void> => {
  await inspector().getByRole('button', { name: what, exact: true }).click()
  await page.keyboard.type(search)
  await page.keyboard.press('Enter')
}
/** It is what is selected when it is there. */
const insert = async (name: string, tag: string): Promise<void> => {
  await page.locator('.insert').getByRole('button', { name, exact: true }).click()
  await page.getByRole('treeitem', { name: tag, selected: true }).waitFor()
}
const html = (): Promise<string> => file('team-card/team-card.html')
const start = async (): Promise<void> => {
  await open('app-button')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.keyboard.type('Team card')
  await page.keyboard.press('Enter')
  await page.getByRole('treeitem', { name: 'article', selected: true }).waitFor()
}

it('takes the texts of the site, one by one and as a list', async () => {
  for (const [language, title, extra] of [['es', 'El <em>equipo</em>', ''], ['en', 'The team', '\n    phone: "1"']] as const) {
    await mkdir(join(directory, 'texts', language), { recursive: true })
    await writeFile(join(directory, 'texts', language, 'team.yml'), `title: ${title}\npeople:\n  - name: Ada\n    role: Uno\n  - name: Alan\n    role: Uno${extra}\n`)
  }
  await writeFile(join(directory, 'onesight.json'), '{ "content": { "path": "texts/{language}", "languages": ["es", "en"] } }')
  await start()
  await insert('Heading', 'h2')
  await field('Kind of element').selectOption('h1')
  await connect('Connect Text', 'equipo')
  await preview('h1 em').waitFor()

  await row('0').click()
  await insert('List', 'ul')
  await row('0.1.0').click()
  await connect('Repeat…', 'people')
  await expect.poll(() => preview('li').count()).toBe(2)
  await expect.poll(html).toContain('<template each="person of people" key="person.name">')
  await connect('Connect Text', 'role')
  await expect.poll(() => preview('li').allInnerTexts()).toEqual(['Uno', 'Uno'])
  expect(await html()).toContain('props="title: RichText; people: Person[]"')
  expect(await file('types.ts')).toContain('export interface Person {\n  name: string\n  role: string\n  phone?: string\n}')
  expect(JSON.parse(await file('team-card/team-card.fixtures.json')).default.props).toEqual({ title: { $content: 'team.yml#title' }, people: { $content: 'team.yml#people' } })

  await inspector().getByRole('button', { name: 'Stop repeating' }).click()
  await expect.poll(html).not.toContain('each=')
  expect(await html()).toContain('<li>Uno</li>')
}, 30_000)

it('creates the data that does not exist yet', async () => {
  await start()
  await insert('Link', 'a')
  await connect('Connect Text', 'Label text')
  await expect.poll(html).toContain('props="labelText: string"')
  // The text that it had is the one of the example.
  await expect.poll(() => preview('a').innerText()).toBe('Link')
  await connect('Repeat…', 'links')
  await expect.poll(() => preview('a').count()).toBe(3)
  await connect('Connect href', 'link.url')
  await expect.poll(html).toContain('<a href="{link.url}">')
  expect(await file('types.ts')).toMatch(/interface Link \{\n {2}id: string\n {2}title: string\n {2}url\?: string\n\}/)
  await connect('Show only if…', 'isOpen')
  await expect.poll(html).toContain('<template if="isOpen">')
  // What is shown only if there is one can be missing.
  await row('0').click()
  await insert('Text', 'p')
  await connect('Connect Text', 'note')
  await connect('Show only if…', 'note')
  await expect.poll(html).toContain('note?: string')
  expect(await html()).toContain('<template if="note"><p>{note}</p></template>')

  // Written by hand, it is created too.
  await row('0').click()
  await insert('Text', 'p')
  await field('Content').fill('By {author}')
  await field('Content').press('Enter')
  await expect.poll(html).toContain('author: string')
  await expect.poll(() => preview('p').last().innerText()).toBe('By author')
}, 30_000)

it('puts an icon that was copied inside a button, and refuses what is not safe', async () => {
  allow(/422/)
  await start()
  await insert('Button', 'button')
  const paste = (text: string): Promise<void> => page.evaluate((markup) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', markup)
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, text)
  await paste('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M1 1h6v6z"/></svg>')
  await preview('button svg path').waitFor({ state: 'attached' })
  expect(await html()).not.toContain('xmlns')
  const before = await html()
  await paste('<b onclick="alert(1)">x</b>')
  await page.locator('.alert.dismissible').waitFor()
  expect(await html()).toBe(before)
})

it('writes a rule for what cannot be selected', async () => {
  await open('app-button')
  await row('0').click()
  await inspector().getByRole('button', { name: 'Another rule…' }).click()
  await page.getByLabel('Another rule').fill('@media (min-width: 900px) .button:hover')
  await page.getByLabel('Another rule').press('Enter')
  const add = inspector().getByRole('form', { name: 'Add style' })
  await add.getByLabel('Name').fill('letter-spacing: 2px; --own: a;color: red')
  await add.getByLabel('Name').press('Enter')
  await expect.poll(() => file('app-button/app-button.css')).toMatch(/@media \(min-width: 900px\) \{\n {2}\.button:hover \{\n {4}letter-spacing: 2px;\n {4}--own: a;\n {4}color: red;/)
})
