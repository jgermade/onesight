/* The code of a state, which runs in the browser and is kept with the design. */

import type { CompiledProject } from '@onesight/core'
import { settingsOf, stateOf } from './apps'

/** How it can begin: with a place for each event that the design does nothing with. */
export function firstCode(project: CompiledProject, view: string): string {
  const { on = {} } = settingsOf(project, view)
  const events = [...project.components.get(view)?.events ?? []].filter(([name]) => !Object.hasOwn(on, name))
  const handlers = events.map(([name, value]) => `  ${name}: async (${value ? 'value, ' : ''}{ form, state, set, language }) => {\n    \n  },\n`)
  return `import type { Handlers } from './${stateOf(view)}.types'\n\nexport const on: Handlers = {\n${handlers.join('')}}\n`
}

export interface CodeField { dispose(): void }

/**
 * Puts the editor of VS Code over a field, which keeps the text. It is large, so it is only asked for here. On a touch screen it does not work well,
 * and without it the field is enough.
 */
export async function improveField(field: HTMLTextAreaElement, view: string): Promise<CodeField | undefined> {
  if (matchMedia('(pointer: coarse)').matches) return undefined
  const types = fetch(`api/types?view=${encodeURIComponent(stateOf(view))}`).then((response) => (response.ok ? response.json() as Promise<Record<string, string>> : {}))
  const [{ codeField }, known] = await Promise.all([import('./monaco'), types.catch(() => ({}))])
  return field.isConnected ? codeField(field, stateOf(view), known) : undefined
}
