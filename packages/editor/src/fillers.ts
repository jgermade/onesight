import type { CompiledProject, ElementNode, NodePath, ProjectSource } from '@onesight/core'
import { getAttribute, indexedChildren } from '@onesight/core'
import { ELEMENTS, IMAGE, sentence } from './palette.js'
import { rootOf } from './tree.js'

/*
 * What an element or a component came with when it was inserted, and nobody has changed: "Heading", `href="#"`, or
 * the name of a prop as its text. It is found in the document and not remembered, so it also works with what was
 * inserted before. A text that is right can be the same ("Contact" in `contact`): it is something to look at.
 */

export interface Filler {
  readonly node: NodePath
  /** Component that writes it. */
  readonly writer: string
  readonly help: string
}

/** The text of each new element, by its tag: `h2` → `Heading`. A heading can be of another level by now. */
const TEXTS = new Map<string, readonly string[]>()
for (const { html } of ELEMENTS) {
  for (const [, tag, text] of html.matchAll(/<(\w+)[^>]*>([A-Z]\w*)/g)) {
    for (const name of tag === 'h2' ? ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] : [tag!]) TEXTS.set(name, [...TEXTS.get(name) ?? [], text!])
  }
}

/** `homeUrl` and `Home url` are the same. */
const plain = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()

const fixed = (element: ElementNode, name: string): string | undefined => {
  const value = getAttribute(element, name)?.value
  return value?.kind === 'static' ? value.value : undefined
}

function inElement(element: ElementNode): string[] {
  const texts = TEXTS.get(element.name) ?? []
  const text = element.children.find((child) => child.type === 'text' && texts.includes(child.value.trim()))
  // With something else in it, it can be part of a sentence.
  const isOnly = element.name === 'label' || element.children.every((child) => child === text || (child.type === 'text' && child.value.trim() === ''))
  return [
    ...text?.type === 'text' && isOnly ? [`"${text.value.trim()}" is the text of a new element.`] : [],
    ...element.name === 'a' && fixed(element, 'href') === '#' ? ['The link goes nowhere.'] : [],
    ...element.name === 'img' && fixed(element, 'src') === IMAGE ? ['The image is missing.'] : [],
  ]
}

function inInstance(element: ElementNode, project: CompiledProject): string[] {
  const content = element.children.filter((child) => child.type !== 'text' || child.value.trim() !== '')
  const only = content.length === 1 ? content[0] : undefined
  return [
    ...(project.components.get(element.name)?.props ?? []).flatMap(({ name, type }) => {
      const value = type.kind === 'string' ? fixed(element, name) : undefined
      if (value === undefined || value === '') return []
      return value === '#' ? [`"${name}" goes nowhere.`] : plain(value) === plain(name) ? [`"${name}" has only its name: "${value}".`] : []
    }),
    ...only?.type === 'text' && only.value.trim() === sentence(element.name) ? [`"${only.value.trim()}" is the text of a new ${element.name}.`] : [],
  ]
}

/** Each document is read once, as the texts that nothing changes are most of them. */
const read = new Map<string, { html: string; project: CompiledProject; found: readonly Filler[]; uses: readonly string[] }>()

function inDocument(source: ProjectSource, project: CompiledProject, writer: string): { found: readonly Filler[]; uses: readonly string[] } {
  const html = source.components[writer]?.html ?? ''
  const known = read.get(writer)
  if (known?.html === html && known.project === project) return known
  const found: Filler[] = []
  const uses = new Set<string>()
  const visit = (element: ElementNode, path: NodePath): void => {
    indexedChildren(element).forEach((node, index) => {
      if (node.type !== 'element') return
      const at = [...path, index]
      const isInstance = project.components.has(node.name)
      if (isInstance) uses.add(node.name)
      for (const help of isInstance ? inInstance(node, project) : inElement(node)) found.push({ node: at, writer, help })
      visit(node, at)
    })
  }
  const root = rootOf(html)
  if (root) visit(root, [])
  const result = { html, project, found, uses: [...uses] }
  read.set(writer, result)
  return result
}

/** The ones of a component and, after them, the ones of the components in it. */
export function fillersOf(source: ProjectSource, project: CompiledProject, component: string): Filler[] {
  const names = new Set([component])
  const all: Filler[] = []
  // A set also gives what is added while it is read.
  for (const name of names) {
    const { found, uses } = inDocument(source, project, name)
    all.push(...found)
    for (const other of uses) names.add(other)
  }
  return all
}
