import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { directory, file, marks, open, page, pick, preview, row, selectedNode, style } from './harness.js'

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
    await expect.poll(() => preview('h2').getAttribute('style')).toBeNull()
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
