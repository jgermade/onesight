import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { RunningServer } from '@onesight/mcp'
import { startHttp } from '@onesight/mcp'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { build } from 'vite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../', import.meta.url))
const editorDirectory = join(root, '.tmp/editor')
let browser: Browser
let directory: string
let server: RunningServer
let page: Page
let errors: string[]
/** Browser errors that a test provokes. */
let allowed: RegExp

beforeAll(async () => {
  ;[browser] = await Promise.all([
    chromium.launch(),
    build({ configFile: join(root, 'packages/editor/vite.config.js'), logLevel: 'error', build: { outDir: editorDirectory } }),
  ])
}, 60_000)
afterAll(() => browser?.close())

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'onesight-editor-'))
  await cp(join(root, 'examples'), directory, { recursive: true })
  server = await startHttp(directory, { port: 0, editorDirectory })
  page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  errors = []
  allowed = /^$/
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
})
afterEach(async () => {
  await page.close()
  await server.close()
  await rm(directory, { recursive: true })
  expect(errors.filter((error) => !allowed.test(error))).toEqual([])
})

const open = async (component: string): Promise<void> => {
  await page.goto(`${server.url}#${component}`)
  await page.frameLocator('iframe[title="Preview"]').locator('body > *').first().waitFor()
}
const preview = (selector: string) => page.frameLocator('iframe[title="Preview"]').locator(selector)
const selectedNode = () => page.getByRole('treeitem', { selected: true })
const componentButton = (name: string) => page.getByRole('list', { name: 'Components' }).getByRole('button', { name })
const marks = () => page.locator('.mark.selection')

/** Clicks in the canvas over an element of the design. */
async function pick(selector: string): Promise<void> {
  const box = (await preview(selector).first().boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

const file = (path: string): Promise<string> => readFile(join(directory, path), 'utf8')
const row = (id: string) => page.locator(`[data-node="${id}"]`)
const field = (label: string) => page.getByLabel('Inspector').getByLabel(label, { exact: true })
const style = (selector: string, property: string): Promise<string> =>
  preview(selector).first().evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property)
/** One of the drawn options of a style. */
const choice = (label: string, name: string) => field(label).getByRole('button', { name, exact: true })
async function fill(label: string, value: string): Promise<void> {
  await field(label).fill(value)
  await field(label).press('Enter')
}

describe('the texts of the site', () => {
  const ES = "# Equipo\ntitle: Equipo   # en la cabecera\npeople:\n- id: a\n  name: 'Ana'\n  email: a@example.com\n- id: b\n  name: Blas\n  email: b@example.com\n"

  beforeEach(async () => {
    await writeFile(join(directory, 'onesight.json'), JSON.stringify({ content: { path: 'texts/{language}', languages: ['es', 'en'] } }))
    for (const [language, text] of [['es', ES], ['en', ES.replace('title: Equipo', 'title: Crew')]] as const) {
      await mkdir(join(directory, 'texts', language), { recursive: true })
      await writeFile(join(directory, 'texts', language, 'team.yml'), text)
    }
    await writeFile(join(directory, 'user-list/user-list.fixtures.json'), JSON.stringify({
      default: { props: { title: { $content: 'team.yml#title' }, users: { $content: 'team.yml#people' } } },
    }))
  })

  it('are shown in the chosen language, and changed in place', async () => {
    await open('user-list')
    expect(await preview('h2').textContent()).toBe('Equipo')
    await page.getByLabel('Language').selectOption('en')
    await expect.poll(() => preview('h2').textContent()).toBe('Crew')
    await page.getByLabel('Language').selectOption('es')
    await expect.poll(() => preview('h2').textContent()).toBe('Equipo')

    const edit = async (): Promise<void> => {
      const box = (await preview('h2').boundingBox())!
      await page.mouse.dblclick(box.x + 10, box.y + box.height / 2)
      await preview('h2 [contenteditable]').waitFor()
    }
    const html = await file('user-list/user-list.html')
    await edit()
    await page.keyboard.type('Nadie')
    await page.keyboard.press('Escape')
    await expect.poll(() => preview('h2').innerHTML()).toBe('Equipo')
    expect(await file('texts/es/team.yml')).toBe(ES)

    await edit()
    await page.keyboard.type('Gente: toda ')
    await page.keyboard.press('Enter')
    await expect.poll(() => preview('h2').innerHTML()).toBe('Gente: toda ')
    expect(await file('texts/es/team.yml')).toBe(ES.replace('title: Equipo ', "title: 'Gente: toda ' "))
    expect(await file('texts/en/team.yml')).toContain('title: Crew')
    expect(await file('user-list/user-list.html')).toBe(html)

    await page.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => preview('h2').textContent()).toBe('Equipo')
    expect(await file('texts/es/team.yml')).toBe(ES)
  })

  it('keep their markup, and get more with the tools', async () => {
    const path = 'user-list/user-list.html'
    await writeFile(join(directory, path), (await file(path)).replace('title: string', 'title: RichText'))
    await writeFile(join(directory, 'texts/es/team.yml'), ES.replace('title: Equipo ', 'title: Un <em>gran</em> equipo '))
    await open('user-list')
    await expect.poll(() => preview('h2').innerHTML()).toBe('Un <em>gran</em> equipo')
    const saved = async (): Promise<string> => /title: (.*?) +#/.exec(await file('texts/es/team.yml'))![1]!
    const edit = async (): Promise<void> => {
      const box = (await preview('h2').boundingBox())!
      await page.mouse.dblclick(box.x + 10, box.y + box.height / 2)
      await preview('h2 [contenteditable]').waitFor()
    }
    const select = (word: string): Promise<void> => preview('h2').evaluate((element, wanted) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const text = walker.currentNode as Text
        const at = text.data.indexOf(wanted)
        if (at >= 0) getSelection()!.setBaseAndExtent(text, at, text, at + wanted.length)
      }
    }, word)
    // Nothing changed: nothing is written.
    await edit()
    await page.keyboard.press('Enter')
    await preview('h2 [contenteditable]').waitFor({ state: 'detached' })
    expect(await saved()).toBe('Un <em>gran</em> equipo')

    await edit()
    await select('gran')
    await page.getByRole('button', { name: 'Emphasis', pressed: true }).click()
    await select('Un')
    await page.keyboard.press('Control+b')
    await page.keyboard.press('Enter')
    await expect.poll(saved).toBe('<strong>Un</strong> gran equipo')

    await expect.poll(() => preview('h2 [contenteditable]').count()).toBe(0)
    await edit()
    await select('equipo')
    await page.locator('.rich-tools').getByRole('button', { name: 'Link' }).click()
    await page.keyboard.press('Escape')
    await page.getByLabel('Address of the link').waitFor({ state: 'detached' })
    await page.keyboard.press('Control+k')
    await page.getByLabel('Address of the link').fill('javascript:x')
    await page.keyboard.press('Enter')
    await page.getByLabel('Address of the link').fill('/equipo/')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Link', pressed: true }).waitFor()
    await page.keyboard.press('Enter')
    await expect.poll(saved).toBe('<strong>Un</strong> gran <a href="/equipo/">equipo</a>')
    // The file is written before the editor has its answer.
    await expect.poll(() => preview('h2 [contenteditable]').count()).toBe(0)
  })

  const PAGE = '<template component="crew-page" props="title: string; users: User[]"><div class="page"><p>Static</p><user-list title="{title}" users="{users}"></user-list></div></template>'
  const openPage = async (): Promise<void> => {
    await mkdir(join(directory, 'crew-page'))
    await writeFile(join(directory, 'crew-page/crew-page.html'), PAGE)
    await writeFile(join(directory, 'crew-page/crew-page.fixtures.json'), await file('user-list/user-list.fixtures.json'))
    await open('crew-page')
  }
  const names = (): Promise<string[]> => preview('li button').allTextContents()
  const written = async (language: string): Promise<string[]> =>
    [...(await file(`texts/${language}/team.yml`)).matchAll(/name: '?([\w ]+)/g)].map(([, name]) => name!)

  it('are changed in a page, also inside its sections', async () => {
    await openPage()
    const box = (await preview('li button').nth(1).boundingBox())!
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
    await preview('li [contenteditable]').waitFor()
    await page.keyboard.type('Eva')
    await page.keyboard.press('Enter')
    await expect.poll(() => file('texts/es/team.yml')).toBe(ES.replace('Blas', 'Eva'))
    await expect.poll(names).toEqual(['Ana', 'Eva'])
  })

  it('lets the user go into a section and back', async () => {
    await openPage()
    await pick('.list ul')
    await page.getByRole('button', { name: 'user-list ›' }).waitFor()
    const list = (await preview('.list').boundingBox())!
    await page.mouse.dblclick(list.x + 400, list.y + list.height - 5)
    await page.getByRole('heading', { name: 'user-list', level: 1 }).waitFor()
    await page.getByRole('navigation', { name: 'Trail' }).getByRole('button', { name: 'crew-page' }).click()
    await page.getByRole('heading', { name: 'crew-page', level: 1 }).waitFor()
    await expect.poll(() => selectedNode().textContent()).toContain('user-list')
    // With nothing selected, Escape goes back too.
    await page.getByRole('button', { name: 'user-list ›' }).click()
    await page.getByRole('heading', { name: 'user-list', level: 1 }).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('heading', { name: 'crew-page', level: 1 }).waitFor()
  })

  it('get, move and lose items in every language', async () => {
    await open('user-list')
    await pick('li:nth-child(2)')
    await page.locator('.crumbs').getByRole('button', { name: 'li' }).click()
    await page.getByRole('button', { name: 'Move item back' }).click()
    await expect.poll(names).toEqual(['Blas', 'Ana'])
    expect([await written('es'), await written('en')]).toEqual([['Blas', 'Ana'], ['Blas', 'Ana']])
    await page.getByRole('button', { name: 'Duplicate item' }).click()
    await expect.poll(names).toEqual(['Blas', 'Blas', 'Ana'])
    expect(await file('texts/en/team.yml')).toContain('- id: b\n  name: Blas\n  email: b@example.com\n- id: b-2\n  name: Blas\n')
    // The copy is selected.
    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(names).toEqual(['Blas', 'Ana', 'Blas'])
    await page.keyboard.press('Delete')
    await expect.poll(names).toEqual(['Blas', 'Ana'])
    expect(await file('user-list/user-list.html')).toContain('each="user of users"')
    for (const _ of [1, 2, 3, 4]) {
      await page.getByRole('button', { name: 'Undo' }).click()
      await page.waitForTimeout(100)
    }
    await expect.poll(() => file('texts/es/team.yml')).toBe(ES)
    expect(await file('texts/en/team.yml')).toBe(ES.replace('title: Equipo', 'title: Crew'))
  })

  it('are changed in the item of the list that was picked', async () => {
    await open('user-list')
    const second = preview('li').nth(1).locator('button')
    const box = (await second.boundingBox())!
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
    await preview('li [contenteditable]').waitFor()
    // It is inside a button: spaces are text too.
    await page.keyboard.type('Eva Luz')
    await page.keyboard.press('Enter')
    await expect.poll(() => file('texts/es/team.yml')).toBe(ES.replace('Blas', 'Eva Luz'))
    await field('users 2 name').waitFor()
    await fill('users 2 name', 'Leo')
    await expect.poll(() => file('texts/es/team.yml')).toBe(ES.replace('Blas', 'Leo'))
  })

  it('follow the file, and are not saved over another change', async () => {
    allowed = /409/
    await open('user-list')
    await pick('h2')
    await field('title').fill('Mío')
    await writeFile(join(directory, 'texts/es/team.yml'), ES.replace('title: Equipo', 'title: Suyo'))
    await expect.poll(() => preview('h2').textContent()).toBe('Suyo')
    const answer = await page.evaluate(async () => (await fetch('/api/text', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ component: 'user-list', changes: [{ language: 'es', file: 'team.yml', key: ['title'], before: 'Equipo', value: 'x' }] }),
    })).status)
    expect(answer).toBe(409)
    expect(await file('texts/es/team.yml')).toContain('title: Suyo')
  })

  it('take two changes in a row, before the first is answered', async () => {
    await page.route('**/api/text', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      await route.continue()
    })
    await open('user-list')
    await pick('h2')
    await fill('title', 'Uno')
    await fill('title', 'Dos')
    await expect.poll(() => file('texts/es/team.yml')).toBe(ES.replace('title: Equipo', 'title: Dos'))
  })

  it('do not include the values written in an example', async () => {
    const path = 'user-list/user-list.fixtures.json'
    const users = [{ id: 'a', name: 'Ana', email: 'a@example.com' }]
    await writeFile(join(directory, path), JSON.stringify({ default: { props: { title: { $content: 'team.yml#title' }, users } } }))
    await open('user-list')
    await pick('li button')
    await fill('users 1 name', 'Leo')
    await expect.poll(() => preview('li button').textContent()).toBe('Leo')
    // The reference stays a reference.
    expect(JSON.parse(await file(path))).toEqual({
      default: { props: { title: { $content: 'team.yml#title' }, users: [{ ...users[0], name: 'Leo' }] } },
    })
    expect(await file('texts/es/team.yml')).toBe(ES)
  })
})

