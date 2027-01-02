import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vitest'
import { buildPages } from '../../packages/render/build-page.js'
import { directory, field, file, open, page, pagesDirectory, selectedNode } from './harness.js'

beforeAll(() => buildPages(pagesDirectory), 60_000)

const panel = () => page.getByRole('region', { name: 'Check', exact: true })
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
  await panel().getByRole('button', { name: 'Close the check' }).click()
  await expect.poll(() => panel().count()).toBe(0)
})

it('says what is still as it was inserted, here and in what is inside', async () => {
  const write = async (name: string, kind: string, props: string, html: string, example: object): Promise<void> => {
    const inside = kind === 'state' ? 'web' : name
    await mkdir(join(directory, inside))
    if (kind === 'state') await writeFile(join(directory, 'web/web.app.json'), '{}\n')
    await writeFile(join(directory, inside, `${name}.html`), `<template ${kind}="${name}"${props}>\n  ${html}\n</template>\n`)
    await writeFile(join(directory, inside, `${name}.css`), '')
    await writeFile(join(directory, inside, `${name}.fixtures.json`), JSON.stringify({ default: { props: example } }))
  }
  await write('page-top', 'component', ' props="homeUrl: string; crumb: string; title: string"', '<header><a href="{homeUrl}">{crumb}</a><h1>{title}</h1><a href="#">Link</a></header>', { homeUrl: '#', crumb: 'crumb', title: 'Our team' })
  await write('crew', 'state', '', '<main><page-top homeUrl="#" crumb="crumb" title="Our team"></page-top><p>Text <b>in bold</b></p><p>Text of this page</p></main>', {})
  await open('web/crew')
  const button = page.getByRole('button', { name: 'Check', exact: true })
  await expect.poll(() => button.textContent()).toContain('4')
  await button.click()
  const list = panel().getByRole('listitem').filter({ hasText: 'fill in' })
  await expect.poll(() => list.count()).toBe(4)
  expect((await list.allTextContents()).map((text) => text.replace(/\s+/g, ' ').trim())).toEqual([
    'fill in "homeUrl" goes nowhere. page-top', 'fill in "crumb" has only its name: "crumb". page-top',
    'fill in "Link" is the text of a new element. In page-top.', 'fill in The link goes nowhere. In page-top.',
  ])

  // A click goes to it, and what is written leaves the list.
  await list.nth(1).getByRole('button').click()
  await expect.poll(() => selectedNode().textContent()).toContain('page-top')
  await field('crumb').fill('Home')
  await field('crumb').press('Enter')
  await expect.poll(() => list.count()).toBe(3)
  await list.nth(1).getByRole('button').click()
  await page.getByRole('heading', { level: 1, name: 'page-top' }).waitFor()

  // What is inserted is in it from the start.
  await page.locator('[data-node="0"]').click()
  await page.locator('.insert').getByRole('button', { name: 'Heading', exact: true }).click()
  await expect.poll(() => list.filter({ hasText: '"Heading" is the text' }).count()).toBe(1)
})
