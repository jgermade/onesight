import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { componentButton, directory, file, open, page, pick, preview, root, selectedNode } from './harness.js'

const mode = (name: string) => page.getByRole('group', { name: 'Mode' }).getByRole('button', { name, exact: true })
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
  await expect.poll(title).toBe('sign-in')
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
  await expect.poll(title).toBe('team')
  expect(await isPressed('Structure')).toBe('true')
})
