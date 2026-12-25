import { describe, expect, it } from 'vitest'
import { field, file, open, page, pick, style } from './harness.js'

describe('design values', () => {
  const inspector = () => page.getByLabel('Inspector')
  const tokens = (): Promise<string> => file('tokens.css')

  it('change in every component, after being tried', async () => {
    await open('app-button')
    const before = await tokens()
    await inspector().getByRole('button', { name: '--color-accent', exact: true }).click()
    const color = inspector().getByLabel('Pick --color-accent')
    expect(await color.inputValue()).toBe('#1f5fd0')
    await color.evaluate((element: HTMLInputElement) => {
      element.value = '#ff0000'
      element.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect.poll(() => style('button', 'background-color')).toBe('rgb(255, 0, 0)')
    expect(await tokens()).toBe(before)
    await inspector().getByRole('group', { name: '--color-accent' }).getByLabel('Value', { exact: true }).fill('green')
    await page.keyboard.press('Enter')
    await expect.poll(tokens).toBe(before.replace('--color-accent: #1f5fd0', '--color-accent: green'))
    await expect.poll(() => style('button', 'background-color')).toBe('rgb(0, 128, 0)')
    // It is in use.
    expect(await inspector().getByRole('button', { name: 'Remove' }).count()).toBe(0)
    await inspector().getByRole('group', { name: '--color-accent' }).getByLabel('Value', { exact: true }).fill('4px')
    await page.keyboard.press('Enter')
    await inspector().getByRole('alert').waitFor()
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(tokens).toBe(before)
  })

  it('are created, and the menus have them', async () => {
    await open('user-list')
    await inspector().getByRole('button', { name: 'Add to Spaces' }).click()
    const form = inspector().getByRole('form', { name: 'New in Spaces' })
    await form.getByLabel('Name').pressSequentially('huge')
    await form.getByLabel('Value').fill('40px')
    await form.getByRole('button', { name: 'Create' }).click()
    await expect.poll(tokens).toContain('  --space-4: 16px;\n  --space-huge: 40px;\n')
    await inspector().getByRole('region', { name: 'Shadows' }).getByRole('button', { name: 'Start with a usual set' }).click()
    await expect.poll(tokens).toContain('--shadow-md: ')

    await pick('h2')
    const menu = page.getByRole('group', { name: 'Quick styles' })
    await menu.getByRole('button', { name: 'Space', exact: true }).click()
    const sides = menu.getByRole('group', { name: 'Inside, at the sides' })
    await sides.getByRole('button', { name: '--space-huge' }).hover()
    await expect.poll(() => style('h2', 'padding-left')).toBe('40px')
    await sides.getByRole('button', { name: '--space-huge' }).click()
    await expect.poll(() => file('user-list/user-list.css')).toMatch(/padding-(?:left|right): var\(--space-huge\);\s+padding-(?:left|right): var\(--space-huge\);/)
    await menu.getByRole('button', { name: 'Shadow', exact: true }).click()
    await menu.getByRole('button', { name: '--shadow-md' }).waitFor()
    await page.keyboard.press('Escape')

    // And the fields of the inspector.
    await field('Margin').focus()
    await inspector().getByRole('group', { name: 'Design values' }).getByRole('button', { name: '--space-2' }).click()
    await expect.poll(() => style('h2', 'margin-top')).toBe('8px')
    await field('Padding top').focus()
    await inspector().getByRole('group', { name: 'Design values' }).getByRole('button', { name: '--space-3' }).click()
    await expect.poll(() => style('h2', 'padding-top')).toBe('12px')
  })
})
