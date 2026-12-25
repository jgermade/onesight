import type { Issue } from '@a11y-checker/sdk'
import { check as checkDocument } from '@a11y-checker/sdk'
import type { NodePath, ProjectSource } from '@onesight/core'
import { scopeAttribute } from '@onesight/core'
import type { Shot } from './page.js'
import { mount } from './page.js'

const SCOPE = scopeAttribute('')

export interface Finding {
  readonly rule: string
  readonly outcome: 'violation' | 'incomplete'
  readonly impact?: string
  readonly help: string
  readonly wcag: readonly string[]
  /** The node of the document, or the closest one around the element. */
  readonly node: NodePath
  /** Component that writes the element. None if it is static HTML of the example. */
  readonly writer?: string
  readonly html: string
  readonly message?: string
}

/** Shows a component and checks its accessibility. */
export async function check(source: ProjectSource, siteStyles: string, shot: Shot, level: 'A' | 'AA' | 'AAA'): Promise<Finding[]> {
  const origins = mount(source, siteStyles, shot)
  const { issues, errors } = await checkDocument({ wcag: { version: '2.2', level } })
  if (errors.length > 0) throw new Error(errors.map(({ message }) => message).join(' '))

  return issues.flatMap((issue: Issue) => issue.nodes.map(({ target, html, message }): Finding => {
    const element = document.querySelector(target[0]![0]!)
    let origin: Node | null = element
    while (origin && !origins.has(origin)) origin = origin.parentNode
    // Every element has the scope attribute of its component.
    const scope = element?.getAttributeNames().find((name) => name.startsWith(SCOPE))
    return {
      rule: issue.ruleId,
      outcome: issue.outcome === 'violation' ? 'violation' : 'incomplete',
      ...(issue.impact && { impact: issue.impact }),
      help: issue.help,
      wcag: issue.wcag,
      node: (origin && origins.get(origin)) ?? [],
      ...(scope && { writer: scope.slice(SCOPE.length) }),
      html: html.replace(/ data-c-[\w-]+=""/g, ''),
      ...(message && { message }),
    }
  }))
}
