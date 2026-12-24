import { existsSync, readFileSync, readdirSync } from 'node:fs'
import type { ComponentSource, ProjectSource } from '../src/index.js'

const root = new URL('../../../examples/', import.meta.url)
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8')

export function loadExamples(): ProjectSource {
  const components: Record<string, ComponentSource> = {}
  for (const name of readdirSync(root)) {
    if (!existsSync(new URL(`${name}/${name}.html`, root))) continue
    components[name] = { html: read(`${name}/${name}.html`), css: read(`${name}/${name}.css`), fixtures: read(`${name}/${name}.fixtures.json`) }
  }
  return { types: read('types.ts'), tokens: read('tokens.css'), components }
}
