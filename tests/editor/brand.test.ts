import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { directory, file, open, page, pick, preview, style } from './harness.js'

const panel = () => page.getByLabel('Inspector').getByRole('region', { name: 'Brand' })
const inspector = () => page.getByLabel('Inspector')
const LOGO = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>')

it('is created, and takes values and components of the project', async () => {
  await open('app-button')
  await panel().getByRole('button', { name: 'Create a brand' }).click()
  await page.keyboard.type('Acme')
  await page.keyboard.press('Enter')
  await panel().getByRole('heading', { name: 'Acme' }).waitFor()
  expect(await file('onesight.json')).toBe('{\n  "brand": "brands/acme"\n}\n')

  await inspector().getByRole('button', { name: '--space-3', exact: true }).click()
  await inspector().getByRole('group', { name: '--space-3' }).getByRole('button', { name: 'Share it with the brand' }).click()
  await expect.poll(() => file('brands/acme/tokens.css')).toContain('--space-3: ')
  // It is changed in the brand, unless told otherwise.
  const value = inspector().getByRole('group', { name: '--space-3' })
  await value.getByLabel('Value', { exact: true }).fill('13px')
  await page.keyboard.press('Enter')
  await expect.poll(() => file('brands/acme/tokens.css')).toContain('--space-3: 13px')
  await value.getByLabel('Change it only in this project').check()
  await value.getByLabel('Value', { exact: true }).fill('14px')
  await page.keyboard.press('Enter')
  await expect.poll(() => file('tokens.css')).toContain('--space-3: 14px')
  await value.getByRole('button', { name: 'Back to the brand' }).click()
  await expect.poll(() => file('tokens.css')).not.toContain('--space-3')

  await panel().getByRole('button', { name: 'Share it with the brand' }).click()
  await panel().getByText('is of the brand.').waitFor()
  expect(await file('brands/acme/app-button/app-button.css')).toContain('var(--color-accent)')
  expect(await style('button', 'background-color')).toBe('rgb(31, 95, 208)')
  // What is changed outside is shown too.
  await writeFile(join(directory, 'brands/acme/app-button/app-button.css'), (await file('brands/acme/app-button/app-button.css')).replace('background: var(--color-accent)', 'background: red'))
  await expect.poll(() => style('button', 'background-color')).toBe('rgb(255, 0, 0)')
  await panel().getByRole('button', { name: 'Make a copy only for this project' }).click()
  await panel().getByText('is only in this project.').waitFor()
  expect(await file('app-button/app-button.css')).toContain('background: red')
  await page.getByRole('button', { name: 'Undo' }).click()
  await panel().getByText('is of the brand.').waitFor()
})

it('has logos, which go to the site when they are used', async () => {
  await mkdir(join(directory, 'public'))
  await writeFile(join(directory, 'onesight.json'), '{ "public": "public" }')
  await open('user-list')
  await panel().getByRole('button', { name: 'Create a brand' }).click()
  await panel().getByLabel('Name of the brand').fill('Acme')
  await page.keyboard.press('Enter')
  await panel().getByLabel('Add a logo').setInputFiles({ name: 'Our logo.svg', mimeType: 'image/svg+xml', buffer: LOGO })
  await panel().getByRole('img', { name: 'our-logo.svg' }).waitFor()

  await pick('h2')
  await page.getByRole('button', { name: 'Image', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'our-logo.svg' }).click()
  await expect.poll(() => file('user-list/user-list.html')).toContain('src="/images/our-logo.svg"')
  expect(await file('public/images/our-logo.svg')).toBe(LOGO.toString())
  await expect.poll(() => preview('img[src="/images/our-logo.svg"]').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(40)
})
