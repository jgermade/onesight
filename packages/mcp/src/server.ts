import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ComponentSource, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import {
  compileProject, outline, parse, positionAt, printProp, printType, projectFiles, validateProject,
} from '@onesight/core'
import { exportReact } from '@onesight/export-react'
import { exportVue } from '@onesight/export-vue'
import { z } from 'zod'
import { checkAccessibility, takeScreenshots } from './browser.js'
import { loadProject, saveFiles } from './files.js'
import { describeFindings } from './findings.js'
import { INSTRUCTIONS } from './instructions.js'
import type { Shot } from './page.js'
import { operationSchema } from './schema.js'
import { applyChange, queueOf, revisionOf } from './workspace.js'

const MAX_SHOTS = 8
const PAGE_SCRIPTS = fileURLToPath(new URL('../dist/', import.meta.url))

export interface ServerOptions {
  /** Where `export` writes. Without it, `export` returns the code. */
  readonly output?: string | undefined
  /** Directory of the scripts for the browser, if it is not the `dist` of this package. */
  readonly scripts?: string | undefined
}

/** A server over one components directory. Files are read on every call: they may change outside. */
export function createServer(directory: string, { output, scripts = PAGE_SCRIPTS }: ServerOptions = {}): McpServer {
  const server = new McpServer({ name: 'onesight', version: '0.0.0' }, { instructions: INSTRUCTIONS })
  const run = queueOf(directory)

  server.registerTool('list_components', {
    title: 'List components',
    description: 'List the components with their props, slots and events, plus the shared types and design tokens.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => run(async () => {
    const project = await loadProject(directory)
    const { signatures, diagnostics } = validateProject(project)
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
      section('types.ts', project.types),
      section('tokens.css', project.tokens),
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

  server.registerTool('screenshot', {
    title: 'See a component',
    description: 'Render a component with its fixtures and return one image per case. Use it to check a design.',
    inputSchema: {
      component: z.string(),
      fixtures: z.array(z.string()).optional().describe(`Cases to show. If omitted, all of them, up to ${MAX_SHOTS}.`),
      width: z.number().int().min(100).max(2000).optional().describe('Viewport width in pixels. 800 if omitted.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ component, fixtures, width = 800 }) => run(async () => {
    const project = await loadProject(directory)
    const examples = examplesOf(project, component, fixtures)
    if ('problem' in examples) return failure(examples.problem)
    const { names, shots } = examples
    const images = await takeScreenshots(project, shots.slice(0, MAX_SHOTS), width, scripts)
    const content = images.flatMap(({ png, blocked, isCut }, index): CallToolResult['content'] => {
      const notes = [
        `${names[index]}:`,
        ...(isCut ? ['The image is cut: the component is too large.'] : []),
        ...(blocked.length > 0 ? [`Not loaded, screenshots have no network: ${blocked.join(', ')}`] : []),
      ]
      return [{ type: 'text', text: notes.join(' ') }, { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }]
    })
    const rest = names.slice(MAX_SHOTS)
    if (rest.length > 0) content.push({ type: 'text', text: `Not shown: ${rest.join(', ')}.` })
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
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ component, fixtures, level = 'AA', width = 800 }) => run(async () => {
    const project = await loadProject(directory)
    const examples = examplesOf(project, component, fixtures)
    if ('problem' in examples) return failure(examples.problem)
    const { names, shots } = examples
    const findings = await checkAccessibility(project, shots, width, level, scripts)
    return text(describeFindings(component, findings.map((list, index) => ({ fixture: names[index]!, findings: list })), level))
  }))

  server.registerTool('export', {
    title: 'Export to a framework',
    description: output === undefined
      ? 'Return the code of a component for Vue or React. Never edit exported code by hand.'
      : 'Write all components as Vue or React code to the output directory. Never edit exported code by hand.',
    inputSchema: {
      target: z.enum(['vue', 'react']),
      ...(output === undefined && { component: z.string() }),
    },
    annotations: { readOnlyHint: output === undefined, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ target, component }: { target: 'vue' | 'react'; component?: string | undefined }) => run(async () => {
    const project = await loadProject(directory)
    if (component !== undefined && !Object.hasOwn(project.components, component)) {
      return failure(unknownComponent(project, component))
    }
    const compiled = compileProject(project)
    if (!compiled.ok) return failure(problems(project, compiled.diagnostics).join('\n\n'))
    const { files, warnings } = target === 'vue' ? exportVue(compiled.project) : exportReact(compiled.project)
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

/** The fixtures of a component, ready to show, or why there are none. */
function examplesOf(
  project: ProjectSource, component: string, wanted: readonly string[] | undefined,
): { names: readonly string[]; shots: readonly Shot[] } | { problem: string } {
  if (!Object.hasOwn(project.components, component)) return { problem: unknownComponent(project, component) }
  const compiled = compileProject(project)
  if (!compiled.ok) return { problem: problems(project, compiled.diagnostics).join('\n\n') }
  // Validation guarantees this shape.
  const cases = JSON.parse(project.components[component]!.fixtures) as Record<
    string, { props: Record<string, unknown>; slots?: Record<string, string> }
  >
  const unknown = wanted?.find((name) => !Object.hasOwn(cases, name))
  if (unknown !== undefined) {
    return { problem: `There is no fixture "${unknown}". There are: ${Object.keys(cases).join(', ')}.` }
  }
  const names = wanted?.length ? wanted : Object.keys(cases)
  return { names, shots: names.map((name) => ({ component, props: cases[name]!.props, slots: cases[name]!.slots ?? {} })) }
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
