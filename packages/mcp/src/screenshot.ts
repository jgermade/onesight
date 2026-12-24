import { readFile } from 'node:fs/promises'
import type { ProjectSource } from '@onesight/core'
import type { Shot } from './page.js'

const MARGIN = 16
const MAX_SIZE = 4000

export interface Screenshot {
  readonly png: Buffer
  /** Addresses that the component asked for. Nothing is loaded from the network. */
  readonly blocked: readonly string[]
  readonly isCut: boolean
}

/** The bundle of `page.ts`, next to the compiled server. */
export const PAGE_SCRIPT = new URL('../dist/page.js', import.meta.url)

/** A problem of the machine that the user can solve, such as a missing browser. */
export class ScreenshotError extends Error {}

export async function takeScreenshots(
  project: ProjectSource,
  shots: readonly Shot[],
  width: number,
  script: string | URL,
): Promise<Screenshot[]> {
  const content = await readFile(script, 'utf8')
  const { chromium } = await import('playwright')
  const browser = await chromium.launch().catch((error: Error) => {
    throw new ScreenshotError(
      `The browser did not start. If it is not installed, run: npx playwright install chromium\n${error.message.split('\n')[0]}`,
    )
  })
  try {
    const screenshots: Screenshot[] = []
    for (const shot of shots) {
      const page = await browser.newPage({ viewport: { width, height: 800 } })
      const blocked = new Set<string>()
      await page.route('**/*', (route) => {
        const url = route.request().url()
        if (url.startsWith('data:')) return route.continue()
        blocked.add(url)
        return route.abort()
      })
      await page.setContent(`<!DOCTYPE html><html><head></head><body style="margin: ${MARGIN}px; background: white"></body></html>`)
      await page.addScriptTag({ content })
      const size = await page.evaluate(([source, options]) => {
        const { onesight } = globalThis as unknown as { onesight: typeof import('./page.js') }
        return onesight.show(source, options)
      }, [project, shot] as const)
      const needed = { width: Math.max(width, Math.ceil(size.width) + MARGIN), height: Math.max(1, Math.ceil(size.height) + MARGIN) }
      const clip = { x: 0, y: 0, width: Math.min(needed.width, MAX_SIZE), height: Math.min(needed.height, MAX_SIZE) }
      const png = await page.screenshot({ clip, fullPage: true, animations: 'disabled' })
      screenshots.push({ png, blocked: [...blocked], isCut: needed.width > MAX_SIZE || needed.height > MAX_SIZE })
      await page.close()
    }
    return screenshots
  } finally {
    await browser.close()
  }
}
