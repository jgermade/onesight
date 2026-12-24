import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ComponentSource, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import {
  OperationError, applyOperations, compileProject, outline, parse, positionAt, printProp, printType, projectFiles, validateProject,
} from '@onesight/core'
import { exportReact } from '@onesight/export-react'
import { exportVue } from '@onesight/export-vue'
import { z } from 'zod'
import { loadProject, saveEdits, saveFiles } from './files.js'
import { INSTRUCTIONS } from './instructions.js'
import { operationSchema } from './schema.js'
import { PAGE_SCRIPT, ScreenshotError, takeScreenshots } from './screenshot.js'

const MAX_SHOTS = 8

export interface ServerOptions {
  /** Where `export` writes. Without it, `export` returns the code. */
  readonly output?: string | undefined
  /** Bundle of `page.ts`, if it is not the one that the build leaves in `dist`. */
  readonly pageScript?: string | undefined
}

/** A server over one components directory. Files are read on every call: they may change outside. */
export function createServer(directory: string, { output, pageScript }: ServerOptions = {}): McpServer {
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
    const project = await loadProject(directory)
    const source = Object.hasOwn(project.components, component) ? project.components[component]! : undefined
    if (source && revision !== revisionOf(source)) {
      return failure(
        `${revision === undefined ? 'The revision is missing' : `"${component}" has changed since that revision`}. ` +
        'Nothing was saved. Call read_component and check the paths.',
      )
    }
    if (!source && ops[0]!.op !== 'create') return failure(`${unknownComponent(project, component)} To create it, start with "create".`)

    let result
    try {
      result = applyOperations(project, component, ops)
    } catch (error) {
      if (!(error instanceof OperationError)) throw error
      return failure(`Operation ${error.index + 1} (${ops[error.index]!.op}) failed: ${error.message} Nothing was saved.`)
    }
    if (result.introduced.length > 0) {
      return failure(['The operations leave errors, so nothing was saved.', ...problems(result.project, result.introduced)].join('\n\n'))
    }
    await saveEdits(directory, result.project, result.edits)
    const files = [...new Set(result.edits.map(({ file }) => file))]
    return text([
      files.length > 0 ? `Saved: ${files.join(', ')}` : 'The operations changed nothing.',
      ...describe(component, result.project.components[component]!),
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
    if (!Object.hasOwn(project.components, component)) return failure(unknownComponent(project, component))
    const compiled = compileProject(project)
    if (!compiled.ok) return failure(problems(project, compiled.diagnostics).join('\n\n'))
    // Validation guarantees this shape.
    const cases = JSON.parse(project.components[component]!.fixtures) as Record<
      string, { props: Record<string, unknown>; slots?: Record<string, string> }
    >
    const unknown = fixtures?.find((name) => !Object.hasOwn(cases, name))
    if (unknown !== undefined) return failure(`There is no fixture "${unknown}". There are: ${Object.keys(cases).join(', ')}.`)
    const names = fixtures?.length ? fixtures : Object.keys(cases)
    const shown = names.slice(0, MAX_SHOTS)
    const shots = shown.map((name) => ({ component, props: cases[name]!.props, slots: cases[name]!.slots ?? {} }))

    let images
    try {
      images = await takeScreenshots(project, shots, width, pageScript ?? PAGE_SCRIPT)
    } catch (error) {
      if (error instanceof ScreenshotError) return failure(error.message)
      throw error
    }
    const content = images.flatMap(({ png, blocked, isCut }, index): CallToolResult['content'] => {
      const notes = [
        `${shown[index]}:`,
        ...(isCut ? ['The image is cut: the component is too large.'] : []),
        ...(blocked.length > 0 ? [`Not loaded, screenshots have no network: ${blocked.join(', ')}`] : []),
      ]
      return [{ type: 'text', text: notes.join(' ') }, { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }]
    })
    const rest = names.slice(MAX_SHOTS)
    if (rest.length > 0) content.push({ type: 'text', text: `Not shown: ${rest.join(', ')}.` })
    return { content }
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

function revisionOf({ html, css, fixtures }: ComponentSource): string {
  return createHash('sha256').update(JSON.stringify([html, css, fixtures])).digest('hex').slice(0, 12)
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

type Queue = <T>(task: () => Promise<T>) => Promise<T>

const queues = new Map<string, Queue>()

/** One queue per directory, shared by every server and by the editor. */
export function queueOf(directory: string): Queue {
  const queue = queues.get(directory) ?? serialized()
  queues.set(directory, queue)
  return queue
}

/** Runs one task at a time, so that two calls never overwrite each other. */
function serialized(): Queue {
  let last: Promise<unknown> = Promise.resolve()
  return (task) => {
    const next = last.then(task)
    last = next.catch(() => undefined)
    return next
  }
}
