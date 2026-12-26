import { expect } from 'vitest'
import type { Page } from 'playwright'

/* A view with two menus whose buttons are out of them: one that is there only while it is open, and one that waits below the window. */

export const menus = {
  'design/menus/menus.html': `<template view="menus" props="isPanel: boolean; isDrawer: boolean"><main>
  <button type="button" class="panel-button" on-click="togglePanel()">Panel</button><button type="button" class="drawer-button" on-click="toggleDrawer()">Drawer</button>
  <template if="isPanel"><nav class="panel" on-escape="closePanel()" on-outside="closePanel()"><button type="button" class="in">In it</button></nav></template>
  <div class="drawer" data-open="{isDrawer}" on-escape="closeDrawer()" on-outside="closeDrawer()">Drawer</div><p class="around">Around</p>
</main></template>`,
  'design/menus/menus.css': '.drawer { position: fixed; right: 0; bottom: 0; transform: translateY(100%) }\n.drawer[data-open="true"] { transform: none }\n',
  'design/menus/menus.fixtures.json': JSON.stringify({ default: { props: { isPanel: true, isDrawer: true } } }),
}
export const menusSettings = { state: { isPanel: false, isDrawer: false }, on: { togglePanel: { toggle: 'isPanel' }, closePanel: { set: 'isPanel', to: false }, toggleDrawer: { toggle: 'isDrawer' }, closeDrawer: { set: 'isDrawer', to: false } } }

export async function checkMenus(page: Page): Promise<void> {
  /** Long enough for what comes after a click. */
  const isShown = async (name: string, wanted: boolean): Promise<void> => {
    await page.waitForTimeout(40)
    const isIn = await page.locator(name).evaluateAll((found) => found.some((element) => element.getBoundingClientRect().top < innerHeight))
    expect([name, isIn]).toEqual([name, wanted])
  }
  await isShown('.drawer', false)
  for (const name of ['panel', 'drawer']) {
    const button = page.locator(`.${name}-button`)
    await button.click()
    await isShown(`.${name}`, true)
    await page.keyboard.press('a')
    await page.locator(name === 'panel' ? '.in' : '.drawer').click()
    await isShown(`.${name}`, true)
    await page.locator('.around').click()
    await isShown(`.${name}`, false)
    await button.click()
    await isShown(`.${name}`, true)
    await page.keyboard.press('Escape')
    await isShown(`.${name}`, false)
    // Its own button closes it, and does not open it again.
    await button.click()
    await button.click()
    await isShown(`.${name}`, false)
  }
  // One closes the other.
  await page.locator('.panel-button').click()
  await page.locator('.drawer-button').click()
  await isShown('.panel', false)
  await isShown('.drawer', true)
  // A phone that has no click there.
  await page.locator('.around').dispatchEvent('pointerup', { pointerType: 'touch', bubbles: true })
  await page.waitForTimeout(450)
  await isShown('.drawer', false)
}
