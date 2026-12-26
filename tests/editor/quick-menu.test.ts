import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { directory, field, file, fill, open, page, pick, preview, row, selectedNode, style } from './harness.js'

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
    const after = menu().getByRole('button', { name: '::after', exact: true })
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

  it('adds a decoration, places it and takes it away', async () => {
    await open('user-list')
    const before = await css('user-list')
    await pick('h2')
    await menu().getByRole('button', { name: 'Decoration' }).click()
    const box = (property: string): Promise<string> =>
      preview('h2').evaluate((element, name) => getComputedStyle(element, '::before').getPropertyValue(name), property)
    await menu().getByRole('button', { name: 'Bar at the left' }).hover()
    await expect.poll(() => box('width')).toBe('4px')
    expect(await css('user-list')).toBe(before)
    await menu().getByRole('button', { name: 'Bar at the left' }).click()
    await expect.poll(() => css('user-list')).toContain('position: relative;')
    expect(await css('user-list')).toMatch(/\.list h2::before \{[^}]*background: var\(--color-accent\);/)
    // It is the one that is changed now.
    await expect.poll(() => menu().getByRole('button', { name: '::before', exact: true }).getAttribute('aria-pressed')).toBe('true')
    await menu().getByRole('button', { name: 'Size', exact: true }).click()
    expect(await menu().getByRole('button', { name: 'Left', exact: true }).getAttribute('aria-pressed')).toBe('true')
    await menu().getByRole('slider', { name: 'Width' }).fill('10')
    await expect.poll(() => box('width')).toBe('10px')
    await menu().getByRole('button', { name: 'Bottom', exact: true }).click()
    await expect.poll(() => css('user-list')).toMatch(/\.list h2::before \{[^}]*height: 8px;/)
    await expect.poll(() => box('height')).toBe('8px')
    expect(await box('top')).not.toBe('0px')

    await page.keyboard.press('Escape')
    await menu().getByRole('button', { name: 'Remove ::before' }).click()
    await expect.poll(() => css('user-list')).not.toContain('::before')
    await expect.poll(() => menu().getByRole('button', { name: '::before' }).count()).toBe(0)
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

  it('changes one side of the border, and one corner', async () => {
    await open('user-list')
    await pick('h2')
    await menu().getByRole('button', { name: 'Border', exact: true }).click()
    await menu().getByRole('button', { name: 'Only bottom', exact: true }).click()
    await menu().getByRole('button', { name: '--color-danger' }).click()
    await expect.poll(() => css('user-list')).toContain('border-bottom: 1px solid var(--color-danger);')
    expect(await style('h2', 'border-top-style')).toBe('none')
    await menu().getByRole('button', { name: '2px' }).click()
    await expect.poll(() => css('user-list')).toContain('border-bottom: 2px solid var(--color-danger);')

    await menu().getByRole('button', { name: 'Corners' }).click()
    await menu().getByRole('button', { name: 'Only top right' }).click()
    await menu().getByRole('button', { name: '--radius', exact: true }).click()
    await expect.poll(() => css('user-list')).toContain('border-top-right-radius: var(--radius);')
    expect(await style('h2', 'border-top-left-radius')).toBe('0px')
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
    // The color is chosen before the answer.
    await page.route('**/api/ops', async (route) => {
      const response = await route.fetch()
      await new Promise((resolve) => setTimeout(resolve, 400))
      await route.fulfill({ response })
    })
    await menu().getByRole('button', { name: 'Only this one' }).click()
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
    // Its page can still be loading.
    await expect.poll(color).toBe('rgb(31, 95, 208)')
    // It is only a picture, and the card has one name.
    expect(await card.locator(':scope > button').count()).toBe(1)
    await writeFile(join(directory, 'app-button/app-button.css'), (await css('app-button')).replace('background: var(--color-accent)', 'background: red'))
    await expect.poll(color).toBe('rgb(255, 0, 0)')
    // A click anywhere on it opens the component.
    await card.click({ position: { x: 20, y: 20 } })
    await expect.poll(() => card.locator(':scope > button').getAttribute('aria-current')).toBe('true')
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
