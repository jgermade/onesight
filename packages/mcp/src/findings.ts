import { printNodePath } from '@onesight/core'
import type { Finding } from './check-page.js'

/** One paragraph per problem, however many examples and copies of the node have it. */
export function describeFindings(
  component: string,
  results: readonly { readonly fixture: string; readonly findings: readonly Finding[] }[], level: string,
): string[] {
  const problems = new Map<string, { finding: Finding; fixtures: Set<string> }>()
  for (const { fixture, findings } of results) {
    for (const finding of findings) {
      const key = JSON.stringify([finding.outcome, finding.rule, finding.node, finding.writer === component || finding.html])
      const problem = problems.get(key) ?? { finding, fixtures: new Set() }
      problem.fixtures.add(fixture)
      problems.set(key, problem)
    }
  }
  const checked = `Checked with WCAG 2.2 ${level}: ${results.map(({ fixture }) => fixture).join(', ')}.`
  if (problems.size === 0) return [`${checked} No problems found.`]

  const list = [...problems.values()].sort((a, b) => Number(b.finding.outcome === 'violation') - Number(a.finding.outcome === 'violation'))
  const where = (writer: string | undefined): string => {
    if (writer === component) return ''
    return writer ? `, written by ${writer}: fix it there` : ', in the slot content of the example'
  }
  return [checked, ...list.map(({ finding, fixtures }) => {
    const { outcome, impact, rule, help, wcag, node, writer, html, message } = finding
    return [
      `${outcome === 'violation' ? `Problem${impact ? ` (${impact})` : ''}` : 'To review by a person'}: ${help} ` +
        `[${rule}${wcag.length > 0 ? `, WCAG ${wcag.join(', ')}` : ''}]`,
      `  node ${printNodePath(node)}${where(writer)}: ${html}`,
      `  in: ${[...fixtures].join(', ')}`,
      ...(message ? [`  ${message.trim().replace(/\s*\n\s*/g, ' ')}`] : []),
    ].join('\n')
  })]
}