describe('images', () => {
  const svg = (width: number, height: number): string => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`
  const path = 'photo-card/photo-card.html'
  const dialog = () => page.getByRole('dialog', { name: 'Choose an image' })
  const card = (image: string, props = ''): Promise<void> => writeFile(join(directory, path), `<template component="photo-card"${props}>\n  <div>\n    ${image}\n    <p>Text</p>\n  </div>\n</template>\n`)

  beforeEach(async () => {
    await writeFile(join(directory, 'onesight.json'), JSON.stringify({
      public: 'public', content: { path: 'texts/{language}', languages: ['es', 'en', 'de'] },
    }))
    await mkdir(join(directory, 'public/photos'), { recursive: true })
    await mkdir(join(directory, 'photo-card'))
    await writeFile(join(directory, 'photo-card/photo-card.fixtures.json'), '{ "default": { "props": {} } }')
    for (const [name, width, height] of [['old', 200, 100], ['new-sm', 80, 60], ['new-lg', 160, 120]] as const) {
      await writeFile(join(directory, `public/photos/${name}.svg`), svg(width, height))
    }
    for (const [language, name] of [['es', 'old'], ['en', 'old'], ['de', 'new-sm']] as const) {
      await mkdir(join(directory, 'texts', language), { recursive: true })
      await writeFile(join(directory, 'texts', language, 'card.yml'), `src: /photos/${name}.svg # photo\nwidth: 200\n`)
    }
    await card('<img src="/photos/old.svg" width="200" height="100" alt="">')
  })

  /** Drops a file from outside over a place of the canvas. */
  const drop = async (at: { x: number; y: number }, name: string, make: 'svg' | 'photo'): Promise<void> => page.evaluate(async ([x, y, fileName, kind, text]) => {
    let content: Blob = new Blob([text], { type: 'image/svg+xml' })
    if (kind === 'photo') {
      const canvas = document.createElement('canvas')
      canvas.width = 2000
      canvas.height = 1000
      const context = canvas.getContext('2d')!
      // A little noise, like a photo.
      const pixels = context.createImageData(2000, 1000)
      for (let index = 0; index < pixels.data.length; index++) {
        pixels.data[index] = index % 4 === 3 ? 255 : (index / 40_000) + Math.random() * 30
      }
      context.putImageData(pixels, 0, 0)
      content = await new Promise<Blob>((resolve) => { canvas.toBlob((blob) => resolve(blob!), 'image/png') })
    }
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([content], fileName, { type: content.type }))
    for (const type of ['dragenter', 'dragover', 'drop']) {
      document.elementFromPoint(x, y)!.dispatchEvent(new DragEvent(type, { dataTransfer, clientX: x, clientY: y, bubbles: true, cancelable: true }))
      // The surface that takes the drop appears with the first one.
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }, [at.x, at.y, name, make, svg(40, 30)] as const)

  it('are chosen by their looks, with their sizes', async () => {
    await open('photo-card')
    const box = (await preview('img').boundingBox())!
    await page.mouse.dblclick(box.x + 20, box.y + 50)
    await dialog().waitFor()
    expect(await dialog().getByRole('listitem').count()).toBe(2)
    expect(await dialog().getByRole('button', { name: 'photos/old.svg' }).getAttribute('aria-pressed')).toBe('true')
    await dialog().getByLabel('Find an image').fill('new')
    await expect.poll(() => dialog().getByRole('listitem').count()).toBe(1)
    await dialog().getByRole('button', { name: 'photos/new.svg' }).click()
    await expect.poll(() => file(path)).toContain('<img src="/photos/new-lg.svg" width="160" height="120" alt="" srcset="/photos/new-sm.svg 80w, /photos/new-lg.svg 160w">')
    expect(await dialog().count()).toBe(0)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => file(path)).toContain('<img src="/photos/old.svg" width="200" height="100" alt="">')
  })

  it('change in the texts, in the languages with the same one', async () => {
    await writeFile(join(directory, 'photo-card/photo-card.fixtures.json'), JSON.stringify({
      default: { props: { src: { $content: 'card.yml#src' }, width: { $content: 'card.yml#width' }, height: 100 } },
    }))
    await card('<img src="{src}" width="{width}" height="{height}" alt="">', ' props="src: string; width: number; height: number"')
    const html = await file(path)
    await open('photo-card')
    await pick('img')
    await page.getByRole('button', { name: 'Change image' }).click()
    await dialog().getByRole('button', { name: 'photos/new.svg' }).click()
    await expect.poll(() => file('texts/es/card.yml')).toBe('src: /photos/new-lg.svg # photo\nwidth: 160\n')
    await expect.poll(() => file('texts/en/card.yml')).toBe('src: /photos/new-lg.svg # photo\nwidth: 160\n')
    expect(await file('texts/de/card.yml')).toBe('src: /photos/new-sm.svg # photo\nwidth: 200\n')
    expect(JSON.parse(await file('photo-card/photo-card.fixtures.json')).default.props.height).toBe(120)
    expect(await file(path)).toBe(html)
  })

  it('come from a file that is dropped on another one', async () => {
    await open('photo-card')
    const box = (await preview('img').boundingBox())!
    await drop({ x: box.x + 30, y: box.y + 30 }, 'Mi Foto.svg', 'svg')
    // Next to the one it replaces, which stays.
    await expect.poll(() => file(path)).toContain('<img src="/photos/mi-foto.svg" width="40" height="30" alt="">')
    expect(await file('public/photos/mi-foto.svg')).toBe(svg(40, 30))
    expect(await file('public/photos/old.svg')).toBe(svg(200, 100))
  })

  it('come from a photo that is dropped between elements, made smaller', async () => {
    await open('photo-card')
    const box = (await preview('p').boundingBox())!
    await drop({ x: box.x + 30, y: box.y + box.height - 2 }, 'Big.png', 'photo')
    await expect.poll(() => file(path)).toContain(
      '<img src="/images/big-lg.webp" srcset="/images/big-sm.webp 800w, /images/big-lg.webp 1600w" width="1600" height="800" alt="" loading="lazy">')
    expect(await file(path)).toMatch(/<p>Text<\/p>\n\s+<img src="\/images/)
    await expect.poll(() => page.locator('.drop-line').count()).toBe(0)
  })

  it('can be added from the dialog, and only images', async () => {
    allowed = /422/
    await open('photo-card')
    await pick('img')
    await page.getByRole('button', { name: 'Change image' }).click()
    await dialog().locator('[type=file]').setInputFiles({ name: 'a.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<html></html>') })
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('"a.svg" is not an image')
    expect(await file(path)).toContain('/photos/old.svg')
    await page.getByRole('button', { name: 'Change image' }).click()
    await dialog().locator('[type=file]').setInputFiles({ name: 'b.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg(20, 10)) })
    await expect.poll(() => file(path)).toContain('<img src="/photos/b.svg" width="20" height="10" alt="">')
  })
})

