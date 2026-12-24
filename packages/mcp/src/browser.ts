import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectSource } from '@onesight/core'
import type { Page } from 'playwright'
import type { Finding } from './check-page.js'
import type { Shot } from './page.js'
import type { Site } from './site.js'
import { readSiteFile } from './site.js'

const MARGIN = 16
/** Address of the page, so that those of the site's files have a place to start from. It does not exist. */
const ORIGIN = 'http://onesight.invalid'
const MAX_SIZE = 4000
/** Pages open at the same time. */
const MAX_PAGES = 4

export interface Screenshot {
  readonly png: Buffer
  /** Addresses that the component asked for and are not in the site. Nothing is loaded from the network. */
  readonly blocked: readonly string[]
  readonly isCut: boolean
}

export function takeScreenshots(
  project: ProjectSource, site: Site, shots: readonly Shot[], width: number, scripts: string,
): Promise<Screenshot[]> {
  return withPages(join(scripts, 'page.js'), site, width, shots, async (page, shot, blocked) => {
    const size = await page.evaluate(([source, styles, options]) => {
      const { onesight } = globalThis as unknown as { onesight: typeof import('./page.js') }
      return onesight.show(source, styles, options)
    }, [project, site.styles, shot] as const)
    const margin = site.margin ?? MARGIN
    const needed = { width: Math.max(width, Math.ceil(size.width) + margin), height: Math.max(1, Math.ceil(size.height) + margin) }
    const clip = { x: 0, y: 0, width: Math.min(needed.width, MAX_SIZE), height: Math.min(needed.height, MAX_SIZE) }
    const png = await page.screenshot({ clip, fullPage: true, animations: 'disabled' })
    return { png, blocked: [...blocked], isCut: needed.width > MAX_SIZE || needed.height > MAX_SIZE }
  })
}

export function checkAccessibility(
  project: ProjectSource, site: Site, shots: readonly Shot[], width: number, level: 'A' | 'AA' | 'AAA', scripts: string,
): Promise<Finding[][]> {
  return withPages(join(scripts, 'check-page.js'), site, width, shots, (page, shot) =>
    page.evaluate(([source, styles, options, wanted]) => {
      const { onesight } = globalThis as unknown as { onesight: typeof import('./check-page.js') }
      return onesight.check(source, styles, options, wanted)
    }, [project, site.styles, shot, level] as const))
}

/** Gives each shot a new page without network, in a browser that is closed at the end. */
async function withPages<T>(
  script: string, site: Site, width: number, shots: readonly Shot[], use: (page: Page, shot: Shot, blocked: ReadonlySet<string>) => Promise<T>,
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
      // With what belongs to the page and not to the component, so that a check does not miss it.
      const document = `<!DOCTYPE html><html lang="en" style="background: white"><head><title>${shot.component}</title></head>` +
        `<body style="margin: ${site.margin ?? MARGIN}px"></body></html>`
      await page.route('**/*', async (route) => {
        const url = route.request().url()
        if (url === `${ORIGIN}/`) return route.fulfill({ body: document, contentType: 'text/html; charset=utf-8' })
        if (url.startsWith('data:')) return route.continue()
        const { origin, pathname } = new URL(url)
        const file = origin === ORIGIN ? await readSiteFile(site, pathname) : undefined
        if (file) return route.fulfill({ body: file.content, contentType: file.type })
        blocked.add(origin === ORIGIN ? pathname : url)
        return route.abort()
      })
      await page.goto(ORIGIN)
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
