import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ProjectSource } from '@onesight/core'
import { jq79 } from 'jq79/vite'
import { pascalCase } from '@onesight/core'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import vue from '@vitejs/plugin-vue'
import { build } from 'vite'
import type { Case } from './cases.js'

export const root = fileURLToPath(new URL('../../', import.meta.url))
const work = join(root, '.tmp/parity')

/**
 * For the pages whose pixels are compared. With the smoothing by subpixels that some systems have, the edge of a letter
 * goes out of its box, and Chromium does not always clean it when it paints again.
 */
export const SAME_PIXELS = { args: ['--disable-lcd-text'] }

export type Target = 'preview' | 'vue' | 'react' | 'svelte' | 'jq79' | 'astro'

export interface Page {
  readonly script: string
  readonly style: string
}

/** Writes files under `.tmp/parity/<target>` and returns that directory. */
export function writeFiles(target: Target, files: Readonly<Record<string, string>>): string {
  const directory = join(work, target)
  rmSync(directory, { recursive: true, force: true })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), text)
  }
  return directory
}

/** Bundles a target into one script that defines `window.mount(wrapper, props, element, log)`. */
export async function bundle(target: Target, directory: string, entry: string): Promise<Page> {
  writeFileSync(join(directory, 'entry.ts'), entry)
  const outDir = join(directory, 'dist')
  await build({
    root: directory,
    configFile: false,
    logLevel: 'error',
    plugins: [vue(), ...(target === 'svelte' ? [svelte({ configFile: false, compilerOptions: { dev: true } })] : []), ...(target === 'jq79' ? [jq79()] : [])],
    resolve: { conditions: ['onesight-inline', 'module', 'browser', 'import', 'default'] },
    // Development builds, so that the frameworks report their warnings.
    mode: 'development',
    define: { 'process.env.NODE_ENV': '"development"' },
    build: {
      outDir, minify: false, cssCodeSplit: false,
      lib: { entry: 'entry.ts', formats: ['iife'], name: 'parity', fileName: () => 'page.js' },
    },
  })
  const css = readdirSync(outDir).filter((file) => file.endsWith('.css'))
  return {
    script: readFileSync(join(outDir, 'page.js'), 'utf8'),
    style: css.map((file) => readFileSync(join(outDir, file), 'utf8')).join('\n'),
  }
}

/** Builds one page with every case, and gives the HTML of each when it is mounted. */
export async function buildAstro(files: Readonly<Record<string, string>>, cases: readonly Case[]): Promise<Page> {
  const directory = writeFiles('astro', Object.fromEntries(Object.entries(files).map(([path, text]) => [`src/${path}`, text])))
  mkdirSync(join(directory, 'src/pages'), { recursive: true })
  const key = ({ title }: Case): string => encodeURIComponent(title)
  writeFileSync(join(directory, 'src/pages/index.astro'), `---
import '../tokens.css'
${cases.map(({ wrapper }) => `import ${pascalCase(wrapper)} from '../${wrapper}/${wrapper}.astro'`).join('\n')}
const cases = ${JSON.stringify(cases.map(({ props }) => props))}
---
<html><head></head><body>${cases.map((item, index) =>
    `<Fragment set:html="<!--case ${key(item)}-->" /><${pascalCase(item.wrapper)} {...cases[${index}]} /><Fragment set:html="<!--end-->" />`).join('')}</body></html>`)
  const { build: buildSite } = await import('astro')
  await buildSite({
    root: directory, configFile: false, logLevel: 'error', build: { inlineStylesheets: 'never' }, devToolbar: { enabled: false },
    // Another package brings an older `cookie`, which the built page would find first.
    vite: { resolve: { noExternal: ['cookie'] } },
  } as Parameters<typeof buildSite>[0])
  const html = readFileSync(join(directory, 'dist/index.html'), 'utf8')
  const found = Object.fromEntries([...html.matchAll(/<!--case (.*?)-->([^]*?)<!--end-->/g)].map(([, title, code]) => [title, code]))
  const byWrapper = Object.fromEntries(cases.map((item) => [item.wrapper, found[key(item)] ?? '']))
  const assets = join(directory, 'dist/_astro')
  return {
    script: `const cases = ${JSON.stringify(byWrapper).replace(/</g, '\\u003c')}
window.mount = (name, props, element) => { element.innerHTML = cases[name] }`,
    style: readdirSync(assets).filter((file) => file.endsWith('.css')).map((file) => readFileSync(join(assets, file), 'utf8')).join('\n'),
  }
}