describe('the site of the components', () => {
  it('gives its styles to the canvas, and follows them', async () => {
    await mkdir(join(directory, 'styles'))
    await writeFile(join(directory, 'styles/site.css'), 'h2 { letter-spacing: 3px }')
    await open('user-list')
    const spacing = () => preview('h2').evaluate((title) => getComputedStyle(title).letterSpacing)
    const margin = () => preview('body').evaluate((body) => getComputedStyle(body).marginTop)
    expect([await spacing(), await margin()]).toEqual(['normal', '24px'])
    await writeFile(join(directory, 'onesight.json'), '{ "styles": ["styles/site.css"], "margin": 0 }')
    await expect.poll(spacing).toBe('3px')
    expect(await margin()).toBe('0px')
    await writeFile(join(directory, 'styles/site.css'), 'h2 { letter-spacing: 5px }')
    await expect.poll(spacing).toBe('5px')
    await writeFile(join(directory, 'onesight.json'), '{ "styles": ["no.css"] }')
    await page.getByRole('alert').getByText('there is no "no.css"').waitFor()
    await expect.poll(spacing).toBe('normal')
  })
})

describe('selection', () => {
  it('goes from the canvas to the tree, and marks every copy of a repeated node', async () => {
    await open('user-list')
    await pick('li small')
    await expect.poll(() => selectedNode().textContent()).toBe('small')
    expect(await marks().count()).toBe(await preview('li small').count())
    expect(await marks().count()).toBeGreaterThan(1)
    const mark = (await marks().first().boundingBox())!
    const element = (await preview('li small').first().boundingBox())!
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(mark[side]).toBeCloseTo(element[side], 0)
  })

  it('goes from the tree to the canvas, also for control nodes, and by keyboard', async () => {
    await open('user-list')
    await page.getByRole('treeitem', { name: 'each user of users' }).click()
    expect(await marks().count()).toBe(await preview('li').count())
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => selectedNode().textContent()).toBe('li')
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => selectedNode().textContent()).toContain('each')
    await page.keyboard.press('Escape')
    await expect.poll(() => marks().count()).toBe(0)
  })

  it('takes disabled controls and treats another component as one node', async () => {
    await open('app-button')
    await page.getByLabel('Example').selectOption('disabled')
    await pick('button')
    await expect.poll(() => selectedNode().count()).toBe(1)

    await componentButton('invoice-table').click()
    await page.getByLabel('Example').selectOption('removable')
    await pick('tbody button')
    await expect.poll(() => selectedNode().textContent()).toBe('app-button')
  })

  it('selects the container of the content that an example puts in a slot', async () => {
    await open('invoice-table')
    await page.getByLabel('Example').selectOption('customSlots')
    await preview('caption').waitFor()
    await pick('caption')
    await expect.poll(() => selectedNode().textContent()).toContain('table')
  })

  it('goes up through the ancestors', async () => {
    await open('user-list')
    await pick('li small')
    await page.getByLabel('Selection').getByRole('button', { name: 'ul' }).click()
    await expect.poll(() => selectedNode().textContent()).toBe('ul')
  })
})

describe('canvas', () => {
  it('changes the viewport width', async () => {
    await open('text-field')
    await page.getByRole('button', { name: 'Phone' }).click()
    await expect.poll(async () => (await page.locator('iframe[title="Preview"]').boundingBox())!.width).toBe(375)
  })

  it('shows what is changed through the MCP of the same process, and keeps the selection', async () => {
    await open('user-list')
    await pick('h2')
    const client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}mcp`)) as Transport)
    const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const { content } = await client.callTool({ name, arguments: args })
      return (content as { text: string }[])[0]!.text
    }
    const revision = /^revision: (\w+)/.exec(await call('read_component', { component: 'user-list' }))![1]
    await call('apply_ops', {
      component: 'user-list', revision, ops: [{ op: 'setStyle', selector: 'h2', declarations: { color: 'rgb(1, 2, 3)' } }],
    })
    await client.close()
    await expect.poll(() => preview('h2').evaluate((element) => getComputedStyle(element).color)).toBe('rgb(1, 2, 3)')
    expect(await selectedNode().textContent()).toBe('h2')
  })

  it('keeps the last good version while a file has errors', async () => {
    await open('user-list')
    const path = join(directory, 'user-list/user-list.html')
    const html = await readFile(path, 'utf8')
    await writeFile(path, html.replace('</section>', ''))
    const alert = page.getByRole('alert')
    await alert.waitFor()
    expect(await alert.textContent()).toContain('user-list/user-list.html')
    expect(await preview('li').count()).toBeGreaterThan(1)
    await writeFile(path, html)
    await alert.waitFor({ state: 'detached' })
  })
})

describe('editing', () => {
  it('changes a text from the canvas, escaping what is not markup', async () => {
    await open('user-list')
    const before = await file('user-list/user-list.html')
    const box = (await preview('h2').boundingBox())!
    await page.mouse.dblclick(box.x + 10, box.y + box.height / 2)
    await expect.poll(() => field('Content').evaluate((element) => element === document.activeElement)).toBe(true)
    await page.keyboard.type('{title} <3 & more')
    await page.keyboard.press('Enter')
    await expect.poll(() => preview('h2').textContent()).toBe('Team <3 & more')
    expect(await file('user-list/user-list.html')).toBe(before.replace('<h2>{title}</h2>', '<h2>{title} &lt;3 &amp; more</h2>'))
  })

  it('sets, adds and removes attributes, and the props of an instance', async () => {
    await open('user-list')
    await row('0.1.0.0.0').click()
    await fill('type', 'submit')
    await expect.poll(() => preview('li button').first().getAttribute('type')).toBe('submit')
    const add = page.getByRole('form', { name: 'Add attribute' })
    await add.getByLabel('Name').fill('disabled')
    await add.getByRole('button').click()
    await expect.poll(() => preview('li button').first().isDisabled()).toBe(true)
    expect(await file('user-list/user-list.html')).toContain('on-click="select(user.id)" disabled>')
    await page.getByRole('button', { name: 'Remove disabled' }).click()
    await expect.poll(() => preview('li button').first().isDisabled()).toBe(false)

    await componentButton('invoice-table').click()
    await page.getByLabel('Example').selectOption('removable')
    await pick('tbody button')
    expect(await page.getByLabel('Inspector').getByRole('heading', { name: 'Properties' }).count()).toBe(1)
    await fill('variant', 'primary')
    await expect.poll(() => preview('tbody button').first().getAttribute('data-variant')).toBe('primary')
  })

  it('changes styles, with the controls that fit the layout', async () => {
    await open('user-list')
    await row('0.1.0.0').click()
    expect(await field('Rule').inputValue()).toBe('.list li')
    expect(await field('Gap').inputValue()).toBe('var(--space-2)')
    await choice('Direction', 'Column').click()
    await expect.poll(() => style('li', 'flex-direction')).toBe('column')
    await fill('Gap', '20px')
    await expect.poll(() => style('li', 'row-gap')).toBe('20px')
    await choice('Display', 'Grid').click()
    await fill('Columns', '1fr 2fr')
    await expect.poll(() => style('li', 'display')).toBe('grid')
    expect(await field('Direction').count()).toBe(0)
    await expect.poll(() => file('user-list/user-list.css')).toContain('.list li {\n  display: grid;\n  gap: 20px;\n  align-items: baseline;\n  flex-direction: column;\n  grid-template-columns: 1fr 2fr;\n}')
  })

  it('creates a rule, edits the one of a variant and refuses values that are not CSS', async () => {
    await open('user-list')
    await row('0.0.0').click()
    expect(await field('Rule').inputValue()).toBe('.list h2')
    await fill('Color', 'nope')
    expect(await page.getByRole('alert').textContent()).toContain('is not a value for color')
    await fill('Color', 'var(--color-danger)')
    await expect.poll(() => style('h2', 'color')).toBe('rgb(179, 38, 30)')
    expect(await file('user-list/user-list.css')).toContain('.list h2 {\n  color: var(--color-danger);\n}')

    await page.getByLabel('Example').selectOption('compact')
    await row('0.1').click()
    await field('Rule').selectOption(".list[data-compact='true'] ul")
    await fill('Gap', '1px')
    await expect.poll(() => style('ul', 'row-gap')).toBe('1px')
    await page.getByLabel('Example').selectOption('default')
    await expect.poll(() => style('ul', 'row-gap')).toBe('12px')
  })

  it('undoes and redoes, also what an MCP client did, back to the same bytes', async () => {
    await open('user-list')
    const before = await file('user-list/user-list.html')
    await row('0.0.0').click()
    await fill('Content', 'Mine')
    await expect.poll(() => preview('h2').textContent()).toBe('Mine')

    const client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}mcp`)) as Transport)
    await client.callTool({ name: 'apply_ops', arguments: { component: 'new-one', ops: [{ op: 'create', html: '<p>New</p>' }] } })
    await client.close()
    await componentButton('new-one').waitFor()

    await page.keyboard.press('Control+z')
    await componentButton('new-one').waitFor({ state: 'detached' })
    await page.keyboard.press('Control+z')
    await expect.poll(() => preview('h2').textContent()).toBe('Team')
    expect(await file('user-list/user-list.html')).toBe(before)
    expect(await page.getByRole('button', { name: 'Undo' }).isDisabled()).toBe(true)
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(() => preview('h2').textContent()).toBe('Mine')
  })

  it('does not undo over a file changed outside', async () => {
    allowed = /409/
    await open('user-list')
    await row('0.0.0').click()
    await fill('Content', 'Mine')
    await expect.poll(() => preview('h2').textContent()).toBe('Mine')
    const path = join(directory, 'user-list/user-list.html')
    const outside = (await readFile(path, 'utf8')).replace('Mine', 'Theirs')
    await writeFile(path, outside)
    await expect.poll(() => preview('h2').textContent()).toBe('Theirs')
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('changed outside')
    expect(await readFile(path, 'utf8')).toBe(outside)
  })

  it('saves nothing that leaves errors, and says why', async () => {
    allowed = /422/
    await open('user-list')
    const before = await file('user-list/user-list.html')
    await row('0.0.0').click()
    await fill('Content', '{nope}')
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('nope')
    expect(await file('user-list/user-list.html')).toBe(before)
    expect(await field('Content').inputValue()).toBe('{nope}')
  })

  it('changes the space in the drawing of the box', async () => {
    await open('app-button')
    await pick('button')
    const css = (): Promise<string> => file('app-button/app-button.css')
    await fill('Padding top', '20')
    await expect.poll(() => style('button', 'padding-top')).toBe('20px')
    // In the rule that gives it, and still one declaration.
    expect(await css()).toMatch(/data-size='md'\] \{\s+padding: 20px var\(--space-4\) var\(--space-2\);/)
    expect(await css()).not.toContain('padding-top')
    await field('Padding left').fill('10')
    await field('Padding left').press('Shift+Enter')
    await expect.poll(css).toMatch(/padding: (?:10px|0\.625rem);/)
    await field('Margin top').press('Shift+ArrowUp')
    await expect.poll(css).toContain('margin-top: 10px;')
    await field('Margin top').press('ArrowDown')
    await expect.poll(css).toContain('margin-top: 9px;')
    await fill('Margin left', 'auto')
    await expect.poll(css).toContain('margin-left: auto;')
    await fill('Margin top', 'nope')
    await page.getByLabel('Inspector').getByRole('alert').waitFor()
    await fill('Margin top', '')
    await expect.poll(css).not.toContain('margin-top')
    expect(await css()).toContain('margin-left: auto;')
  })

  it('takes a drawn option away with another click', async () => {
    await open('user-list')
    await pick('h2')
    await choice('Align', 'Center').click()
    await expect.poll(() => style('h2', 'text-align')).toBe('center')
    await expect.poll(() => choice('Align', 'Center').getAttribute('aria-pressed')).toBe('true')
    await choice('Align', 'Center').click()
    await expect.poll(() => file('user-list/user-list.css')).not.toContain('text-align')
  })

  it('keeps quick changes in order, and what is being typed', async () => {
    await open('user-list')
    await row('0.1.0.0').click()
    await field('Padding').fill('1px')
    await field('Margin').fill('2px')
    await field('Width').fill('90%')
    await field('Height').focus()
    await field('Height').pressSequentially('50')
    await expect.poll(() => file('user-list/user-list.css')).toMatch(/padding: 1px;\s+margin: 2px;\s+width: 90%;/)
    await expect.poll(() => style('li', 'margin-top')).toBe('2px')
    expect(await field('Height').inputValue()).toBe('50')
  })

  it('keeps the selection on its node when others are added or removed', async () => {
    await open('user-list')
    await row('0.1').click()
    const path = join(directory, 'user-list/user-list.html')
    const html = await readFile(path, 'utf8')
    await writeFile(path, html.replace('    <ul>', '    <ul><li>Other</li></ul>\n    <ul>'))
    await expect.poll(() => selectedNode().getAttribute('data-node')).toBe('0.2')
    await writeFile(path, html)
    await expect.poll(() => selectedNode().getAttribute('data-node')).toBe('0.1')
  })
})

