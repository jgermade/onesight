import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { describe, expect, it } from 'vitest'
import { allow, choice, componentButton, directory, field, file, fill, marks, open, page, pick, preview, row, selectedNode, server, style, settled } from './harness.js'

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
  it('changes a text, escaping what is not markup', async () => {
    await open('user-list')
    const before = await file('user-list/user-list.html')
    await pick('h2')
    await field('Content').fill('{title} <3 & more')
    await page.keyboard.press('Enter')
    await expect.poll(() => preview('h2').textContent()).toBe('Team <3 & more')
    expect(await file('user-list/user-list.html')).toBe(before.replace('<h2>{title}</h2>', '<h2>{title} &lt;3 &amp; more</h2>'))
  })

  it('types over a text that is written in the component', async () => {
    await open('tab-bar')
    await writeFile(join(directory, 'user-list/user-list.html'), (await file('user-list/user-list.html')).replace('<h2>{title}</h2>', '<h2>Our <em>good</em> team</h2>'))
    await open('user-list')
    await expect.poll(() => preview('h2').textContent()).toBe('Our good team')
    const box = (await preview('h2 em').boundingBox())!
    await page.mouse.dblclick(box.x + 5, box.y + box.height / 2)
    await preview('h2 em [contenteditable]').waitFor()
    await page.keyboard.type('best & <3')
    await page.keyboard.press('Enter')
    await expect.poll(() => file('user-list/user-list.html')).toContain('<h2>Our <em>best &amp; &lt;3</em> team</h2>')
    // The spaces around the others stay, also from the keyboard.
    await expect.poll(() => preview('h2').textContent()).toBe('Our best & <3 team')
    await page.locator('.crumbs').getByRole('button', { name: 'h2' }).click()
    await page.locator('.crumbs').getByRole('button', { name: 'h2' }).evaluate((element: HTMLElement) => element.blur())
    await page.keyboard.press('Enter')
    await preview('h2 > [contenteditable]').waitFor()
    await page.keyboard.type('The')
    await page.keyboard.press('Enter')
    await expect.poll(() => file('user-list/user-list.html')).toContain('<h2>The <em>best &amp; &lt;3</em> team</h2>')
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
    allow(/409/)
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
    allow(/422/)
    await open('user-list')
    const before = await file('user-list/user-list.html')
    await row('0.0.0').click()
    await fill('Content', '{users.nope}')
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('nope')
    expect(await file('user-list/user-list.html')).toBe(before)
    expect(await field('Content').inputValue()).toBe('{users.nope}')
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
    // Faster than they are saved.
    for (let count = 0; count < 5; count++) await field('Margin top').press('ArrowUp', { noWaitAfter: true })
    await expect.poll(css).toContain('margin-top: 14px;')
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
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await preview('.card').waitFor()

    await drag(await center(palette('Heading')), await point('.card', 0.5, 0.5))
    await preview('.card > h2').waitFor()
    await settled()
    await drag(await center(palette('Text')), await point('.card h2', 0.5, 0.95))
    await preview('.card > h2 + p').waitFor()
    await settled()
    await palette('app-button').click()
    await preview('.card > p + button').waitFor()
    await settled()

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
  <article class="card" data-variant="{variant}">
    <h2>Heading</h2>
    <p>Text</p>
    <app-button>App button</app-button>
  </article>
</template>
`)
  })

  it('makes a component remember if it is open', async () => {
    await open('app-button')
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.getByRole('form', { name: 'New component' }).getByLabel('Name').fill('open-card')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await preview('.card').waitFor()
    await palette('Button').click()
    await preview('.card > button').waitFor()
    await settled()
    await row('0').click()
    const panel = page.getByLabel('What it remembers')
    await panel.getByRole('button', { name: 'Remember something' }).click()
    await panel.getByLabel('Name').fill('isOpen')
    await panel.getByRole('button', { name: 'Add', exact: true }).click()
    await expect.poll(() => htmlOf('open-card')).toContain('<template component="open-card" remembers="isOpen: boolean = false">')
    await panel.getByLabel('isOpen in this example').check()
    await expect.poll(() => file('open-card/open-card.fixtures.json')).toContain('"remembers"')
    await preview('.card > button').click()
    await page.getByLabel('What a click changes').getByRole('combobox').selectOption('isOpen = !isOpen')
    await expect.poll(() => htmlOf('open-card')).toContain('on-click="isOpen = !isOpen"')
    if (process.env.SHOT) await page.screenshot({ path: '.tmp/memory.png' })
    await row('0').click()
    if (process.env.SHOT) await page.screenshot({ path: '.tmp/memory-root.png' })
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
    await settled()
    await row('0.0').click()
    await row('0.0').press('Delete')
    await expect.poll(() => preview('ul').count()).toBe(0)
    await expect.poll(() => selectedNode().getAttribute('data-node')).toBe('0')
    await settled()
    // The root element stays.
    await row('0').press('Delete')
    expect(await page.getByRole('button', { name: 'Delete', exact: true }).count()).toBe(0)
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

  it('keeps blocks out of paragraphs, and brings the data that a component needs', async () => {
    await open('tab-bar')
    await row('0').click()
    await palette('user-list').click()
    await expect.poll(() => file('tab-bar/tab-bar.html')).toContain('users="{users}"')
    expect(await file('tab-bar/tab-bar.html')).toContain('users: User[]')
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
    await settled()
    await field('Rule').selectOption('.small')
    await fill('Color', 'red')
    await expect.poll(() => file('user-list/user-list.css')).toContain('.small {\n  color: red;\n}')
  })
})
