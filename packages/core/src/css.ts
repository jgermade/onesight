import postcss from 'postcss'
import type { AtRule, ChildNode, Declaration, Root, Rule } from 'postcss'
import selectorParser from 'postcss-selector-parser'
import { FormatError } from './diagnostics.js'
import type { RichKind } from './rich-text.js'
import { RICH_TAGS } from './rich-text.js'

/** Attribute that marks the elements a component writes. */
export function scopeAttribute(component: string): string {
  return `data-c-${component}`
}

/** Throws `FormatError` when the CSS cannot be parsed. */
export function checkCss(css: string): void {
  try {
    parseCss(css).walkRules((rule) => {
      if (!isKeyframe(rule)) selectorParser().astSync(rule.selector)
    })
  } catch (error) {
    if (error instanceof postcss.CssSyntaxError) throw new FormatError('invalid-css', `${error.reason} (line ${error.line}).`)
    throw new FormatError('invalid-css', (error as Error).message)
  }
}

/**
 * Limits every rule to the elements that carry the scope attribute, and gives
 * `@keyframes` a name of their own. Only the last compound of a selector is marked,
 * as Vue does: `.list li` becomes `.list li[data-c-user-list]`.
 *
 * The tags of a rich text carry no attribute. A rule for one of them also reaches those
 * inside an element whose attribute says that it holds one, of the kinds in `rich`.
 */
export function scopeCss(css: string, component: string, rich: readonly RichKind[] = []): string {
  const attribute = scopeAttribute(component)
  const root = parseCss(css)
  const keyframes = new Set<string>()

  root.walkAtRules(/keyframes$/i, (rule) => {
    keyframes.add(rule.params)
    rule.params = `${rule.params}-${component}`
  })
  if (keyframes.size > 0) {
    root.walkDecls(/^(?:-webkit-)?animation(?:-name)?$/i, (declaration) => {
      declaration.value = declaration.value.replace(/[A-Za-z_-][\w-]*/g, (word) =>
        keyframes.has(word) ? `${word}-${component}` : word,
      )
    })
  }

  const scope = selectorParser((selectors) => {
    selectors.each((selector) => {
      const last = lastCompound(selector)
      // Pseudo-classes and pseudo-elements stay after the attribute.
      const anchor = last.filter((node) => node.type !== 'pseudo' && node.type !== 'comment').at(-1)
      const kinds = kindsFor(last, rich)
      const mark = kinds.length > 0
        ? selectorParser.pseudo({ value: `:is([${attribute}], ${insideOf(component, kinds)})` })
        : selectorParser.attribute({ attribute, value: undefined, raws: {} })
      if (anchor) {
        insertNextTo(selector, anchor, mark)
      } else {
        const first = last[0]!
        mark.spaces.before = first.spaces.before
        first.spaces.before = ''
        selector.insertBefore(first, mark)
      }
    })
  })
  root.walkRules((rule) => {
    if (!isKeyframe(rule)) rule.selector = scope.processSync(rule.selector)
  })
  return root.toString()
}

/**
 * For frameworks that scope the CSS on their own: each rule for a tag of a rich text gets
 * another selector for the ones inside it, in the form that `wrap` gives.
 */
export function extendToRichText(css: string, component: string, rich: readonly RichKind[], wrap: (selector: string) => string): string {
  const root = parseCss(css)
  root.walkRules((rule) => {
    if (isKeyframe(rule)) return
    const added: string[] = []
    selectorParser((selectors) => {
      selectors.each((selector) => {
        const last = lastCompound(selector)
        const kinds = kindsFor(last, rich)
        if (kinds.length === 0) return
        const copy = selector.clone() as selectorParser.Selector
        const anchor = lastCompound(copy).filter((node) => node.type !== 'pseudo' && node.type !== 'comment').at(-1)!
        insertNextTo(copy, anchor, selectorParser.pseudo({ value: `:is(${insideOf(component, kinds)})` }))
        added.push(wrap(copy.toString().trim()))
      })
    }).processSync(rule.selector)
    if (added.length > 0) rule.selector = [rule.selector, ...added].join(', ')
  })
  return root.toString()
}

/** Puts a mark right after a node. The spaces that the node had after it, as in `.a , .b`, go after the mark. */
function insertNextTo(selector: selectorParser.Selector, anchor: selectorParser.Node, mark: selectorParser.Attribute | selectorParser.Pseudo): void {
  mark.spaces.after = anchor.spaces.after
  anchor.spaces.after = ''
  selector.insertAfter(anchor, mark)
}

/** The kinds that may have the tag of a compound. */
function kindsFor(compound: readonly selectorParser.Node[], rich: readonly RichKind[]): RichKind[] {
  return rich.filter((kind) => compound.some((node) => node.type === 'tag' && RICH_TAGS[kind].has(node.value)))
}