describe('structure', () => {
  const palette = (name: string) => page.getByRole('group', { name: 'Insert' }).getByRole('button', { name, exact: true })
  const htmlOf = (component: string): Promise<string> => file(`${component}/${component}.html`)

  type Point = { x: number; y: number }
  /** A point of an element of the design, as fractions of its size. */
  async function point(selector: string, x: number, y: number): Promise<Point> {
    const box = (await preview(selector).first().boundingBox())!
    return { x: box.x + box.width * x, y: box.y + box.height * y }
  }
  const center = async (locator: ReturnType<typeof row>): Promise<Point> => {
    const box = (await locator.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  async function drag(from: Point, to: Point): Promise<void> {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 })
    await page.mouse.move(to.x, to.y, { steps: 3 })
    await page.mouse.up()
  }

  it('makes a component with two variants without writing code', async () => {
    await open('user-list')
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.getByRole('form', { name: 'New component' }).getByLabel('Name').fill('price-card')
    await page.getByRole('button', { name: 'Create' }).click()
    await preview('.card').waitFor()

    await drag(await center(palette('Heading')), await point('.card', 0.5, 0.5))
    await preview('.card > h2').waitFor()
    await drag(await center(palette('Text')), await point('.card h2', 0.5, 0.95))
    await preview('.card > h2 + p').waitFor()
    await palette('app-button').click()
    await preview('.card > p + button').waitFor()

    await row('0').click()
    await choice('Display', 'Grid').click()
    await expect.poll(() => style('.card', 'display')).toBe('grid')
    const form = page.getByRole('form', { name: 'Add variant' })
    await form.getByLabel('Value').fill('featured')
    await form.getByRole('button').click()
    await expect.poll(() => page.getByLabel('Example').inputValue()).toBe('featured')
    await field('Rule').selectOption(".card[data-variant='featured']")
    await fill('Background', 'var(--color-accent)')
    await expect.poll(() => style('.card', 'background-color')).toBe('rgb(31, 95, 208)')
    await page.getByLabel('Example').selectOption('default')
    await expect.poll(() => style('.card', 'background-color')).toBe('rgba(0, 0, 0, 0)')

    expect(await htmlOf('price-card')).toBe(`<template component="price-card" props="variant: 'default' | 'featured' = 'default'">
  <div class="card" data-variant="{variant}">
    <h2>Heading</h2>
    <p>Text</p>
    <app-button>App button</app-button>
  </div>
</template>
`)
  })

  it('moves in the canvas, along the direction of the layout', async () => {
    await open('user-list')
    await drag(await point('li small', 0.5, 0.5), await point('li button', 0.03, 0.5))
    await expect.poll(() => preview('li').first().textContent()).toBe('ada@example.comAda Lovelace')
    // The text moved, not the condition around it.
    expect(await selectedNode().textContent()).toBe('small')
    await page.keyboard.press('Control+z')
    await expect.poll(() => preview('li').first().textContent()).toBe('Ada Lovelaceada@example.com')
  })

  it('moves in the tree, and shows no place where a node cannot go', async () => {
    await open('user-list')
    const before = await htmlOf('user-list')
    const target = (await row('0.0').boundingBox())!
    await drag(await center(row('0.1')), { x: target.x + 60, y: target.y + 2 })
    await expect.poll(() => preview('.list > *').first().evaluate((element) => element.localName)).toBe('ul')
    expect(await selectedNode().getAttribute('data-node')).toBe('0.0')
    await page.keyboard.press('Control+z')
    await expect.poll(() => htmlOf('user-list')).toBe(before)

    // Into itself.
    const from = await center(row('0.1'))
    const inside = await center(row('0.1.0.0'))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(inside.x, inside.y, { steps: 4 })
    expect(await page.locator('.drop-inside, .drop-before, .drop-after').count()).toBe(0)
    await page.mouse.up()
    expect(await htmlOf('user-list')).toBe(before)
  })

  it('reorders and removes with buttons and with the keyboard', async () => {
    await open('user-list')
    await row('0.0').click()
    await page.getByRole('button', { name: 'Move down' }).click()
    await expect.poll(() => selectedNode().getAttribute('data-node')).toBe('0.1')
    expect(await selectedNode().textContent()).toContain('slot')
    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(() => selectedNode().getAttribute('data-node')).toBe('0.2')
    expect(await page.getByRole('button', { name: 'Move down' }).isDisabled()).toBe(true)
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => selectedNode().getAttribute('data-node')).toBe('0.1')
    await row('0.0').click()
    await row('0.0').press('Delete')
    await expect.poll(() => preview('ul').count()).toBe(0)
    await expect.poll(() => selectedNode().getAttribute('data-node')).toBe('0')
    // The root element stays.
    await row('0').press('Delete')
    expect(await page.getByRole('button', { name: 'Delete' }).count()).toBe(0)
    expect(await preview('.list').count()).toBe(1)
  })

  it('duplicates a node next to it', async () => {
    await open('user-list')
    await pick('h2')
    await page.keyboard.press('Control+d')
    await expect.poll(() => preview('h2').count()).toBe(2)
    await page.getByRole('button', { name: 'Delete element' }).click()
    await expect.poll(() => preview('h2').count()).toBe(1)
  })

  it('does not remove a node while someone deletes text', async () => {
    await open('user-list')
    await row('0.0.0').click()
    await field('Content').focus()
    await page.keyboard.press('End')
    await page.keyboard.press('Backspace')
    expect(await field('Content').inputValue()).toBe('{title')
    expect(await preview('h2').count()).toBe(1)
  })

  it('keeps blocks out of paragraphs and says why a component cannot be used', async () => {
    await open('tab-bar')
    await page.getByText('need other data').click()
    expect(await palette('user-list').isDisabled()).toBe(true)
    expect(await palette('user-list').getAttribute('title')).toContain('"users"')
    await open('user-list')
    await preview('.list').waitFor()
    await row('0.0.0').click()
    await palette('Text').click()
    // After the heading, not inside.
    await expect.poll(() => preview('h2 + p').count()).toBe(1)
  })

  it('gives a node a class to style it alone', async () => {
    await open('user-list')
    await row('0.1.0.0.1.0').click()
    await page.getByRole('button', { name: 'Add a class' }).click()
    await expect.poll(() => field('class').inputValue()).toBe('small')
    await field('Rule').selectOption('.small')
    await fill('Color', 'red')
    await expect.poll(() => file('user-list/user-list.css')).toContain('.small {\n  color: red;\n}')
  })
})

