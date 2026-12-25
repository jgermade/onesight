import { cp, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunningServer } from '../server/rust.js'
import { startHome } from '../server/rust.js'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { allow, browser, directory, editorDirectory, file, page, pick, preview, root } from './harness.js'

let home: RunningServer
beforeEach(async () => {
  // The examples are one app among others.
  const names = await readdir(directory)
  await mkdir(join(directory, 'shop'))
  for (const name of names) await rename(join(directory, name), join(directory, 'shop', name))
  await cp(join(root, 'examples'), join(directory, 'shop'), { recursive: true })
  home = await startHome(directory, { port: 0, editorDirectory })
})
afterEach(async () => {
  // What listens to the server would say that it is not there.
  await page.goto('about:blank')
  await home.close()
})
const group = (name: string) => page.getByRole('region', { name })

it('goes from a project to its brand and its first app, and back', async () => {
  // A name that is taken.
  allow(/422/)
  await page.goto(home.url)
  await group('Apps without a brand').getByRole('link', { name: 'shop', exact: true }).waitFor()
  // It is drawn.
  await expect.poll(() => group('Apps without a brand').locator('.thumb.shown').count()).toBe(1)

  await page.getByRole('button', { name: 'New project' }).click()
  await page.keyboard.type('Acme group')
  await page.keyboard.press('Enter')
  const acme = page.getByRole('region', { name: 'Acme group' })
  await acme.getByRole('heading', { name: 'Acme group' }).waitFor()
  expect(await file('acme-group/onesight.project.json')).toBe('{\n  "name": "Acme group"\n}\n')
  for (const name of ['Acme', 'Acme kids']) {
    await acme.getByRole('button', { name: 'New brand of Acme group' }).click()
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
    await acme.getByRole('heading', { name, exact: true }).waitFor()
  }
  expect(await file('acme-group/brands/acme/brand.json')).toBe('{\n  "name": "Acme"\n}\n')

  // The brand has its values.
  const brand = acme.getByRole('region', { name: 'Acme', exact: true })
  await brand.getByRole('link', { name: 'Edit the brand' }).click()
  await page.getByText('This is the brand').waitFor()
  await page.getByRole('region', { name: 'Colors' }).getByRole('button', { name: 'Start with a usual set' }).click()
  await expect.poll(() => file('acme-group/brands/acme/tokens.css').catch(() => '')).toContain('--color-accent')
  await page.getByRole('link', { name: 'All the projects' }).click()
  await expect.poll(() => brand.locator('.home-colors i').count()).toBeGreaterThan(3)

  await mkdir(join(directory, 'acme-group/apps/shop'), { recursive: true })
  await brand.getByRole('button', { name: 'New app of Acme' }).click()
  await page.keyboard.type('Shop')
  await page.keyboard.press('Enter')
  await page.getByText('There is already something in "acme-group/apps/shop".').waitFor()
  await page.getByLabel('Name', { exact: true }).fill('Acme web')
  await page.keyboard.press('Enter')
  // It is empty, and has what the brand has.
  await page.getByRole('heading', { name: 'What do you want to design first?' }).waitFor()
  await page.getByRole('button', { name: '--color-accent' }).waitFor()
  expect(JSON.parse(await file('acme-group/apps/acme-web/onesight.json'))).toEqual({ name: 'Acme web', public: 'public', brand: '../../brands/acme' })
  await page.goBack()
  await brand.getByRole('link', { name: 'Acme web', exact: true }).waitFor()
})

it('asks for the first project in an empty directory', async () => {
  await rm(join(directory, 'shop'), { recursive: true })
  await page.goto(home.url)
  await page.getByRole('heading', { name: 'What is your first project called?' }).waitFor()
  await page.keyboard.type('Acme')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'New app of Acme' }).waitFor()
  await page.getByRole('button', { name: 'Delete the project Acme' }).click()
  await page.getByRole('heading', { name: 'What is your first project called?' }).waitFor()
})

