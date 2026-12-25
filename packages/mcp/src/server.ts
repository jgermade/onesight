import { join, relative } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ComponentSource, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import {
  compileProject, nodeAt, outline, parse, positionAt, printNodePath, printProp, printType, projectFiles, readFixtures, resolveFixture,
  serialize, validateProject,
} from '@onesight/core'
import { z } from 'zod'
import { checkAccessibility, takeScreenshots } from './browser.js'
import { loadContent } from './content.js'
import { EXPORTERS } from './exports.js'
import { loadLayers, loadProject, saveFiles } from './files.js'
import { describeFindings } from './findings.js'
import { INSTRUCTIONS } from './instructions.js'
import type { Shot } from './page.js'
import { operationSchema } from './schema.js'
import type { Selection } from './selection.js'
import { SETTINGS } from './settings.js'
import type { Site } from './site.js'
import { loadSite } from './site.js'
import { applyChange, applyText, applyValues, queueOf, revisionOf } from './workspace.js'

const TARGETS = Object.keys(EXPORTERS) as (keyof typeof EXPORTERS)[]
const MAX_SHOTS = 8
/** How long the editor may take to follow a change, in milliseconds. */
const EDITOR_DELAY = 2000
export const PAGE_SCRIPTS = fileURLToPath(new URL('../dist/', import.meta.url))

const NO_CONTENT = `The project has no texts of a site: there is no "content" in ${SETTINGS}.`
const languageSchema = z.string().optional().describe('Of the texts of the site. The first one if omitted.')

export interface ServerOptions {
  /** Where `export` writes. Without it, `export` returns the code. */
  readonly output?: string | undefined
  /** Directory of the scripts for the browser, if it is not the `dist` of this package. */
  readonly scripts?: string | undefined
  /** What the user has selected in the editor. Without an editor, there is no `get_selection`. */
  readonly selection?: (() => Selection | undefined) | undefined
}