describe('handles', () => {
  const handle = (name: string) => page.getByRole('slider', { name, exact: true })
  const css = (name: string): Promise<string> => file(`${name}/${name}.css`)
  /** Pulls a handle some pixels, and stops before letting go. */
  async function pull(name: string, x: number, y: number): Promise<void> {
    const box = (await handle(name).boundingBox())!
    await page.mouse.move(box.x + 10, box.y + 10)
    await page.mouse.down()
    await page.mouse.move(box.x + 10 + x / 2, box.y + 10 + y / 2)
    await page.mouse.move(box.x + 10 + x, box.y + 10 + y)
  }

  it('change a value by pulling, in one step', async () => {
    await open('app-button')
    const before = await css('app-button')
    await pick('button')
    await pull('Radius', -10, 10)
    // Seen before it is saved, with what it will change.
    await expect.poll(() => style('button', 'border-top-left-radius')).toBe('16px')
    expect(await page.locator('.amount').textContent()).toContain('16px')
    expect(await page.locator('.amount').textContent()).toContain('.button')
    expect(await css('app-button')).toBe(before)
    await page.mouse.up()
    await expect.poll(() => css('app-button')).toBe(before.replace('border-radius: var(--radius)', 'border-radius: 16px'))
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => css('app-button')).toBe(before)
    await expect.poll(() => style('button', 'border-top-left-radius')).toBe('6px')
  })

  it('write in the rule that gives the value, and snap to its tokens', async () => {
    await open('app-button')
    const before = await css('app-button')
    await pick('button')
    // The padding is the one of the variant: 8px 16px. Another 3 pixels are close to 12.
    await pull('Padding top', 0, 3)
    await expect.poll(() => style('button', 'padding-top')).toBe('12px')
    await page.keyboard.down('Alt')
    await expect.poll(() => style('button', 'padding-top')).toBe('11px')
    await page.keyboard.down('Shift')
    await expect.poll(() => style('button', 'padding-left')).toBe('11px')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Alt')
    await page.keyboard.down('Control')
    await expect.poll(async () => [await style('button', 'padding-bottom'), await style('button', 'padding-left')]).toEqual(['12px', '16px'])
    await page.keyboard.up('Control')
    await page.mouse.up()
    await expect.poll(() => css('app-button')).toBe(before.replace(
      'padding: var(--space-2) var(--space-4);', 'padding: var(--space-3) var(--space-4) var(--space-2);'))
  })

  it('go back with Escape', async () => {
    await open('app-button')
    const before = await css('app-button')
    await pick('button')
    await pull('Radius', -10, 10)
    await expect.poll(() => style('button', 'border-top-left-radius')).toBe('16px')
    await page.keyboard.press('Escape')
    await expect.poll(() => style('button', 'border-top-left-radius')).toBe('6px')
    await page.mouse.up()
    expect(await css('app-button')).toBe(before)
    await handle('Radius').waitFor()
  })

  it('take a value from the keyboard', async () => {
    await open('app-button')
    const before = await css('app-button')
    await pick('button')
    await handle('Radius').focus()
    await page.keyboard.type('nope')
    await page.keyboard.press('Enter')
    await page.getByRole('alert').getByText('Not a value').waitFor()
    await page.locator('.amount input').fill('9')
    await page.keyboard.press('Enter')
    await expect.poll(() => css('app-button')).toBe(before.replace('var(--radius)', '9px'))

    // Shift is one corner, as with the mouse.
    await page.keyboard.type('var(--radius)')
    await page.keyboard.press('Shift+Enter')
    await expect.poll(() => css('app-button')).toContain('border-radius: 9px var(--radius) 9px 9px')
    // The next handle, and an arrow held is one change.
    await page.keyboard.type('5')
    await page.keyboard.press('Tab')
    await expect.poll(() => css('app-button')).toContain('border-radius: 5px')
    expect(await handle('Padding top').evaluate((element) => element === document.activeElement)).toBe(true)
    await page.keyboard.down('ArrowUp')
    await page.keyboard.down('ArrowUp')
    await expect.poll(() => style('button', 'padding-top')).toBe('10px')
    expect(await css('app-button')).toContain('padding: var(--space-2) var(--space-4);')
    await page.keyboard.up('ArrowUp')
    await expect.poll(() => css('app-button')).toContain('padding: 10px var(--space-4) var(--space-2);')
    // The keys that delete an element do not when a handle has the focus.
    await page.keyboard.press('Backspace')
    expect(await preview('button').count()).toBe(1)
  })

  it('take two changes in a row, before the first is answered', async () => {
    await page.route('**/api/ops', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      await route.continue()
    })
    await open('app-button')
    await pick('button')
    await handle('Padding top').focus()
    await page.keyboard.type('1')
    await page.keyboard.press('Tab')
    await page.keyboard.type('2')
    await page.keyboard.press('Enter')
    await expect.poll(() => css('app-button')).toContain('padding: 1px 2px var(--space-2) var(--space-4);')
  })

  it('open the field with a click, and show each corner with Shift', async () => {
    await open('app-button')
    await pick('button')
    await handle('Radius').click()
    expect(await page.locator('.amount input').inputValue()).toBe('var(--radius)')
    await page.keyboard.press('Escape')
    await page.locator('.amount input').waitFor({ state: 'detached' })
    await page.keyboard.down('Shift')
    await handle('Radius bottom left').waitFor()
    expect(await page.getByRole('slider').count()).toBe(8)
    await page.keyboard.up('Shift')
    // Radius, padding, size and text.
    await expect.poll(() => page.getByRole('slider').count()).toBe(9)
  })

  it('change the size, and the limit when that is what decides it', async () => {
    await open('user-list')
    const before = await css('user-list')
    await page.getByRole('button', { name: 'Phone' }).click()
    await page.getByRole('button', { name: 'Every width' }).click()
    await row('0').click()
    await pull('Width', -50, 0)
    await page.mouse.up()
    await expect.poll(() => css('user-list')).toBe(before.replace('var(--font);\n', 'var(--font);\n  width: 277px;\n'))
    await writeFile(join(directory, 'user-list/user-list.css'), before.replace('var(--font);\n', 'var(--font);\n  max-width: 50%;\n  min-height: 200px;\n'))
    await expect.poll(() => style('section', 'min-height')).toBe('200px')
    await pull('Min height', 0, 20)
    await page.mouse.up()
    await expect.poll(() => css('user-list')).toContain('min-height: 220px;')
  })

  it('change the text', async () => {
    await open('app-button')
    const before = await css('app-button')
    await pick('button')
    await pull('Font size', 0, -8)
    await expect.poll(() => style('button', 'font-size')).toBe('24px')
    await page.mouse.up()
    await expect.poll(() => css('app-button')).toBe(before.replace('cursor: pointer;\n', 'cursor: pointer;\n  font-size: 24px;\n'))
    await handle('Line height').focus()
    await page.keyboard.type('1.5')
    await page.keyboard.press('Enter')
    await expect.poll(() => css('app-button')).toContain('line-height: 1.5;')
    await expect.poll(() => style('button', 'line-height')).toBe('36px')
  })

  it('keep a size that follows the screen', async () => {
    const before = await css('user-list')
    await writeFile(join(directory, 'user-list/user-list.css'), `${before}h2 {\n  font-size: clamp(1rem, 5vw, 4rem);\n}\n`)
    await open('user-list')
    // The canvas is 632 wide.
    await expect.poll(() => style('h2', 'font-size')).toBe('31.6px')
    await pick('h2')
    await pull('Font size', 0, -6)
    await expect.poll(async () => Math.round(Number.parseFloat(await style('h2', 'font-size')))).toBe(38)
    await page.mouse.up()
    await expect.poll(() => css('user-list')).toContain('font-size: clamp(1rem, 5.95vw, 4rem);')
    expect(await preview('h2').getAttribute('style')).toBeNull()
  })

  it('change the gap, and tell how many nodes it is for', async () => {
    await open('user-list')
    await row('0.1').click()
    await pull('Gap between rows', 0, 20)
    await expect.poll(() => style('ul', 'row-gap')).toBe('32px')
    await page.mouse.up()
    await expect.poll(() => css('user-list')).toContain('display: grid;\n  gap: 32px;')

    await writeFile(join(directory, 'user-list/user-list.css'), `${await css('user-list')}\n.list :is(h2, small) { padding: 4px }\n`)
    await expect.poll(() => style('h2', 'padding-top')).toBe('4px')
    // The menu of the list is over the title.
    await page.keyboard.press('Escape')
    await pick('h2')
    await handle('Padding top').hover()
    await expect.poll(() => page.locator('.amount').textContent()).toContain('changes 2 nodes')
  })

  it('follow the copy of the list that was picked', async () => {
    await open('user-list')
    await pick('li:nth-child(2)')
    const [list, row] = [(await preview('li').nth(1).boundingBox())!, (await handle('Gap between columns').boundingBox())!]
    expect(row.y).toBeGreaterThan(list.y - 10)
    expect(row.y).toBeLessThan(list.y + list.height)
  })
})

