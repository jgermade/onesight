import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectSource } from '@onesight/core'
import type { Page } from 'playwright'
import type { Finding } from './check-page.js'
import type { Shot } from './page.js'

const MARGIN = 16
const MAX_SIZE = 4000
/** Pages open at the same time. */
const MAX_PAGES = 4

export interface Screenshot {
  readonly png: Buffer
  /** Addresses that the component asked for. Nothing is loaded from the network. */
  readonly blocked: readonly string[]
  readonly isCut: boolean
}

export function takeScreenshots(
  project: ProjectSource, shots: readonly Shot[], width: number, scripts: string,
): Promise<Screenshot[]> {
  return withPages(join(scripts, 'page.js'), width, shots, async (page, shot, blocked) => {
    const size = await page.evaluate(([source, options]) => {
      const { onesight } = globalThis as unknown as { onesight: typeof import('./page.js') }
      return onesight.show(source, options)
    }, [project, shot] as const)
    const needed = { width: Math.max(width, Math.ceil(size.width) + MARGIN), height: Math.max(1, Math.ceil(size.height) + MARGIN) }
    const clip = { x: 0, y: 0, width: Math.min(needed.width, MAX_SIZE), height: Math.min(needed.height, MAX_SIZE) }
    const png = await page.screenshot({ clip, fullPage: true, animations: 'disabled' })
    return { png, blocked: [...blocked], isCut: needed.width > MAX_SIZE || needed.height > MAX_SIZE }
  })
}

export function checkAccessibility(
  project: ProjectSource, shots: readonly Shot[], width: number, level: 'A' | 'AA' | 'AAA', scripts: string,
): Promise<Finding[][]> {
  return withPages(join(scripts, 'check-page.js'), width, shots, (page, shot) =>
    page.evaluate(([source, options, wanted]) => {
      const { onesight } = globalThis as unknown as { onesight: typeof import('./check-page.js') }
      return onesight.check(source, options, wanted)
    }, [project, shot, level] as const))
}

/** Gives each shot a new page without network, in a browser that is closed at the end. */
async function withPages<T>(
  script: string, width: number, shots: readonly Shot[], use: (page: Page, shot: Shot, blocked: ReadonlySet<string>) => Promise<T>,
): Promise<T[]> {
  const content = await readFile(script, 'utf8')
  const { chromium } = await import('playwright')
  const browser = await chromium.launch().catch((error: Error) => {
    throw new Error(
      `The browser did not start. If it is not installed, run: npx playwright install chromium\n${error.message.split('\n')[0]}`,
    )
  })
  try {
    const open = async (shot: Shot): Promise<T> => {
      const page = await browser.newPage({ viewport: { width, height: 800 } })
      const blocked = new Set<string>()
      await page.route('**/*', (route) => {
        const url = route.request().url()
        if (url.startsWith('data:')) return route.continue()
        blocked.add(url)
        return route.abort()
      })
      // With what belongs to the page and not to the component, so that a check does not miss it.
      await page.setContent(
        `<!DOCTYPE html><html lang="en"><head><title>${shot.component}</title></head>` +
        `<body style="margin: ${MARGIN}px; background: white"></body></html>`,
      )
      await page.addScriptTag({ content })
      const result = await use(page, shot, blocked)
      await page.close()
      return result
    }
    const results: T[] = []
    for (let start = 0; start < shots.length; start += MAX_PAGES) {
      results.push(...(await Promise.all(shots.slice(start, start + MAX_PAGES).map(open))))
    }
    return results
  } finally {
    await browser.close()
  }
}
