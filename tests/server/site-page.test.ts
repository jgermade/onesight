import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { exportToSite } from './rust.js'

/* The landing page, in `site/`, as it is published. */

const site = fileURLToPath(new URL('../../site', import.meta.url))
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp' }
let server: Server
let browser: Browser
let page: Page
const errors: string[] = []

beforeAll(async () => {
  const { errors: wrong, problems } = await exportToSite(join(site, 'design'))
  expect([wrong, problems]).toEqual([[], []])
  // Vitest sets it, and Astro takes it for the one of the site.
  const { BASE_URL: _, ...env } = process.env
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../../node_modules/astro/bin/astro.mjs', import.meta.url)), 'build', '--root', site], {
    env: { ...env, NODE_ENV: 'production', ASTRO_TELEMETRY_DISABLED: '1' },
  })
  server = createServer(async ({ url }, response) => {
    const path = url!.replace(/^\/onesight\//, '').replace(/^$/, 'index.html')
    const content = await readFile(join(site, 'dist', path)).catch(() => undefined)
    response.writeHead(content ? 200 : 404, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(content)
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
  page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => { if (response.status() >= 400) errors.push(response.url()) })
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/onesight/`)
}, 120_000)
afterAll(async () => {
  await browser?.close()
  server?.close()
})

it('edits the card with the pointer and with the keyboard', async () => {
  const corner = page.getByRole('slider', { name: 'Corners' })
  const { x, y, width, height } = (await corner.boundingBox())!
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width / 2 + 400, y + height / 2 + 400)
  await page.mouse.up()
  expect(await page.locator('.values').innerText()).toContain('Corners 90')
  await corner.press('Home')
  expect(await page.locator('.values').innerText()).toContain('Corners 0')
  await corner.press('End')
  expect(await page.locator('.piece .card').evaluate((card) => getComputedStyle(card).borderRadius)).toBe('90px')
  await corner.press('ArrowLeft')
  expect(await corner.getAttribute('aria-valuenow')).toBe('89')
  await page.getByRole('slider', { name: 'Space inside' }).press('End')
  expect(await page.locator('.values').innerText()).toContain('Space inside 72')
})

it('copies a command', async () => {
  const line = page.locator('#install .line').first()
  await line.getByRole('button', { name: 'Copy' }).click()
  await page.getByRole('button', { name: 'Copied' }).waitFor()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await line.locator('.command').innerText())
})

it('has everything it asks for, and fits in a phone', async () => {
  await page.setViewportSize({ width: 360, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  for (const image of await page.locator('img').all()) {
    await image.scrollIntoViewIfNeeded()
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0)
  }
  expect(await page.locator('a[href^="#"]').evaluateAll((links) => links.filter((link) => !document.querySelector(link.getAttribute('href')!)).length)).toBe(0)
  expect(errors).toEqual([])
})