describe('canvas', () => {
  const zoom = () => page.getByRole('group', { name: 'Zoom' }).locator('.zoom')
  const css = (name: string): Promise<string> => file(`${name}/${name}.css`)
  const boxOf = async (selector: string) => (await preview(selector).first().boundingBox())!

  it('zooms at the pointer, and everything stays in its place', async () => {
    await open('app-button')
    const before = await css('app-button')
    const box = await boxOf('button')
    await page.mouse.move(box.x + 5, box.y + 5)
    await page.keyboard.down('Control')
    for (let index = 0; index < 3; index++) await page.mouse.wheel(0, -50)
    await page.keyboard.up('Control')
    await expect.poll(() => zoom().textContent()).toBe('212%')
    const now = await boxOf('button')
    expect(now.width / box.width).toBeCloseTo(2.117, 1)
    await pick('button')
    const mark = (await marks().boundingBox())!
    expect(Math.abs(mark.x - now.x)).toBeLessThan(5)
    expect(Math.abs(mark.width - now.width)).toBeLessThan(8)
    // The pointer has to go twice as far.
    const radius = (await page.getByRole('slider', { name: 'Radius', exact: true }).boundingBox())!
    await page.mouse.move(radius.x + 10, radius.y + 10)
    await page.mouse.down()
    await page.mouse.move(radius.x + 10 - 21, radius.y + 10 + 21, { steps: 3 })
    await page.mouse.up()
    await expect.poll(() => css('app-button')).toBe(before.replace('border-radius: var(--radius)', 'border-radius: 16px'))
    await zoom().click()
    await expect.poll(() => zoom().textContent()).toBe('100%')
  })

  it('fits a desktop in the window, with its own width', async () => {
    await open('user-list')
    await page.getByRole('button', { name: 'Desktop' }).click()
    await expect.poll(() => zoom().textContent()).toBe('49%')
    expect(await preview('html').evaluate((element) => element.clientWidth)).toBe(1280)
    const box = await boxOf('section')
    expect(box.width).toBeLessThan(640)
    // A click finds the same element as without zoom.
    await pick('li:nth-child(2) button')
    await expect.poll(() => selectedNode().textContent()).toContain('button')
  })

  it('moves with Space and the pointer, and does not select', async () => {
    await open('user-list')
    await page.getByRole('button', { name: 'Desktop' }).click()
    await zoom().click()
    await expect.poll(() => zoom().textContent()).toBe('100%')
    const left = (): Promise<number> => page.locator('.canvas').evaluate((element) => element.scrollLeft)
    const start = await left()
    await page.mouse.move(600, 400)
    await page.keyboard.down('Space')
    await page.mouse.down()
    await page.mouse.move(500, 400, { steps: 4 })
    await page.mouse.up()
    expect(await left()).toBe(start + 100)
    await page.keyboard.down('Control')
    await page.mouse.click(500, 150)
    await expect.poll(() => zoom().textContent()).toBe('150%')
    await page.keyboard.up('Control')
    await page.keyboard.up('Space')
    expect(await selectedNode().count()).toBe(0)
    // The next click selects.
    await pick('h2')
    await expect.poll(() => selectedNode().count()).toBe(1)
  })

  it('selects the container with Shift, one more each time', async () => {
    await open('user-list')
    const box = await boxOf('li button')
    const click = (): Promise<void> => page.mouse.click(box.x + 5, box.y + box.height / 2)
    await page.keyboard.down('Shift')
    for (const name of ['li', 'ul', 'section']) {
      await click()
      await expect.poll(() => selectedNode().locator('.name').textContent()).toBe(name)
    }
    await page.keyboard.up('Shift')
  })

  it('copies what is dragged with Ctrl', async () => {
    await open('user-list')
    const [from, to] = [await boxOf('h2'), await boxOf('section')]
    await page.keyboard.down('Control')
    await page.mouse.move(from.x + 20, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + 30, from.y + from.height / 2 + 5, { steps: 3 })
    await page.mouse.move(to.x + 200, from.y + from.height - 3, { steps: 3 })
    await page.mouse.up()
    await page.keyboard.up('Control')
    await expect.poll(() => preview('h2').count()).toBe(2)
    expect((await file('user-list/user-list.html')).match(/<h2>/g)).toHaveLength(2)
  })

  it('measures with Alt how far another element is', async () => {
    await open('user-list')
    const [first, second] = [await boxOf('li'), await boxOf('li:nth-child(2)')]
    await pick('li:first-child button')
    await page.locator('.crumbs').getByRole('button', { name: 'li' }).click()
    await page.keyboard.down('Alt')
    await page.mouse.move(second.x + second.width - 20, second.y + second.height / 2)
    await expect.poll(() => page.locator('.distance').count()).toBeGreaterThan(0)
    expect(Number(await page.locator('.distance').first().textContent())).toBeCloseTo(second.y - first.y - first.height, 0)
    await page.keyboard.up('Alt')
    await expect.poll(() => page.locator('.distance').count()).toBe(0)
  })
})

