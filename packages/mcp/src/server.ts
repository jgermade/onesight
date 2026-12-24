import { createHash } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ComponentSource, ProjectDiagnostic, ProjectSource } from '@onesight/core'
import {
  OperationError, applyOperations, outline, parse, positionAt, printProp, printType, projectFiles, validateProject,
} from '@onesight/core'
import { z } from 'zod'
import { loadProject, saveEdits } from './files.js'
import { INSTRUCTIONS } from './instructions.js'
import { operationSchema } from './schema.js'

/** A server over one components directory. Files are read on every call: they may change outside. */
export function createServer(directory: string): McpServer {
  const server = new McpServer({ name: 'onesight', version: '0.0.0' }, { instructions: INSTRUCTIONS })
  const run = serialized()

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

  return server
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

/** Runs one task at a time, so that two calls never overwrite each other. */
function serialized(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve()
  return (task) => {
    const next = last.then(task)
    last = next.catch(() => undefined)
    return next
  }
}