function insideOf(component: string, kinds: readonly RichKind[]): string {
  return kinds.map((kind) => `[${scopeAttribute(component)}='${kind}'] *`).join(', ')
}

export interface StyleRule {
  readonly selector: string
  /** Query of the `@media` rule that contains it. */
  readonly media?: string
  readonly declarations: ReadonlyMap<string, string>
}

/** The rules that `setStyle` can change, in order. Of two equal ones, the last. */
export function styleRules(css: string): StyleRule[] {
  const rules = new Map<string, StyleRule>()
  const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim()
  const add = (rule: Rule, media?: string): void => {
    const selector = normalize(rule.selector)
    const declarations = new Map<string, string>()
    for (const node of rule.nodes) {
      if (node.type === 'decl') declarations.set(node.prop, node.value + (node.important ? ' !important' : ''))
    }
    const key = `${media ?? ''}\n${selector}`
    rules.delete(key)
    rules.set(key, { selector, ...(media !== undefined && { media }), declarations })
  }
  for (const node of parseCss(css).nodes) {
    if (node.type === 'rule') add(node)
    if (node.type !== 'atrule' || node.name !== 'media') continue
    for (const inner of node.nodes ?? []) if (inner.type === 'rule') add(inner, normalize(node.params))
  }
  return [...rules.values()]
}

/** Selectors that may match an element, judging by its tag and classes alone. */
export function selectorsMatching(css: string, tag: string, classes: readonly string[]): string[] {
  const found: string[] = []
  parseCss(css).walkRules((rule) => {
    if (isKeyframe(rule)) return
    selectorParser((selectors) => {
      selectors.each((selector) => {
        const matches = lastCompound(selector).every((node) => {
          if (node.type === 'tag') return node.value === tag
          return node.type === 'class' ? classes.includes(node.value) : node.type !== 'id'
        })
        if (matches) found.push(selector.toString().trim())
      })
    }).processSync(rule.selector)
  })
  return found
}

function lastCompound(selector: selectorParser.Selector): selectorParser.Node[] {
  const start = selector.nodes.findLastIndex((node) => node.type === 'combinator')
  return selector.nodes.slice(start + 1)
}

function parseCss(css: string): Root {
  return postcss.parse(css)
}

function isKeyframe(rule: Rule): boolean {
  return rule.parent?.type === 'atrule' && /keyframes$/i.test((rule.parent as AtRule).name)
}

export interface CssFile {
  /** What the addresses inside it are relative to, for the caller. */
  readonly path: string
  readonly css: string
}

export interface CssReader {
  /** The file that an `@import` names, or `undefined` if there is none. */
  readonly open: (address: string, from: string) => Promise<CssFile | undefined>
  /** The address to write instead of one in `url()`. */
  readonly address: (address: string, from: string) => string
  readonly onProblem: (message: string) => void
}

const REMOTE = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i
const URL_VALUE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]*))\s*\)/gi
const IMPORT = /^(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)?\s*(?:(layer)(?:\(([^)]*)\))?(?=\s|$))?\s*(?:supports\((.*?)\)(?=\s|$))?\s*(.*)$/is

/** Puts the content of each `@import` in its place, and rewrites the addresses of other files. */
export async function bundleCss(file: CssFile, reader: CssReader): Promise<string> {
  return (await bundle(file, reader, [])).toString()
}