describe('quick menu', () => {
  const menu = () => page.getByRole('group', { name: 'Quick styles' })
  const css = (name: string): Promise<string> => file(`${name}/${name}.css`)

  it('shows a background before it is chosen, and saves it in its rule', async () => {
    await open('app-button')
    const before = await css('app-button')
    await pick('button')
    await menu().getByRole('button', { name: 'Background' }).click()
    const color = menu().getByRole('button', { name: '--color-danger' })
    // Spaces are not colors.
    expect(await menu().getByRole('button', { name: '--space-1' }).count()).toBe(0)
    expect(await menu().getByRole('button', { name: '--color-accent' }).getAttribute('aria-pressed')).toBe('true')
    await color.hover()
    await expect.poll(() => style('button', 'background-color')).toBe('rgb(179, 38, 30)')
    expect(await css('app-button')).toBe(before)
    await menu().getByRole('textbox', { name: 'Value: Background' }).hover()
    await expect.poll(() => style('button', 'background-color')).toBe('rgb(31, 95, 208)')
    await color.click()
    await expect.poll(() => css('app-button')).toBe(before.replace('background: var(--color-accent)', 'background: var(--color-danger)'))
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => css('app-button')).toBe(before)
  })

  it('changes styles only for narrow screens, unless told otherwise', async () => {
    await open('user-list')
    const before = await css('user-list')
    const scope = page.getByRole('group', { name: 'Style changes are for' })
    expect(await scope.count()).toBe(0)
    await page.getByRole('button', { name: 'Phone' }).click()
    await pick('h2')
    await menu().getByRole('button', { name: 'Type' }).click()
    await menu().getByRole('button', { name: 'Center' }).click()
    await expect.poll(() => css('user-list')).toBe(`${before}@media (max-width: 767px) {\n  .list h2 {\n    text-align: center;\n  }\n}\n`)
    await expect.poll(() => style('h2', 'text-align')).toBe('center')
    expect(await field('Rule').inputValue()).toBe('.list h2  @media (max-width: 767px)')
    // The value of every width is not lost.
    await page.keyboard.press('Escape')
    await page.locator('.crumbs').getByRole('button', { name: 'section' }).click()
    await fill('Color', 'red')
    await expect.poll(() => css('user-list')).toContain('  .list {\n    color: red;')
    expect(await css('user-list')).toContain(before)
    await page.setViewportSize({ width: 1600, height: 800 })
    await page.getByRole('button', { name: 'Fill' }).click()
    await expect.poll(() => style('h2', 'text-align')).toBe('start')
    expect(await scope.count()).toBe(0)
    expect(await style('section', 'color')).not.toBe('rgb(255, 0, 0)')

    await page.getByRole('button', { name: 'Tablet' }).click()
    await scope.getByRole('button', { name: 'Every width' }).click()
    await fill('Color', 'blue')
    await expect.poll(() => css('user-list')).toContain(before.replace('color: var(--color-text)', 'color: blue'))
  })

  it('works with the keyboard, and refuses what is not a value', async () => {
    await open('app-button')
    const before = await css('app-button')
    await pick('button')
    await page.keyboard.press('w')
    await expect.poll(() => menu().getByRole('button', { name: '--color-accent' }).evaluate((element) => element === document.activeElement)).toBe(true)
    // It does not delete the element.
    await page.keyboard.press('Delete')
    expect(await css('app-button')).toBe(before)
    await menu().getByRole('textbox', { name: 'Value: Background' }).fill('nope')
    await page.keyboard.press('Enter')
    await menu().getByRole('alert').waitFor()
    await menu().getByRole('textbox', { name: 'Value: Background' }).fill('#123456')
    await page.keyboard.press('Enter')
    await expect.poll(() => css('app-button')).toContain('background: #123456')
    await page.keyboard.press('Escape')
    await expect.poll(() => menu().getByRole('textbox').count()).toBe(0)
    expect(await selectedNode().count()).toBe(1)
  })

  it('keeps a gradient, and can remove a color', async () => {
    await writeFile(join(directory, 'user-list/user-list.css'), `${await css('user-list')}\nh2 { background: linear-gradient(red, blue) }\n`)
    await open('user-list')
    await pick('h2')
    await menu().getByRole('button', { name: 'Background' }).click()
    await menu().getByRole('group', { name: 'Background', exact: true }).getByRole('button', { name: '--color-surface' }).first().click()
    await expect.poll(() => css('user-list')).toMatch(/background: linear-gradient\(red, blue\);\s+background-color: var\(--color-surface\)/)
    await menu().getByRole('button', { name: 'Remove', exact: true }).click()
    await expect.poll(() => css('user-list')).not.toContain('background-color')
    expect(await css('user-list')).toContain('linear-gradient')
  })

  it('keeps the color that is being typed when something else changes', async () => {
    await open('app-button')
    await pick('button')
    await menu().getByRole('button', { name: 'Background' }).click()
    const value = menu().getByRole('textbox', { name: 'Value: Background' })
    await value.fill('gol')
    await writeFile(join(directory, 'app-button/app-button.css'), `${await css('app-button')}\n.button { opacity: 0.9 }\n`)
    await expect.poll(() => style('button', 'opacity')).toBe('0.9')
    expect(await value.inputValue()).toBe('gol')
    await value.pressSequentially('d')
    await page.keyboard.press('Enter')
    await expect.poll(() => style('button', 'background-color')).toBe('rgb(255, 215, 0)')
  })

  it('makes a gradient, with its colors in a bar', async () => {
    await open('app-button')
    await pick('button')
    await menu().getByRole('button', { name: 'Background' }).click()
    // The page of the examples has no place for images.
    expect(await menu().getByRole('button', { name: 'Image…' }).count()).toBe(0)
    await menu().getByRole('button', { name: 'Gradient' }).click()
    const image = async (): Promise<string> => /background-image: (.*);/.exec(await css('app-button'))?.[1] ?? ''
    await expect.poll(image).toMatch(/^linear-gradient\(135deg, var\(--color-accent\), var\(--color-[\w-]+\)\)$/)
    const [start, end] = (await image()).match(/var\([\w-]+\)/g)!

    const bar = (await menu().locator('.gradient-bar').boundingBox())!
    const x = (percent: number): number => bar.x + (bar.width * percent) / 100
    // A click adds the color that is there.
    await page.mouse.click(x(50), bar.y + 10)
    await expect.poll(image).toMatch(/, #[0-9a-f]{6} 50%, /)
    const stop = menu().getByRole('slider', { name: 'Color 2' })
    await expect.poll(() => stop.evaluate((element) => element === document.activeElement)).toBe(true)
    const saved = await image()
    await page.mouse.move(x(50), bar.y + 26)
    await page.mouse.down()
    await page.mouse.move(x(70), bar.y + 26, { steps: 3 })
    await expect.poll(() => style('button', 'background-image')).toContain('70%')
    expect(await image()).toBe(saved)
    await page.mouse.up()
    await expect.poll(image).toContain(' 70%, ')
    await page.keyboard.press('Shift+ArrowLeft')
    await expect.poll(image).toContain(' 60%, ')
    await menu().getByRole('textbox', { name: 'Value: gradient color' }).fill('gold')
    await page.keyboard.press('Enter')
    await expect.poll(image).toBe(`linear-gradient(135deg, ${start}, gold 60%, ${end})`)
    // It removes the color, and not the element.
    await stop.focus()
    await page.keyboard.press('Delete')
    await expect.poll(image).toBe(`linear-gradient(135deg, ${start}, ${end})`)
    await menu().getByRole('slider', { name: 'Angle' }).fill('90')
    await expect.poll(image).toBe(`linear-gradient(90deg, ${start}, ${end})`)
    await menu().getByRole('button', { name: 'Radial' }).click()
    await expect.poll(image).toBe(`radial-gradient(${start}, ${end})`)
    await menu().getByRole('button', { name: 'Remove the image' }).click()
    await expect.poll(image).toBe('')
    expect(await css('app-button')).toContain('background: var(--color-accent)')
  })

  it('puts an image of the site behind, and places it', async () => {
    await writeFile(join(directory, 'onesight.json'), '{ "public": "public" }')
    await mkdir(join(directory, 'public'))
    await writeFile(join(directory, 'public/sky.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>')
    await open('user-list')
    await pick('h2')
    await menu().getByRole('button', { name: 'Background' }).click()
    expect(await menu().getByRole('button', { name: 'Fill' }).count()).toBe(0)
    await menu().getByRole('button', { name: 'Image…' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'sky.svg' }).click()
    await expect.poll(() => css('user-list')).toMatch(/background-image: url\("\/sky\.svg"\);\s+background-size: cover;\s+background-position: center;/)
    // The menu is still there, with what the image needs.
    await expect.poll(() => menu().getByRole('button', { name: 'Fill' }).getAttribute('aria-pressed')).toBe('true')
    expect(await menu().getByRole('button', { name: 'Center', exact: true }).getAttribute('aria-pressed')).toBe('true')
    // A shade over it, with a color for the text that it has.
    const image = async (): Promise<string> => /background-image: (.*);/.exec(await css('user-list'))?.[1] ?? ''
    await menu().getByRole('slider', { name: 'Strength' }).fill('40')
    await expect.poll(image).toBe('linear-gradient(color-mix(in srgb, #fff 40%, transparent), color-mix(in srgb, #fff 40%, transparent)), url("/sky.svg")')
    await menu().getByRole('button', { name: 'From the left' }).click()
    await expect.poll(image).toBe('linear-gradient(to right, color-mix(in srgb, #fff 40%, transparent), transparent), url("/sky.svg")')
    await expect.poll(() => menu().getByRole('button', { name: 'From the left' }).getAttribute('aria-pressed')).toBe('true')
    await menu().getByRole('slider', { name: 'Strength' }).fill('0')
    await expect.poll(image).toBe('url("/sky.svg")')
    await menu().getByRole('button', { name: 'Top right' }).click()
    await expect.poll(() => css('user-list')).toContain('background-position: right top;')
    await expect.poll(() => menu().getByRole('button', { name: 'Top right' }).getAttribute('aria-pressed')).toBe('true')
    await menu().getByRole('button', { name: 'Fit', exact: true }).click()
    await expect.poll(() => css('user-list')).toMatch(/background-size: contain;[^}]*background-repeat: no-repeat;/)
    await menu().getByRole('button', { name: 'Remove the image' }).click()
    await expect.poll(() => css('user-list')).not.toMatch(/background-(image|size|position|repeat)/)
  })

  it('changes the boxes that the styles add to an element', async () => {
    const before = await css('user-list')
    await writeFile(join(directory, 'user-list/user-list.css'), `${before}.list h2::before,\n.list h2::after {\n  content: "";\n}\n.list h2::after {\n  background: red;\n}\n`)
    await open('user-list')
    await pick('li button')
    expect(await menu().getByRole('button', { name: '::before' }).count()).toBe(0)
    await page.keyboard.press('Escape')
    await pick('h2')
    const after = menu().getByRole('button', { name: '::after' })
    const outline = (): Promise<string> => preview('h2').evaluate((element) => getComputedStyle(element, '::after').outlineStyle)
    await after.hover()
    await expect.poll(outline).toBe('dashed')
    await after.click()
    await expect.poll(outline).toBe('none')
    // There is no text in it.
    expect(await menu().getByRole('button', { name: 'Color', exact: true }).count()).toBe(0)
    await menu().getByRole('button', { name: 'Background' }).click()
    expect(await menu().getByRole('textbox', { name: 'Value: Background' }).inputValue()).toBe('red')
    await menu().getByRole('textbox', { name: 'Value: Background' }).fill('blue')
    await page.keyboard.press('Enter')
    await expect.poll(() => css('user-list')).toContain('.list h2::after {\n  background: blue;\n}')
    expect(await css('user-list')).toContain(before)
    // The element again.
    await after.click()
    await menu().getByRole('button', { name: 'Background' }).click()
    expect(await menu().getByRole('textbox', { name: 'Value: Background' }).inputValue()).toBe('')
  })

  it('changes text, border and effects', async () => {
    await open('app-button')
    await pick('button')
    await menu().getByRole('button', { name: 'Border', exact: true }).click()
    await menu().getByRole('button', { name: '4px' }).click()
    await expect.poll(() => css('app-button')).toContain('border: 4px solid var(--color-accent);')
    await menu().getByRole('button', { name: '--color-danger' }).click()
    await expect.poll(() => css('app-button')).toContain('border: 4px solid var(--color-danger);')
    await menu().getByRole('button', { name: 'None' }).click()
    await expect.poll(() => css('app-button')).toContain('border: none;')
    await menu().getByRole('button', { name: '--color-danger' }).click()
    await expect.poll(() => css('app-button')).toContain('border: 1px solid var(--color-danger);')

    await menu().getByRole('button', { name: 'Type' }).click()
    await menu().getByRole('button', { name: 'Bold', exact: true }).click()
    await expect.poll(() => css('app-button')).toContain('font-weight: 700')
    await menu().getByRole('slider', { name: 'Size' }).fill('24')
    await expect.poll(() => style('button', 'font-size')).toBe('24px')

    await menu().getByRole('button', { name: 'Shadow' }).click()
    await menu().getByRole('button', { name: 'Medium' }).click()
    await menu().getByRole('button', { name: 'Opacity' }).click()
    await menu().getByRole('slider', { name: 'Opacity' }).fill('50')
    await expect.poll(() => css('app-button')).toMatch(/box-shadow: 0 4px 12px[^;]+;[^}]*opacity: 0\.5/)

    await menu().getByRole('button', { name: 'Corners' }).click()
    await menu().getByRole('button', { name: 'Round', exact: true }).click()
    await expect.poll(() => css('app-button')).toContain('border-radius: 999px')
    await menu().getByRole('slider', { name: 'Radius' }).fill('12')
    await expect.poll(() => style('button', 'border-top-left-radius')).toBe('12px')
  })

  it('places the children', async () => {
    await open('user-list')
    await row('0.1').click()
    await menu().getByRole('button', { name: 'Layout' }).click()
    expect(await menu().getByRole('button', { name: 'Grid' }).getAttribute('aria-pressed')).toBe('true')
    expect(await menu().getByRole('button', { name: '1 column' }).getAttribute('aria-pressed')).toBe('true')
    await menu().getByRole('button', { name: '2 columns' }).click()
    await expect.poll(() => css('user-list')).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    await expect.poll(() => menu().getByRole('button', { name: '2 columns' }).getAttribute('aria-pressed')).toBe('true')
    await menu().getByRole('button', { name: 'Flex' }).click()
    await menu().getByRole('button', { name: 'Justify space between' }).click()
    await expect.poll(() => style('ul', 'justify-content')).toBe('space-between')
    await expect.poll(() => css('user-list')).toContain('display: flex;')
    // A text has nothing to place. The menu of the list is over it.
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await pick('h2')
    await expect.poll(() => menu().getByRole('button', { name: 'Layout' }).count()).toBe(0)
  })

  it('can change only one of several', async () => {
    await writeFile(join(directory, 'tab-bar/tab-bar.html'),
      '<template component="tab-bar"><nav class="tabs"><b class="tab">One</b><b class="tab">Two</b></nav></template>\n')
    await writeFile(join(directory, 'tab-bar/tab-bar.css'), '.tab {\n  color: red;\n}\n')
    await writeFile(join(directory, 'tab-bar/tab-bar.fixtures.json'), '{ "default": { "props": {} } }\n')
    await open('tab-bar')
    await pick('b:nth-child(2)')
    await menu().getByRole('button', { name: 'Color', exact: true }).click()
    await menu().getByText('.tab · changes 2 nodes').waitFor()
    await menu().getByRole('button', { name: 'Only this one' }).click()
    await expect.poll(() => file('tab-bar/tab-bar.html')).toContain('<b class="tab b">Two</b>')
    await menu().getByRole('button', { name: '--color-danger' }).click()
    await expect.poll(() => css('tab-bar')).toMatch(/\.tab \{\s+color: red;\s+\}\s+\.b \{\s+color: var\(--color-danger\);/)
    await expect.poll(() => style('b:nth-child(2)', 'color')).toBe('rgb(179, 38, 30)')
    expect(await style('b:nth-child(1)', 'color')).toBe('rgb(255, 0, 0)')
  })

  it('does not wait for the animations of the design', async () => {
    await writeFile(join(directory, 'app-button/app-button.css'),
      `${await css('app-button')}\n.button { animation: rise 60s both; transition: all 60s }\n@keyframes rise { from { transform: translateY(80px) } }\n`)
    await open('app-button')
    const [button, frame] = [(await preview('button').boundingBox())!, (await page.locator('iframe[title="Preview"]').boundingBox())!]
    expect(button.y - frame.y).toBeLessThan(40)
    await pick('button')
    await menu().getByRole('button', { name: 'Background' }).click()
    await menu().getByRole('button', { name: '--color-danger' }).hover()
    await expect.poll(() => style('button', 'background-color')).toBe('rgb(179, 38, 30)')
  })

  it('shows each component in its miniature', async () => {
    await open('user-list')
    const card = page.getByRole('list').getByRole('listitem').filter({ hasText: 'app-button' })
    await card.locator('.thumb.shown').waitFor()
    const root = card.frameLocator('iframe').locator('button')
    const color = (): Promise<string> => root.evaluate((element) => getComputedStyle(element).backgroundColor)
    expect(await color()).toBe('rgb(31, 95, 208)')
    // It is only a picture, and the card has one name.
    expect(await card.getByRole('button').count()).toBe(1)
    await writeFile(join(directory, 'app-button/app-button.css'), (await css('app-button')).replace('background: var(--color-accent)', 'background: red'))
    await expect.poll(color).toBe('rgb(255, 0, 0)')
    // A click anywhere on it opens the component.
    await card.click({ position: { x: 20, y: 20 } })
    await expect.poll(() => card.getByRole('button').getAttribute('aria-current')).toBe('true')
  })

  it('leaves the handles free', async () => {
    await open('app-button')
    await pick('button')
    const bar = (await page.locator('.quick-bar').boundingBox())!
    for (const handle of await page.locator('.handle').all()) {
      const box = (await handle.boundingBox())!
      expect(box.y + box.height <= bar.y || box.y >= bar.y + bar.height || box.x >= bar.x + bar.width || box.x + box.width <= bar.x).toBe(true)
    }
  })
})

