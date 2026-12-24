import type { Node, StyleRule } from '@onesight/core'
import { styleRules } from '@onesight/core'
import { classesOf } from './tree'

/** A rule that exists, or one that a change would create. */
export type Target = Pick<StyleRule, 'selector' | 'media'>

export const keyOf = ({ selector, media }: Target): string => (media === undefined ? selector : `${selector}  @media ${media}`)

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
