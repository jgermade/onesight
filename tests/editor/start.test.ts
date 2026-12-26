import { mkdir, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { directory, file, page, pick, preview, server } from './harness.js'

it('goes from an empty directory to a page', async () => {
  for (const name of await readdir(directory)) await rm(join(directory, name), { recursive: true })
  await mkdir(join(directory, 'public'))
  await page.goto(server.url)
  await page.getByRole('button', { name: 'Start with usual values of every kind' }).click()
  await expect.poll(() => file('tokens.css')).toContain('--font-body')
  await page.getByRole('group', { name: 'To start with' }).getByRole('button', { name: 'Hero' }).click()
  await expect.poll(() => file('site-hero/site-hero.css')).toBe('.hero {\n  font-family: var(--font-body);\n  color: var(--color-text);\n}\n')

  const insert = page.locator('.insert')
  await insert.getByRole('button', { name: 'Heading' }).click()
  await insert.getByRole('button', { name: 'Text', exact: true }).click()
  await preview('p').waitFor()
  // The bar of the text is over the heading.
  await page.keyboard.press('Escape')
  await pick('h2')
  await page.keyboard.press('Enter')
  await preview('h2 [contenteditable]').waitFor()
  await page.keyboard.type('A page of our own')
  await page.keyboard.press('Enter')
  await expect.poll(() => file('site-hero/site-hero.html')).toContain('<h2>A page of our own</h2>')

  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.keyboard.type('Home page')
  await page.getByText('It will be “home-page”.').waitFor()
  await page.keyboard.press('Enter')
  await expect.poll(() => file('home-page/home-page.html')).toContain('<main class="page"></main>')
  await insert.getByRole('button', { name: 'site-hero' }).click()
  await expect.poll(() => preview('main h2').textContent()).toBe('A page of our own')
})