it('shows the images of an app, there and in its editor', async () => {
  await mkdir(join(directory, 'web/public'), { recursive: true })
  await writeFile(join(directory, 'web/onesight.json'), '{ "public": "public" }')
  await writeFile(join(directory, 'web/public/a.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>')
  await mkdir(join(directory, 'web/site-hero'))
  await writeFile(join(directory, 'web/site-hero/site-hero.html'), '<template component="site-hero"><section><img src="/a.svg" srcset="/a.svg 40w, /a.svg?b 80w" alt=""><p>Hero</p></section></template>')
  await writeFile(join(directory, 'web/site-hero/site-hero.fixtures.json'), '{ "default": { "props": {} } }')
  await page.goto(home.url)
  const card = group('Apps without a brand').getByRole('listitem').filter({ has: page.getByRole('link', { name: 'web', exact: true }) })
  await expect.poll(() => card.frameLocator('iframe').locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 5000 }).toBeGreaterThan(0)

  await writeFile(join(directory, 'web/site-hero/site-hero.css'), 'p { background: url("/a.svg") }')
  await page.route('**/*', (route) => (/^http:\/\/[^/]+\/a\.svg/.test(route.request().url()) ? route.abort() : route.continue()))
  await card.getByRole('link', { name: 'web', exact: true }).click()
  await page.waitForURL(`${home.url}web/-/`)
  const [image, text] = [preview('img'), preview('p')]
  await expect.poll(() => image.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  expect(await image.getAttribute('srcset')).toBe('/web/-/a.svg 40w, /web/-/a.svg?b 80w')
  expect(await text.evaluate((element) => getComputedStyle(element).backgroundImage)).toBe(`url("${home.url}web/-/a.svg")`)

  // What is saved has the addresses of the site.
  await pick('img')
  await page.getByRole('button', { name: 'Change image' }).click()
  const chosen = page.getByRole('dialog', { name: 'Choose an image' }).getByRole('listitem')
  await expect.poll(() => chosen.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(40)
  // The one that is shown now.
  expect(await chosen.getByRole('button').getAttribute('aria-pressed')).toBe('true')
  await writeFile(join(directory, 'web/public/b.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Change image' }).click()
  await chosen.filter({ hasText: 'b.svg' }).getByRole('button').click()
  await expect.poll(() => file('web/site-hero/site-hero.html')).toContain('src="/b.svg"')
  await expect.poll(() => image.getAttribute('src')).toBe('/web/-/b.svg')
})

it('has more windows than connections', async () => {
  // One browser, with its connections and its locks.
  const context = await browser.newContext()
  context.setDefaultTimeout(5000)
  const windows = [await context.newPage()]
  const look = (page: Page, isHidden: boolean) => page.evaluate((isHidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: isHidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }, isHidden)
  const ready = (page: Page) => page.frameLocator('iframe[title="Preview"]').locator('body > *').first().waitFor()
  await windows[0]!.goto(`${home.url}shop/-/`)
  await ready(windows[0]!)
  for (let count = 2; count <= 9; count++) {
    await look(windows.at(-1)!, true)
    // It says that it is not seen after asking how many there are.
    await windows.at(-1)!.waitForTimeout(50)
    windows.push(await context.newPage())
    await windows.at(-1)!.goto(`${home.url}shop/-/`)
    await ready(windows.at(-1)!)
  }
  // One that left it takes what changed meanwhile.
  const early = windows[5]!
  await mkdir(join(directory, 'shop/late-card'))
  await writeFile(join(directory, 'shop/late-card/late-card.html'), '<template component="late-card"><p>Changed</p></template>')
  await writeFile(join(directory, 'shop/late-card/late-card.fixtures.json'), '{ "default": { "props": {} } }')
  await look(windows.at(-1)!, true)
  await look(early, false)
  await early.getByRole('button', { name: /^late-card/ }).first().click()
  await early.frameLocator('iframe[title="Preview"]').getByText('Changed').waitFor()
  await context.close()
}, 60_000)

it('renames and deletes, and brings back what was deleted', async () => {
  // A brand that is in use.
  allow(/422/)
  await mkdir(join(directory, 'brands/acme'), { recursive: true })
  await writeFile(join(directory, 'brands/acme/brand.json'), '{ "name": "Acme" }')
  await mkdir(join(directory, 'web'))
  await writeFile(join(directory, 'web/onesight.json'), '{ "name": "Web", "brand": "../brands/acme" }')
  await page.goto(home.url)
  await page.getByRole('button', { name: 'Rename Acme' }).click()
  await page.keyboard.type('Ácme & co')
  await page.keyboard.press('Enter')
  await group('Ácme & co').getByRole('button', { name: 'Delete Ácme & co' }).click()
  await page.getByRole('alert').getByText('is the brand of "Web"').waitFor()

  const web = group('Ácme & co').getByRole('listitem').filter({ hasText: 'Web' })
  await web.hover()
  await web.getByRole('button', { name: 'Delete Web' }).click()
  await page.getByRole('status').getByText('is in the trash').waitFor()
  await expect.poll(() => web.count()).toBe(0)
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click()
  await web.waitFor()
  expect(await file('web/onesight.json')).toBe('{ "name": "Web", "brand": "../brands/acme" }')
})