/** A server over one components directory. Files are read on every call: they may change outside. */
export function createServer(directory: string, { output, scripts = PAGE_SCRIPTS, selection }: ServerOptions = {}): McpServer {
  const server = new McpServer({ name: 'onesight', version: '0.0.0' }, { instructions: INSTRUCTIONS })
  const run = queueOf(directory)

  server.registerTool('list_components', {
    title: 'List components',
    description: 'List the components with their props, slots and events, plus the shared types, the design tokens and what the site gives.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => run(async () => {
    const { project, own, brand } = await loadLayers(directory)
    const { signatures, diagnostics } = validateProject(project)
    const site = await loadSite(directory)
    const components = Object.keys(project.components).map((name) => {
      const signature = signatures.get(name)
      if (!signature) return `${name}\n  has errors; see read_component`
      const events = [...signature.events].map(([event, value]) => `${event}(${value ? printType(value.type) : ''})`)
      return [
        name,
        `  props: ${[...signature.props.values()].map(printProp).join('; ') || 'none'}`,
        `  slots: ${[...signature.slots].join(', ') || 'none'}`,
        `  events: ${events.join(', ') || 'none'}`,
      ].join('\n')
    })
    return text([
      section('components', components.join('\n') || 'none yet'),
      ...(brand ? [section('brand', `${brand.name}. A change in these components, or in its values, is for all of its projects: ${Object.keys(brand.components).filter((name) => !Object.hasOwn(own.components, name)).join(', ') || 'no components yet'}`)] : []),
      section('types.ts', project.types),
      section('tokens.css', project.tokens),
      ...describeSite(site),
      ...describeContent(project),
      ...problems(project, diagnostics),
    ])
  }))

  server.registerTool('read_component', {
    title: 'Read a component',
    description: 'Read the source of a component, the path of each node and its revision, which apply_ops needs.',
    inputSchema: { component: z.string().describe('Name, such as "user-list".') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ component }) => run(async () => {
    const project = await loadProject(directory)
    if (!Object.hasOwn(project.components, component)) return failure(unknownComponent(project, component))
    const { diagnostics } = validateProject(project)
    const own = diagnostics.filter(({ file }) => file.startsWith(`${component}/`))
    return text([...describe(component, project.components[component]!), ...problems(project, own)])
  }))

  if (selection) registerSelection(server, directory, selection)

  server.registerTool('apply_ops', {
    title: 'Change a component',
    description:
      'Create or change one component with a list of operations, applied in order. Paths refer to the document as the ' +
      'previous operations left it. Either all are saved or, if one fails or leaves an error, none is.',
    inputSchema: {
      component: z.string().describe('Name. With "create", the name of the new component.'),
      revision: z.string().optional().describe('From read_component or the last apply_ops. Omit it only with "create".'),
      ops: z.array(operationSchema).min(1),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, ({ component, revision, ops }) => run(async () => {
    const change = await applyChange(directory, component, revision, ops)
    if (!change.ok) {
      const { reason, project, message, introduced = [] } = change
      if (reason === 'conflict') return failure(`${message} Nothing was saved. Call read_component and check the paths.`)
      if (reason === 'missing') return failure(`${unknownComponent(project, component)} To create it, start with "create".`)
      return failure([`${message} Nothing was saved.`, ...problems(project, introduced)].join('\n\n'))
    }
    const { project, files } = change
    return text([
      files.length > 0 ? `Saved: ${files.join(', ')}` : 'The operations changed nothing.',
      ...describe(component, project.components[component]!),
    ])
  }))

  server.registerTool('read_content', {
    title: 'Read texts of the site',
    description: 'Read a file with texts of the site, in one language. list_components names the files.',
    inputSchema: { file: z.string(), language: z.string() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ file, language }) => run(async () => {
    const { data, files } = await loadContent(directory)
    const found = files[language]?.get(file)
    if (found) return text([section(`${language}/${file}`, found.text)])
    return failure(data ? `There is no "${file}" in "${language}". Call list_components to see the files.` : NO_CONTENT)
  }))

  server.registerTool('set_content', {
    title: 'Change a text of the site',
    description:
      'Change one value in a file with texts of the site, in one language, and nothing else in it. The other languages ' +
      'stay as they are: say so to the user, or change them too.',
    inputSchema: {
      file: z.string(),
      language: z.string(),
      key: z.string().describe('Such as "buttons.contact" or "facts.0.label".'),
      before: z.union([z.string(), z.number(), z.boolean()]).describe('The value it has now.'),
      value: z.union([z.string(), z.number(), z.boolean()]),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, ({ file, language, key, before, value }) => run(async () => {
    const change = await applyText(directory, file, { file, language, key: key.split('.'), before, value })
    if (change.ok) return text([change.files.length > 0 ? `Saved: ${change.files.join(', ')}` : 'It already had that value.'])
    return failure([`${change.message} Nothing was saved.`, ...problems(change.project, change.introduced ?? [])].join('\n\n'))
  }))

  server.registerTool('set_values', {
    title: 'Change the values of the design system',
    description:
      'Create, change or remove custom properties of the whole document, such as --color-accent or --space-2: all or ' +
      'none. list_components gives the ones there are. Every component that uses one changes with it. One in use ' +
      'cannot be removed.',
    inputSchema: {
      values: z.array(z.object({
        name: z.string().describe('Such as "--color-accent".'),
        before: z.string().nullable().describe('The value it has now, or null for a new one.'),
        value: z.string().nullable().describe('CSS, or null to remove it.'),
        here: z.boolean().optional().describe('Only for this project, if the value is of a brand that other projects share.'),
      })).min(1).max(100),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, ({ values }) => run(async () => {
    const change = await applyValues(directory, (await loadSite(directory)).sources, values)
    if (change.ok) return text([change.files.length > 0 ? `Saved: ${change.files.join(', ')}` : 'They already had those values.'])
    return failure(`${change.message} Nothing was saved.`)
  }))

  server.registerTool('screenshot', {
    title: 'See a component',
    description: 'Render a component with its fixtures and return one image per case. Use it to check a design.',
    inputSchema: {
      component: z.string(),
      fixtures: z.array(z.string()).optional().describe(`Cases to show. If omitted, all of them, up to ${MAX_SHOTS}.`),
      width: z.number().int().min(100).max(2000).optional().describe('Viewport width in pixels. 800 if omitted.'),
      language: languageSchema,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ component, fixtures, width = 800, language }) => run(async () => {
    const project = await loadProject(directory)
    const examples = examplesOf(project, component, fixtures, language)
    if ('problem' in examples) return failure(examples.problem)
    const { names, shots } = examples
    const site = await loadSite(directory)
    const images = await takeScreenshots(project, site, shots.slice(0, MAX_SHOTS), width, scripts)
    const content = images.flatMap(({ png, blocked, isCut }, index): CallToolResult['content'] => {
      const notes = [
        `${names[index]}:`,
        ...(isCut ? ['The image is cut: the component is too large.'] : []),
        ...(blocked.length > 0 ? [`Not loaded, not in the project and screenshots have no network: ${blocked.join(', ')}`] : []),
      ]
      return [{ type: 'text', text: notes.join(' ') }, { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }]
    })
    const rest = names.slice(MAX_SHOTS)
    if (rest.length > 0) content.push({ type: 'text', text: `Not shown: ${rest.join(', ')}.` })
    if (site.problems.length > 0) content.push({ type: 'text', text: section(`problems in ${SETTINGS}`, site.problems.join('\n')) })
    return { content }
  }))

  server.registerTool('check_accessibility', {
    title: 'Check accessibility',
    description:
      'Check a component against WCAG 2.2 with all its fixtures, or some. Gives the node of each problem. ' +
      'Automatic checks find only part of the problems: hover and focus styles, for example, are not checked.',
    inputSchema: {
      component: z.string(),
      fixtures: z.array(z.string()).optional().describe('Cases to check. All of them if omitted.'),
      level: z.enum(['A', 'AA', 'AAA']).optional().describe('AA if omitted.'),
      width: z.number().int().min(100).max(2000).optional().describe('Viewport width in pixels. 800 if omitted.'),
      language: languageSchema,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ component, fixtures, level = 'AA', width = 800, language }) => run(async () => {
    const project = await loadProject(directory)
    const examples = examplesOf(project, component, fixtures, language)
    if ('problem' in examples) return failure(examples.problem)
    const { names, shots } = examples
    const findings = await checkAccessibility(project, await loadSite(directory), shots, width, level, scripts)
    return text(describeFindings(component, findings.map((list, index) => ({ fixture: names[index]!, findings: list })), level))
  }))

  server.registerTool('export', {
    title: 'Export to a framework',
    description: output === undefined
      ? 'Return the code of a component for Vue, React, Svelte, jq79 or Astro. Never edit exported code by hand.'
      : 'Write all components as Vue, React, Svelte, jq79 or Astro code to the output directory. Never edit exported code by hand.',
    inputSchema: {
      target: z.enum(TARGETS),
      ...(output === undefined && { component: z.string() }),
    },
    annotations: { readOnlyHint: output === undefined, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ target, component }: { target: keyof typeof EXPORTERS; component?: string | undefined }) => run(async () => {
    const project = await loadProject(directory)
    if (component !== undefined && !Object.hasOwn(project.components, component)) {
      return failure(unknownComponent(project, component))
    }
    const compiled = compileProject(project)
    if (!compiled.ok) return failure(problems(project, compiled.diagnostics).join('\n\n'))
    const { files, warnings } = EXPORTERS[target](compiled.project)
    if (output === undefined) {
      const own = Object.entries(files).filter(([file]) => file.startsWith(`${component}/`))
      const ownWarnings = warnings.filter((warning) => warning.startsWith(`${component}: `))
      return text([...own.map(([file, code]) => section(file, code)), ...listWarnings(ownWarnings)])
    }
    const changed = await saveFiles(join(output, target), files)
    return text([
      `Exported ${compiled.project.components.size} components to ${join(output, target)}.`,
      changed.length > 0 ? `Changed: ${changed.join(', ')}` : 'Nothing had changed.',
      ...listWarnings(warnings),
    ])
  }))

  return server
}

function registerSelection(server: McpServer, directory: string, selection: () => Selection | undefined): void {
  server.registerTool('get_selection', {
    title: 'See what the user selected',
    description:
      'Get the component that the user has open in the editor and the node they have selected, with its path, plus what ' +
      'read_component returns. Call it when they refer to something without naming it, such as "this" or "the selected ' +
      'one". Call it again each time: they may have selected something else.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    const deadline = Date.now() + EDITOR_DELAY
    for (;;) {
      // Not waiting inside the queue: the editor needs it to follow a change.
      const answer = await queueOf(directory)(async () => {
        const current = selection()
        if (!current) return failure('The editor is not open in any window. Ask the user to open it, or what they refer to.')
        const project = await loadProject(directory)
        const source = Object.hasOwn(project.components, current.component) ? project.components[current.component] : undefined
        if (source && revisionOf(source) === current.revision) return text(describeSelection(current, source))
        if (Date.now() < deadline) return undefined
        if (!source) return failure(unknownComponent(project, current.component))
        return failure(`The user has ${current.component} open, but the editor does not show its last version yet. Try again.`)
      })
      if (answer) return answer
      await wait(50)
    }
  })
}

function describeSelection({ component, node, fixture, language, width }: Selection, source: ComponentSource): string[] {
  const view = `The user has ${component} open, with the example "${fixture}"${language ? ` in "${language}"` : ''}${width === null ? '' : ` at ${width} pixels`}.`
  if (!node) return [`${view} No node is selected.`, ...describe(component, source)]
  // With the same revision, the path is that of the document that the editor has.
  const root = parse(source.html).find((item) => item.type === 'element')!
  return [
    `${view} The selected node is ${printNodePath(node)}:`,
    section('selected', serialize([nodeAt(root, node)])),
    ...describe(component, source),
  ]
}

/** The fixtures of a component, ready to show, or why there are none. */
export function examplesOf(
  project: ProjectSource, component: string, wanted: readonly string[] | undefined, language: string | undefined,
): { names: readonly string[]; shots: readonly Shot[] } | { problem: string } {
  if (!Object.hasOwn(project.components, component)) return { problem: unknownComponent(project, component) }
  const compiled = compileProject(project)
  if (!compiled.ok) return { problem: problems(project, compiled.diagnostics).join('\n\n') }
  const languages = project.content?.languages ?? []
  if (language !== undefined && !languages.includes(language)) {
    return { problem: languages.length > 0 ? `There is no language "${language}". There are: ${languages.join(', ')}.` : NO_CONTENT }
  }
  const cases = readFixtures(project, component)
  const unknown = wanted?.find((name) => !Object.hasOwn(cases, name))
  if (unknown !== undefined) {
    return { problem: `There is no fixture "${unknown}". There are: ${Object.keys(cases).join(', ')}.` }
  }
  const names = wanted?.length ? wanted : Object.keys(cases)
  return {
    names,
    shots: names.map((name) => {
      const { props, slots = {} } = resolveFixture(project, cases[name]!, language)
      return { component, props, slots }
    }),
  }
}

function listWarnings(warnings: readonly string[]): string[] {
  return warnings.length > 0 ? [section('warnings', warnings.join('\n'))] : []
}

function describe(name: string, source: ComponentSource): string[] {
  return [
    `revision: ${revisionOf(source)}`,
    section(`${name}.html`, source.html),
    section('nodes', outlineOf(source.html)),
    section(`${name}.css`, source.css),
    section(`${name}.fixtures.json`, source.fixtures),
  ]
}

function outlineOf(html: string): string {
  try {
    parse(html)
    return outline(html)
  } catch (error) {
    return `not available: ${(error as Error).message}`
  }
}

function problems(project: ProjectSource, diagnostics: readonly ProjectDiagnostic[]): string[] {
  if (diagnostics.length === 0) return []
  const files = projectFiles(project)
  const lines = diagnostics.map(({ file, code, message, span }) => {
    const source = files.get(file)
    if (!span || source === undefined) return `${file}: ${message} [${code}]`
    const { line, column } = positionAt(source, span.start)
    return `${file}:${line}:${column}: ${message} [${code}]`
  })
  return [section('errors', lines.join('\n'))]
}

/** Not the styles themselves: the ones of a real site are long, and mostly fonts. */
function describeSite({ styles, publicDirectory, problems, root }: Site): string[] {
  const properties = new Map<string, string>()
  for (const [, name, value] of styles.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
    if (!properties.has(name!)) properties.set(name!, value!.trim())
  }
  return [
    ...(properties.size > 0
      ? [section('custom properties of the site', [...properties].map(([name, value]) => `${name}: ${value};`).join('\n'))] : []),
    ...(publicDirectory ? [section('files of the site', `The site serves ${relative(root, publicDirectory) || '.'} at "/": <img src="/…">.`)] : []),
    ...(problems.length > 0 ? [section(`problems in ${SETTINGS}`, problems.join('\n'))] : []),
  ]
}

function describeContent({ content }: ProjectSource): string[] {
  if (!content) return []
  const files = new Set(Object.values(content.files).flatMap((names) => Object.keys(names)))
  return [section('texts of the site', [
    `Languages: ${content.languages.join(', ')}`, `Files, in each language: ${[...files].sort().join(', ')}`,
  ].join('\n'))]
}

function unknownComponent(project: ProjectSource, name: string): string {
  return `There is no component "${name}". There are: ${Object.keys(project.components).join(', ') || 'none'}.`
}

function section(title: string, content: string): string {
  return `--- ${title} ---\n${content.trimEnd()}`
}

function text(parts: readonly string[]): CallToolResult {
  return { content: [{ type: 'text', text: parts.join('\n\n') }] }
}

function failure(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}
