import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadProject, loadSite, readSiteFile } from '../src/index.js'

let base: string
let root: string
let design: string

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'onesight-site-')))
  root = join(base, 'site')
  design = join(root, 'design')
  await write('design/types.ts', '')
  await write('package.json', '{}')
})
afterEach(() => rm(base, { recursive: true }))

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const settings = (value: unknown): Promise<void> => write('design/onesight.json', JSON.stringify(value))
const readText = async (pathname: string): Promise<string | undefined> =>
  (await readSiteFile(await loadSite(design), pathname))?.content.toString()

describe('the settings of a site', () => {
  it('are optional', async () => {
    expect(await loadSite(design)).toMatchObject({ styles: '', margin: null, problems: [], watched: [] })
    expect(await readText('/logo.svg')).toBeUndefined()
  })

  it('give its styles, with the ones of installed packages and their fonts', async () => {
    await settings({ styles: ['../src/global.css'], margin: 0 })
    await write('src/global.css', `@import '@fonts/inter/latin.css'; @import 'old-package'; @import './parts/a.css'; body { margin: 0 }`)
    await write('src/parts/a.css', 'a { background: url(../../art/bg%20one.svg?v=1#x) }')
    await write('art/bg one.svg', '<svg/>')
    await write('node_modules/@fonts/inter/package.json', '{"exports":{"./*.css":"./css/*.css"}}')
    await write('node_modules/@fonts/inter/css/latin.css', '@font-face { src: url(./f.woff2) }')
    await write('node_modules/@fonts/inter/css/f.woff2', 'font')
    await write('node_modules/old-package/package.json', '{"style":"s.css"}')
    await write('node_modules/old-package/s.css', 'i { top: 0 }')
    const { styles, margin, problems, watched } = await loadSite(design)
    expect(problems).toEqual([])
    expect(margin).toBe(0)
    expect(styles).toContain('i { top: 0 }')
    expect(watched).toEqual([join(root, 'src'), join(root, 'src/parts')])
    const [font, image] = [...styles.matchAll(/url\("([^"]+)"\)/g)].map(([, url]) => new URL(url!, 'http://x').pathname)
    expect(await readText(font!)).toBe('font')
    expect(image).toBe('/@files/art/bg%20one.svg')
    expect(await readText(image!)).toBe('<svg/>')
    // Only the files that the styles name.
    await write('art/other.svg', '<svg/>')
    expect(await readText('/@files/art/other.svg')).toBeUndefined()
  })

  it('serve its public files, but nothing that runs or is hidden', async () => {
    await settings({ public: '../public' })
    for (const file of ['images/a b.png', 'page.html', 'x.js', '.secret/a.png', '.env']) await write(`public/${file}`, file)
    expect(await readText('/images/a%20b.png')).toBe('images/a b.png')
    for (const path of ['/page.html', '/x.js', '/.secret/a.png', '/.env', '/no.png', '/images', '/%E0%A4%A.png']) {
      expect(await readText(path), path).toBeUndefined()
    }
  })

  it('never reach out of the project', async () => {
    await writeFile(join(base, 'secret.png'), 'secret')
    await writeFile(join(base, 'secret.css'), 'secret')
    await settings({ public: '../public', styles: ['../a.css'] })
    await write('public/a.png', '')
    await write('a.css', `@import '../secret.css'; a { background: url(../secret.png) }`)
    await symlink(join(base, 'secret.png'), join(root, 'public/link.png'))
    const site = await loadSite(design)
    expect(site.problems).toEqual(['a.css: there is no file for @import "../secret.css".'])
    expect([...site.files.keys()]).toHaveLength(1)
    for (const path of [...site.files.keys(), '/link.png', '/..%2f..%2fsecret.png', '/%2e%2e/%2e%2e/secret.png']) {
      expect(await readText(path), path).toBeUndefined()
    }
    await settings({ public: '../..', styles: ['../../secret.css', join(root, 'a.css')] })
    const outside = await loadSite(design)
    expect(outside.publicDirectory).toBeUndefined()
    expect(outside.styles).toBe('')
    expect([...outside.problems].sort()).toEqual([
      `onesight.json: "../.." is outside ${root}.`,
      `onesight.json: "../../secret.css" is outside ${root}.`,
      `onesight.json: "${join(root, 'a.css')}" must be relative to the components.`,
    ])
  })

  it('say where the texts are, inside the project', async () => {
    await settings({ content: { path: '../texts/{language}/web', languages: ['es', 'en'] } })
    await write('texts/es/web/a/b.yml', 'x: 1')
    await write('texts/es/web/a/no.txt', 'x: 1')
    await writeFile(join(base, 'secret.yml'), 'secret: 1')
    await symlink(join(base, 'secret.yml'), join(root, 'texts/es/web/link.yml'))
    expect((await loadProject(design)).content).toEqual({ languages: ['es', 'en'], files: { es: { 'a/b.yml': { x: 1 } }, en: {} } })
    const { problems, watched } = await loadSite(design)
    expect(problems).toEqual(['onesight.json: there is no "../texts/en/web".'])
    expect(watched).toEqual([join(root, 'texts/es/web'), join(root, 'texts/es/web/a')])
    await settings({ content: { path: '../texts', languages: ['es'] } })
    expect((await loadSite(design)).problems[0]).toContain('"{language}"')
  })

  it('tell what is wrong in them', async () => {
    await settings({ styles: ['../no.css'], public: '../nope' })
    expect((await loadSite(design)).problems).toEqual(['onesight.json: there is no "../no.css".', 'onesight.json: there is no "../nope".'])
    await settings({ stiles: [], margin: 'big' })
    expect((await loadSite(design)).problems.join('\n')).toMatch(/margin.*\n.*stiles/s)
    await write('design/onesight.json', '{')
    expect((await loadSite(design)).problems).toHaveLength(1)
  })
})