describe('get_selection', () => {
  let client: Client
  beforeEach(async () => {
    client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL('mcp', server.url)) as Transport)
  })
  afterEach(() => client.close())

  async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const { content } = await client.callTool({ name, arguments: args })
    return (content as { text: string }[]).map(({ text }) => text).join('')
  }
  const selection = (): Promise<string> => call('get_selection')
  const revisionIn = (text: string): string => /revision: (\w+)/.exec(text)![1]!

  it('gives what the user has selected, and how they see it', async () => {
    expect(await selection()).toContain('not open in any window')
    await open('user-list')
    await expect.poll(selection).toContain('The user has user-list open, with the example "default". No node is selected.')
    await pick('li button')
    await page.getByRole('button', { name: 'Phone' }).click()
    await expect.poll(selection).toContain('at 375 pixels. The selected node is 0.1.0.0.0:')
    const text = await selection()
    expect(text).toContain('--- selected ---\n<button type="button" on-click="select(user.id)">')
    // Enough to change it without another call.
    expect(await call('apply_ops', {
      component: 'user-list', revision: revisionIn(text), ops: [{ op: 'setAttr', node: [0, 1, 0, 0, 0], name: 'title', value: 'Open' }],
    })).toContain('Saved:')
    await expect.poll(() => preview('li button').first().getAttribute('title')).toBe('Open')
  })

  it('never gives the path of an older version', async () => {
    await open('user-list')
    await pick('li button')
    await expect.poll(selection).toContain('node is 0.1.0.0.0:')
    for (let count = 1; count <= 5; count++) {
      const revision = revisionIn(await call('read_component', { component: 'user-list' }))
      await call('apply_ops', { component: 'user-list', revision, ops: [{ op: 'insert', parent: [0], index: 0, html: '<hr>' }] })
      expect(await selection()).toContain(`node is 0.${count + 1}.0.0.0:\n\n--- selected ---\n<button`)
    }
  })

  it('follows the window that the user went to last', async () => {
    await open('user-list')
    await expect.poll(selection).toContain('has user-list open')
    const other = await browser.newPage()
    await other.goto(`${server.url}#tab-bar`)
    await expect.poll(selection).toContain('has tab-bar open')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(selection).toContain('has user-list open')
    await other.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(selection).toContain('has tab-bar open')
    await other.close()
    await expect.poll(selection).toContain('has user-list open')
  })
})

describe('server', () => {
  /** `fetch` does not allow changing these headers. */
  const statusWith = (path: string, headers: Record<string, string>): Promise<number | undefined> =>
    new Promise((resolve, reject) => {
      request(new URL(path, server.url), { headers }, (response) => {
        response.resume()
        resolve(response.statusCode)
      }).on('error', reject).end()
    })

  it('answers only to pages of its own', async () => {
    expect(await statusWith('/api/project', {})).toBe(200)
    expect(await statusWith('/api/project', { Origin: new URL(server.url).origin })).toBe(200)
    for (const path of ['/api/project', '/mcp', '/']) {
      expect(await statusWith(path, { Origin: 'https://example.com' })).toBe(403)
      expect(await statusWith(path, { Host: 'example.com' })).toBe(403)
    }
  })

  it('takes changes only as JSON of its own pages', async () => {
    const post = (headers: Record<string, string>, body: string): Promise<number> =>
      fetch(`${server.url}api/ops`, { method: 'POST', headers, body }).then(({ status }) => status)
    const json = { 'Content-Type': 'application/json' }
    expect(await post({ 'Content-Type': 'text/plain' }, '{}')).toBe(415)
    expect(await post(json, '{')).toBe(400)
    expect(await post(json, JSON.stringify({ component: 'user-list', ops: [{ op: 'nope' }] }))).toBe(400)
    expect(await post(json, ' '.repeat(1_100_000))).toBe(413)
    expect(await post(json, JSON.stringify({ component: 'user-list', revision: 'old', ops: [{ op: 'remove', node: [0] }] }))).toBe(409)
    expect(await post(json, JSON.stringify({ component: '../../x-y', ops: [{ op: 'create', html: '<p></p>' }] }))).toBe(422)
  })

  it('takes images only as files of its own pages', async () => {
    const post = (headers: Record<string, string>): Promise<number> =>
      fetch(`${server.url}api/images?name=a.svg`, { method: 'POST', headers, body: '<svg/>' }).then(({ status }) => status)
    const binary = { 'Content-Type': 'application/octet-stream' }
    expect(await post({ 'Content-Type': 'text/plain' })).toBe(415)
    expect(await post({ ...binary, Origin: 'https://example.com' })).toBe(403)
    // There is no public directory.
    expect(await post(binary)).toBe(422)
  })

  it('serves the public files of the site, and no pages', async () => {
    await writeFile(join(directory, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(await statusWith('/logo.svg', {})).toBe(404)
    await writeFile(join(directory, 'onesight.json'), '{ "public": "." }')
    await expect.poll(() => statusWith('/logo.svg', {})).toBe(200)
    expect(await statusWith('/logo.svg', { Host: 'example.com' })).toBe(403)
    expect(await statusWith('/user-list/user-list.html', {})).toBe(404)
  })

  it('serves only the files of the editor', async () => {
    expect(await statusWith('/user-list/user-list.html', {})).toBe(404)
    expect(await statusWith('/..%2f..%2fpackage.json', {})).toBe(404)
  })
})
