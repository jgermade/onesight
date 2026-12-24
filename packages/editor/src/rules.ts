import type { Node, StyleRule } from '@onesight/core'
import { styleRules, widthLimit } from '@onesight/core'
import { classesOf } from './tree'

/** A rule that exists, or one that a change would create. */
export type Target = Pick<StyleRule, 'selector' | 'media'>

export const keyOf = ({ selector, media }: Target): string => (media === undefined ? selector : `${selector}${DIVIDER}${media}`)

const DIVIDER = '  @media '
function targetOf(key: string): Target {
  const [selector, media] = key.split(DIVIDER)
  return { selector: selector!, ...(media !== undefined && { media }) }
}

/** The query for what is changed at a width: a step that the component already has, or a usual one. */
export function queryFor(css: string, width: number): string {
  const [usual, widest] = width < 768 ? [767, 767] : [1023, 1199]
  const queries = styleRules(css).flatMap(({ media }) => {
    if (media === undefined) return []
    const from = /^\(\s*(?:min-width\s*:|width\s*>=)\s*(\d+)px\s*\)$/.exec(media.trim())?.[1]
    const limit = from === undefined ? widthLimit(media) : Number(from) - 1
    return limit !== undefined && limit >= width && limit <= widest ? [{ limit, media: from === undefined ? media : `(max-width: ${limit}px)` }] : []
  })
  return queries.reduce<(typeof queries)[number] | undefined>((best, query) => (best && best.limit >= query.limit ? best : query), undefined)?.media
    ?? `(max-width: ${usual}px)`
}

/** Selector for a first rule of its own. */
export function ownSelector(node: Node & { type: 'element' }, root: Node | undefined): string {
  const own = classesOf(node)[0]
  if (own) return `.${own}`
  const rootClass = classesOf(root)[0]
  return node === root || !rootClass ? node.name : `.${rootClass} ${node.name}`
}

/** How strong a selector is. Close enough for the selectors of one component. */
function weightOf(selector: string): number {
  const text = selector.replace(/:where\([^)]*\)/g, '')
  const count = (pattern: RegExp): number => text.match(pattern)?.length ?? 0
  const tags = count(/(?:^|[\s>+~(])[a-z][\w-]*|::[\w-]+/gi)
  return count(/#[\w-]+/g) * 10_000 + count(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:|not|is|has|where)[\w-]+/g) * 100 + tags
}

/** The rules that apply to an element now, from the weakest to the one that wins. */
export function activeRules(css: string, element: Element): StyleRule[] {
  const view = element.ownerDocument.defaultView!
  const isActive = ({ selector, media }: StyleRule): boolean => {
    try {
      return element.matches(selector) && (media === undefined || view.matchMedia(media).matches)
    } catch {
      return false
    }
  }
  // The sort is stable: of two equal ones, the last wins.
  return styleRules(css).filter(isActive).sort((a, b) => weightOf(a.selector) - weightOf(b.selector))
}

/** Names for the first class of an element. */
const CLASS_NAMES: Readonly<Record<string, string>> = {
  div: 'box', p: 'text', h1: 'title', h2: 'title', h3: 'title', a: 'link', img: 'image', ul: 'list', ol: 'list', li: 'item',
}

/** A class that nothing else in the component has. */
export function freeClass(name: string, html: string, css: string): string {
  const base = CLASS_NAMES[name] ?? name
  const used = new Set([...css.matchAll(/\.([\w-]+)/g)].map(([, found]) => found))
  for (const [, names] of html.matchAll(/\sclass="([^"]*)"/g)) names!.split(/\s+/).forEach((found) => used.add(found))
  let free = base
  for (let number = 2; used.has(free); number++) free = `${base}-${number}`
  return free
}

/** What a value is changed on, and the rule that the user chose for it in the panel. */
export interface Styled {
  readonly css: string
  readonly element: Element
  readonly node: Node & { type: 'element' }
  readonly root: Node | undefined
  readonly rule: string | undefined
  /** Query for the changes, if they are not for every width. */
  readonly media: string | undefined
}

/** Where to write a value: in the rule that gives it now, unless the user chose another. */
export function ruleGiving(
  { css, element, node, root, rule: wanted, media }: Styled, gives: (declarations: StyleRule['declarations']) => boolean,
): { readonly target: Target; readonly declarations: StyleRule['declarations'] } {
  const rules = activeRules(css, element)
  const plain = rules.findLast(({ selector, media }) => media === undefined && !/[[:]/.test(selector))
  // Chosen, but it has no declarations yet.
  if (wanted !== undefined && !styleRules(css).some((candidate) => keyOf(candidate) === wanted) && element.matches(targetOf(wanted).selector)) {
    return { target: targetOf(wanted), declarations: new Map() }
  }
  const chosen = rules.find((candidate) => keyOf(candidate) === wanted)
  const rule = chosen ?? rules.findLast(({ declarations }) => gives(declarations)) ?? plain
  const isNarrow = rule?.media !== undefined && media !== undefined && (widthLimit(rule.media) ?? Infinity) <= (widthLimit(media) ?? 0)
  if (media !== undefined && !chosen && !isNarrow) {
    // The same selector, so that it wins over that rule at this width.
    const target = { selector: rule?.selector ?? ownSelector(node, root), media }
    return { target, declarations: rules.findLast((candidate) => keyOf(candidate) === keyOf(target))?.declarations ?? new Map() }
  }
  return { target: rule ?? { selector: ownSelector(node, root) }, declarations: rule?.declarations ?? new Map() }
}
