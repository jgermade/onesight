import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RunningServer } from '../server/rust.js'
import { startHttp } from '../server/rust.js'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { build } from 'vite'
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest'

/* What the tests of the editor share. Each file has its own browser and build, to run at the same time. */

export const root = fileURLToPath(new URL('../../', import.meta.url))
export const editorDirectory = join(root, `.tmp/editor-${process.pid}`)
/** For the scripts of the accessibility check, which only its tests build. */
export const pagesDirectory = `${editorDirectory}-pages`
export let browser: Browser
export let directory: string
export let server: RunningServer
export let page: Page
export let errors: string[]
/** Browser errors that a test provokes. */
let allowed: RegExp
export const allow = (pattern: RegExp): void => { allowed = pattern }

/** The canvas does not let scripts run. Chromium sometimes says so, although there are none in it. */
const BLOCKED = /^Blocked script execution in 'about:srcdoc'/

beforeAll(async () => {
  ;[browser] = await Promise.all([
    chromium.launch(),
    build({ configFile: join(root, 'packages/editor/vite.config.js'), logLevel: 'error', build: { outDir: editorDirectory } }),
  ])
}, 60_000)
afterAll(async () => {
  await browser?.close()
  await Promise.all([editorDirectory, pagesDirectory].map((path) => rm(path, { recursive: true, force: true })))
})

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'onesight-editor-'))
  await cp(join(root, 'examples'), directory, { recursive: true })
  server = await startHttp(directory, { port: 0, editorDirectory, scripts: pagesDirectory })
  page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  // Before the one of the test, to know what was missing.
  page.setDefaultTimeout(10_000)
  errors = []
  allowed = /^$/
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
})
afterEach(async () => {
  await page.close()
  await server.close()
  await rm(directory, { recursive: true })
  expect(errors.filter((error) => !allowed.test(error) && !BLOCKED.test(error))).toEqual([])
})

export const open = async (component: string): Promise<void> => {
  await page.goto(`${server.url}#${component}`)
  await page.frameLocator('iframe[title="Preview"]').locator('body > *').first().waitFor()
}
export const preview = (selector: string) => page.frameLocator('iframe[title="Preview"]').locator(selector)
export const selectedNode = () => page.getByRole('treeitem', { selected: true })
export const componentButton = (name: string) => page.getByRole('list', { name: 'Components' }).getByRole('button', { name: new RegExp(`^${name}`) })
export const marks = () => page.locator('.mark.selection')

/** Clicks in the canvas over an element of the design. */
export async function pick(selector: string): Promise<void> {
  // The preview can be drawn again between finding it and measuring it.
  let box: Awaited<ReturnType<ReturnType<typeof preview>['boundingBox']>> = null
  await expect.poll(async () => (box = await preview(selector).first().boundingBox())).not.toBeNull()
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
}

export const file = (path: string): Promise<string> => readFile(join(directory, path), 'utf8')
export const row = (id: string) => page.locator(`[data-node="${id}"]`)
export const field = (label: string) => page.getByLabel('Inspector').getByLabel(label, { exact: true })
export async function style(selector: string, property: string): Promise<string> {
  // An element of a preview that was drawn again in the meantime has no styles.
  for (let tries = 0; ; tries++) {
    const found = await preview(selector).first().evaluate((element, name) => (element.isConnected ? getComputedStyle(element).getPropertyValue(name) : null), property)
    if (found !== null || tries === 5) return found ?? ''
  }
}
/** One of the drawn options of a style. */
export const choice = (label: string, name: string) => field(label).getByRole('button', { name, exact: true })
export async function fill(label: string, value: string): Promise<void> {
  await field(label).fill(value)
  await field(label).press('Enter')
}
