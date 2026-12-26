import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { allow, directory, field, file, fill, open, page, pick, preview, selectedNode } from './harness.js'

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
      // It is drawn again after each change.
      await expect.poll(() => preview('h2').boundingBox()).not.toBeNull()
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
      // It is drawn again after each change.
      await expect.poll(() => preview('h2').boundingBox()).not.toBeNull()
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
    // The browser tells of a selection later: a key can come before.
    await preview('h2 [contenteditable]').evaluate((field) => {
      getSelection()!.selectAllChildren(field)
      getSelection()!.setBaseAndExtent(field.firstChild!, 0, field.firstChild!, 2)
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }))
    })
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
    allow(/409/)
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
    // They are asked for when it opens.
    await expect.poll(() => dialog().getByRole('listitem').count()).toBe(2)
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
    allow(/422/)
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