async function bundle(file: CssFile, reader: CssReader, parents: readonly string[]): Promise<Root> {
  let root: Root
  try {
    root = parseCss(file.css)
  } catch (error) {
    const { reason, line } = error as { reason?: string; line?: number }
    reader.onProblem(`${file.path}: ${reason ?? (error as Error).message}${line === undefined ? '' : ` (line ${line})`}.`)
    return postcss.root()
  }
  root.walkAtRules('charset', (rule) => void rule.remove())
  root.walkDecls((node) => {
    node.value = node.value.replace(URL_VALUE, (whole, double?: string, single?: string, bare?: string) => {
      const address = double ?? single ?? bare ?? ''
      if (address === '' || /^[/#]/.test(address) || REMOTE.test(address)) return whole
      return `url(${JSON.stringify(reader.address(address, file.path))})`
    })
  })
  const seen = [...parents, file.path]
  for (const rule of root.nodes.filter((node): node is AtRule => node.type === 'atrule' && node.name.toLowerCase() === 'import')) {
    const [, double, single, bare, layer, layerName, supports, media] = IMPORT.exec(rule.params) ?? []
    const address = double ?? single ?? bare ?? ''
    const found = REMOTE.test(address) ? undefined : await reader.open(address, file.path)
    if (!found) {
      reader.onProblem(REMOTE.test(address)
        ? `${file.path}: "${address}" is not loaded, because it is on the network.`
        : `${file.path}: there is no file for @import "${address}".`)
      rule.remove()
      continue
    }
    let nodes = seen.includes(found.path) ? [] : (await bundle(found, reader, seen)).nodes
    const wrap = (name: string, params: string): void => {
      nodes = [postcss.atRule({ name, params, nodes })]
    }
    if (media) wrap('media', media)
    if (supports !== undefined) wrap('supports', /^\s*(?:\(|not\b)/.test(supports) ? supports : `(${supports})`)
    if (layer) wrap('layer', layerName ?? '')
    rule.replaceWith(nodes)
  }
  return root
}

/** The widest viewport, in pixels, of a query that only has an upper limit. */
export function widthLimit(media: string): number | undefined {
  const [, wide, sign, narrow] = /^\(\s*(?:max-width\s*:\s*([\d.]+)px|width\s*(<=?)\s*([\d.]+)px)\s*\)$/.exec(media.trim()) ?? []
  if (wide !== undefined) return Number(wide)
  return narrow === undefined ? undefined : Number(narrow) - (sign === '<' ? 1 : 0)
}

/** A custom property of the whole document: a color, a space, a font of the design system. */
export interface DesignValue {
  /** With its hyphens: `--color-accent`. */
  readonly name: string
  readonly value: string
}

const VALUE_NAME = /^--[A-Za-z_][\w-]*$/

/** Whether a rule gives values to the whole document, and not only to a theme or a width. */
function isForDocument(node: ChildNode): node is Rule {
  return node.type === 'rule' && node.selectors.some((selector) => selector === ':root' || selector === 'html')
}

/** The values that a stylesheet gives to the whole document, in order. Of two equal names, the last. */
export function designValues(css: string): DesignValue[] {
  const values = new Map<string, string>()
  for (const rule of parseCss(css).nodes.filter(isForDocument)) {
    for (const node of rule.nodes) if (node.type === 'decl' && node.prop.startsWith('--')) values.set(node.prop, node.value)
  }
  return [...values].map(([name, value]) => ({ name, value }))
}

/**
 * Gives a value to the whole document, or takes it away with `null`, and leaves the rest of the
 * text as it is. A new one goes after the others whose name starts the same. Throws `FormatError`.
 */
export function setDesignValue(css: string, name: string, value: string | null): string {
  if (!VALUE_NAME.test(name)) throw new FormatError('invalid-value-name', `"${name}" is not a name for a value: it starts with two hyphens and a letter, as --color-accent.`)
  const text = value?.trim()
  if (text === '') throw new FormatError('empty-value', `"${name}" needs a value.`)
  const root = parseCss(css)
  const rules = root.nodes.filter(isForDocument)
  const declarations = rules.flatMap((rule) => rule.nodes.filter((node): node is Declaration => node.type === 'decl' && node.prop.startsWith('--')))
  const own = declarations.filter(({ prop }) => prop === name)
  if (text === undefined) {
    for (const declaration of own) {
      const rule = declaration.parent as Rule
      declaration.remove()
      if (rule.nodes.length === 0) rule.remove()
    }
    return root.toString()
  }
  if (own.length > 0) {
    own.at(-1)!.value = text
  } else {
    const added = postcss.decl({ prop: name, value: text })
    const family = /^--[^-]+/.exec(name)![0]
    const near = declarations.findLast(({ prop }) => prop === family || prop.startsWith(`${family}-`)) ?? declarations.at(-1)
    if (near) near.after(added)
    else if (rules.length > 0) rules.at(-1)!.append(added)
    else return `${css}${css === '' || css.endsWith('\n') ? '' : '\n'}${css === '' ? '' : '\n'}:root {\n  ${name}: ${text};\n}\n`
    // Each one in its line, also after another one with a blank line before it.
    if (near) added.raws.before = near.raws.before?.replace(/^\s*\n(?=[^\n]*$)/, '\n') ?? '\n  '
  }
  const result = root.toString()
  if (designValuesOrNone(result).find((found) => found.name === name)?.value !== text) throw new FormatError('invalid-value', `"${text}" is not a value.`)
  return result
}

/** A value such as `red; }` breaks the text, or changes what the rest means. */
function designValuesOrNone(css: string): DesignValue[] {
  try {
    return designValues(css)
  } catch {
    return []
  }
}

/** How many times a stylesheet uses a custom property. */
export function countUses(css: string, name: string): number {
  return [...css.matchAll(/var\(\s*(--[\w-]+)/g)].filter(([, found]) => found === name).length
}