export function previewEntry(project: ProjectSource): string {
  return `
import { compileProject } from '@onesight/core'
import { renderComponent, renderStyles } from '@onesight/render'
const result = compileProject(${JSON.stringify(project)})
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
const style = document.createElement('style')
style.textContent = renderStyles(result.project)
document.head.append(style)
window.mount = (name, props, element, log, slots) => {
  element.replaceChildren(renderComponent(result.project, name, { props, slots, onEvent: (event, value) => log(event, value) }, document))
}`
}

export function vueEntry(cases: readonly Case[]): string {
  return `
import { createApp, h, nextTick } from 'vue'
import './tokens.css'
${cases.map(({ wrapper }) => `import ${pascalCase(wrapper)} from './${wrapper}/${wrapper}.vue'`).join('\n')}
const components = { ${cases.map(({ wrapper }) => `'${wrapper}': ${pascalCase(wrapper)}`).join(', ')} }
let app
window.mount = async (name, props, element, log) => {
  app?.unmount()
  const listeners = Object.fromEntries(components[name].emits?.map((event) => ['on' + event[0].toUpperCase() + event.slice(1), (value) => log(event, value)]) ?? [])
  app = createApp({ render: () => h(components[name], { ...props, ...listeners }) })
  app.mount(element)
  await nextTick()
}`
}

export function reactEntry(cases: readonly Case[], events: Readonly<Record<string, readonly string[]>>): string {
  return `
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import './tokens.css'
${cases.map(({ wrapper }) => `import { ${pascalCase(wrapper)} } from './${wrapper}/${wrapper}'`).join('\n')}
const components: any = { ${cases.map(({ wrapper }) => `'${wrapper}': ${pascalCase(wrapper)}`).join(', ')} }
const events: any = ${JSON.stringify(events)}
let root: any
;(window as any).mount = (name: string, props: any, element: Element, log: any) => {
  root?.unmount()
  const listeners = Object.fromEntries(events[name].map((event: string) => ['on' + event[0]!.toUpperCase() + event.slice(1), (value: unknown) => log(event, value)]))
  root = createRoot(element)
  flushSync(() => root.render(createElement(components[name], { ...props, ...listeners })))
}`
}

export function svelteEntry(cases: readonly Case[], events: Readonly<Record<string, readonly string[]>>): string {
  return `
import { flushSync, mount, unmount } from 'svelte'
import './tokens.css'
${cases.map(({ wrapper }) => `import ${pascalCase(wrapper)} from './${wrapper}/${wrapper}.svelte'`).join('\n')}
const components = { ${cases.map(({ wrapper }) => `'${wrapper}': ${pascalCase(wrapper)}`).join(', ')} }
const events = ${JSON.stringify(events)}
let app
window.mount = (name, props, element, log) => {
  if (app) unmount(app)
  const listeners = Object.fromEntries(events[name].map((event) => ['on' + event[0].toUpperCase() + event.slice(1), (value) => log(event, value)]))
  app = mount(components[name], { target: element, props: { ...props, ...listeners } })
  flushSync()
}`
}

export function jq79Entry(cases: readonly Case[], events: Readonly<Record<string, readonly string[]>>): string {
  return `
import './tokens.css'
${cases.map(({ wrapper }) => `import ${pascalCase(wrapper)} from './${wrapper}/${wrapper}.html'`).join('\n')}
const components = { ${cases.map(({ wrapper }) => `'${wrapper}': ${pascalCase(wrapper)}`).join(', ')} }
const events = ${JSON.stringify(events)}
const kebab = (name) => name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase())
let app
window.mount = async (name, props, element, log) => {
  app?.destroy()
  element.replaceChildren()
  app = components[name].clone?.() ?? components[name]
  for (const event of events[name]) app.on(kebab(event), (_, value) => log(event, value))
  app.mount(element, props)
  await new Promise((resolve) => setTimeout(resolve, 20))
}`
}
