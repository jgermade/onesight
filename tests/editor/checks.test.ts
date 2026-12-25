import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vitest'
import { buildPages } from '../../packages/render/build-page.js'
import { directory, file, open, page, pagesDirectory, selectedNode } from './harness.js'

beforeAll(() => buildPages(pagesDirectory), 60_000)

const panel = () => page.getByRole('region', { name: 'Accessibility' })
const status = () => panel().getByRole('status').textContent()

it('shows what is not accessible, and takes to it', async () => {
  await open('user-list')
  await page.getByRole('button', { name: 'Check', exact: true }).click()
  await expect.poll(status, { timeout: 15_000 }).toBe('0 to fix, 0 to review')
  await panel().getByText('Nothing found.').waitFor()

  // It is checked again after a change.
  const css = await file('user-list/user-list.css')
  await writeFile(join(directory, 'user-list/user-list.css'), `${css}h2 {\n  color: #ccc;\n}\n`)
  await expect.poll(status, { timeout: 15_000 }).toBe('1 to fix, 0 to review')
  await panel().getByRole('listitem').getByRole('button').click()
  await expect.poll(() => selectedNode().textContent()).toContain('h2')

  // What another component writes is fixed there.
  await writeFile(join(directory, 'app-button/app-button.css'), `${await file('app-button/app-button.css')}button.button.button {\n  color: #999;\n  background: #aaa;\n}\n`)
  await open('invoice-table')
  await panel().getByRole('listitem').filter({ hasText: 'In app-button.' }).first().getByRole('button').click({ timeout: 15_000 })
  await page.getByRole('heading', { level: 1, name: 'app-button' }).waitFor()
  await panel().getByRole('button', { name: 'Close the accessibility check' }).click()
  await expect.poll(() => panel().count()).toBe(0)
})
