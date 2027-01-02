import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { directory, file, open, page, pick, preview } from './harness.js'

const write = async (path: string, text: string): Promise<void> => {
  await mkdir(join(directory, path, '..'), { recursive: true })
  await writeFile(join(directory, path), text)
}
const language = () => page.getByLabel('Language', { exact: true })
const optionsOf = (): Promise<string[]> => language().locator('option').allTextContents()
const next = () => page.getByRole('button', { name: 'Next text to translate' })
const field = () => preview('[contenteditable]')
const original = () => page.locator('.original.floating')

beforeEach(async () => {
  await write('plan-card/plan-card.html', '<template component="plan-card" props="name: string">\n  <article>\n    <h2>{name}</h2>\n    <p>Todo lo que necesitas</p>\n  </article>\n</template>\n')
  await write('plan-card/plan-card.fixtures.json', '{ "default": { "props": { "name": "Básico" } } }')
  await write('web/home.html', '<template state="home">\n  <main>\n    <h1>Nuestros planes</h1>\n    <plan-card name="Básico"></plan-card>\n    <img src="data:," alt="Una taza">\n  </main>\n</template>\n')
  await write('web/home.fixtures.json', '{ "default": { "props": {} } }')
  await write('web/web.app.json', '{ "start": "home" }')
})

it('takes the texts of a design to another language, from one to the next', async () => {
  await open('plan-card')
  await pick('p')
  // The first text asks for the languages.
  await page.getByRole('button', { name: 'Translate this text' }).click()
  const adding = page.getByRole('dialog', { name: 'Add a language' })
  await adding.getByLabel('The texts are now in').selectOption('es')
  await adding.getByLabel('Add', { exact: true }).selectOption('en')
  await adding.getByRole('button', { name: 'Add English' }).click()
  await adding.waitFor({ state: 'detached' })
  await expect.poll(() => language().inputValue()).toBe('en')
  expect(await optionsOf()).toEqual(['Españolbase', 'English1 to translate', 'Add a language…'])
  expect(await file('plan-card/plan-card.html')).toContain('<p>{todoLoQueNecesitas}</p>')
  expect(await file('texts/es/plan-card.yml')).toBe('todoLoQueNecesitas: Todo lo que necesitas\n')

  // All the ones of a state, with the image and what it gives to others.
  await open('web/home')
  await language().selectOption('en')
  await pick('h1')
  await page.keyboard.press('Shift+Tab')
  await page.getByRole('treeitem', { name: /^main/ }).click()
  await page.getByRole('button', { name: 'Translate its texts', exact: true }).last().click()
  await expect.poll(() => file('texts/es/home.yml')).toBe('nuestrosPlanes: Nuestros planes\nbasico: Básico\nunaTaza: Una taza\n')
  await expect.poll(() => page.locator('.mark.pending').count()).toBe(3)
  await expect.poll(optionsOf).toEqual(['Españolbase', 'English4 to translate', 'Add a language…'])

  await next().click()
  await expect.poll(() => field().textContent()).toBe('Nuestros planes')
  expect(await original().locator('p').textContent()).toBe('Nuestros planes')
  await page.keyboard.type('Our plans')
  await page.keyboard.press('Tab')
  await expect.poll(() => field().textContent()).toBe('Básico')
  await page.keyboard.type('Basic')
  await original().getByRole('button', { name: 'Next' }).click()
  await expect.poll(() => field().textContent()).toBe('Todo lo que necesitas')
  await original().getByRole('button', { name: 'Copy' }).click()
  await expect.poll(() => file('texts/en/plan-card.yml')).toBe('todoLoQueNecesitas: Todo lo que necesitas\n')

  // The canvas does not show the text of the image: it is in the list.
  const list = page.getByRole('dialog', { name: 'Translate to English' })
  await list.getByLabel('Una taza', { exact: true }).fill('A cup')
  await page.keyboard.press('Enter')
  await list.getByText('Everything is translated.').waitFor()
  await list.getByRole('button', { name: 'Close' }).click()
  await expect.poll(optionsOf).toEqual(['Españolbase', 'English✓', 'Add a language…'])
  expect(await next().count()).toBe(0)
  expect(await file('texts/en/home.yml')).toBe('nuestrosPlanes: Our plans\nbasico: Basic\nunaTaza: A cup\n')
  await language().selectOption('es')
  await expect.poll(() => preview('h1').textContent()).toBe('Nuestros planes')
  expect(await page.locator('.original').count()).toBe(0)
})

it('shows the original in the panel, and goes to the component that has something pending', async () => {
  await write('onesight.json', JSON.stringify({ content: { path: 'texts/{language}', languages: ['es', 'en'] } }))
  await write('texts/es/a.yml', 'name: Básico\nother: Otro\n')
  await write('texts/en/a.yml', 'other: Another\n')
  await write('plan-card/plan-card.fixtures.json', '{ "default": { "props": { "name": { "$content": "a.yml#name" } } } }')
  await open('tab-bar')
  await language().selectOption('en')
  await next().click()
  await expect.poll(() => page.getByRole('heading', { level: 1 }).textContent()).toBe('plan-card')
  await expect.poll(() => field().textContent()).toBe('Básico')
  await page.keyboard.press('Escape')

  await pick('h2')
  const inspector = page.getByLabel('Inspector')
  await expect.poll(() => inspector.getByLabel('name', { exact: true }).inputValue()).toBe('')
  expect(await inspector.locator('.original p').textContent()).toBe('Básico')
  await inspector.getByLabel('name', { exact: true }).fill('Basic')
  await page.keyboard.press('Enter')
  await expect.poll(() => preview('h2').textContent()).toBe('Basic')
  expect(await file('texts/en/a.yml')).toBe('other: Another\nname: Basic\n')
  await expect.poll(() => page.locator('.mark.pending').count()).toBe(0)

  // What is chosen to add one is not a language.
  await language().selectOption('+')
  const adding = page.getByRole('dialog', { name: 'Add a language' })
  await adding.waitFor()
  expect(await adding.getByLabel('The texts are now in').count()).toBe(0)
  await adding.getByRole('button', { name: 'Close' }).click()
  await adding.waitFor({ state: 'detached' })
  expect(await language().inputValue()).toBe('en')
})
