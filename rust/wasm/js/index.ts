/**
 * The core in Rust with the interface of `@onesight/core`, so that the same tests and the same
 * programs run on both. With `ONESIGHT_CORE=rust`, Vitest puts it in the place of that package.
 *
 * What only walks a model or a tree that is already in JavaScript comes from there.
 */
import type * as Core from '../../../packages/core/src/index.js'
import { ContentError, FormatError, OperationError, TreeError } from './shared.js'
import { call as callRust } from '../../target/js/onesight_wasm.js'

export * from './shared.js'

type Failure = { name: string; message: string; diagnostic?: Core.Diagnostic; index?: number }

function call<T>(name: string, ...args: readonly unknown[]): T {
  const answer = JSON.parse(callRust(name, JSON.stringify(args))) as { value?: T; error?: Failure }
  // Rust has one way to say that there is nothing.
  if (!answer.error) return answer.value ?? (undefined as T)
  const { name: kind, message, diagnostic, index } = answer.error
  if (kind === 'FormatError') throw new FormatError(diagnostic!.code, message, diagnostic!.span)
  if (kind === 'OperationError') throw new OperationError(index!, message)
  if (kind === 'ContentError') throw new ContentError(message)
  throw kind === 'TreeError' ? new TreeError(message) : kind === 'TypeError' ? new TypeError(message) : new Error(message)
}

const mapOf = <T, R = T>(object: Record<string, T>, change: (value: T) => R = (value) => value as unknown as R): Map<string, R> =>
  new Map(Object.entries(object).map(([name, value]) => [name, change(value)]))

/** An event without argument is there, with `undefined`. */
const eventsOf = (events: object): Map<string, Core.Member | undefined> => mapOf(events as Record<string, Core.Member | null>, (member) => member ?? undefined)

export const parse: typeof Core.parse = (source) => call('parse', source)
export const serialize: typeof Core.serialize = (nodes) => call('serialize', nodes)
export const positionAt: typeof Core.positionAt = (source, offset) => call('positionAt', source, offset)
export const printJson: typeof Core.printJson = (value) => call('printJson', value)
export const parsePath: typeof Core.parsePath = (source) => call('parsePath', source)
export const parseCondition: typeof Core.parseCondition = (source) => call('parseCondition', source)
export const parseLoop: typeof Core.parseLoop = (source) => call('parseLoop', source)
export const parseHandler: typeof Core.parseHandler = (source) => call('parseHandler', source)
export const isSafeAddress: typeof Core.isSafeAddress = (address) => call('isSafeAddress', address)
export const richTextProblem: typeof Core.richTextProblem = (text, kind) => call('richTextProblem', text, kind)
export const parseProps: typeof Core.parseProps = (source) => call('parseProps', source)
export const parseTypes: typeof Core.parseTypes = (source) => mapOf(call<Record<string, Record<string, Core.Member>>>('parseTypes', source), (members) => mapOf(members))
export const interfaceSpans: typeof Core.interfaceSpans = (source) => mapOf(call<Record<string, Core.Span>>('interfaceSpans', source))
export const isAssignable: typeof Core.isAssignable = (from, to) => call('isAssignable', from, to)
export const printType: typeof Core.printType = (type) => call('printType', type)
export const printProp: typeof Core.printProp = (prop) => call('printProp', prop)

export const validateProject: typeof Core.validateProject = (project) => {
  const { diagnostics, types, signatures } = call<{ diagnostics: Core.ProjectDiagnostic[]; types: Record<string, Record<string, Core.Member>>; signatures: Record<string, any> }>('validateProject', project)
  return {
    diagnostics,
    types: mapOf(types, (members) => mapOf(members)),
    signatures: mapOf(signatures, (signature) => ({ ...signature, props: mapOf(signature.props), slots: new Set(signature.slots), events: eventsOf(signature.events) })),
  }
}
export const compileProject: typeof Core.compileProject = (source) => {
  const result = call<any>('compileProject', source)
  if (!result.ok) return result
  const components = mapOf<any, Core.ComponentModel>(result.project.components, (model) => ({ ...model, events: eventsOf(model.events) }))
  const project = { ...result.project, components }
  sources.set(project, source)
  return { ok: true, project }
}

/** What each project was compiled from: a model does not go back to Rust. */
const sources = new WeakMap<Core.CompiledProject, Core.ProjectSource>()

const exporter = (target: string) => (project: Core.CompiledProject): Core.ExportResult => {
  const source = sources.get(project)
  if (!source) throw new TypeError('Only a project compiled in Rust can be exported there.')
  return call('export', target, source)
}
export const exportVue = exporter('vue')
export const exportReact = exporter('react')
export const exportSvelte = exporter('svelte')
export const exportJq79 = exporter('jq79')
export const exportAstro = exporter('astro')
export const compileStatic: typeof Core.compileStatic = (html) => call('compileStatic', html)

export const applyOperations: typeof Core.applyOperations = (project, component, operations) => call('applyOperations', project, component, operations)
export const introducedProblems: typeof Core.introducedProblems = (before, after) => call('introducedProblems', before, after)
export const outline: typeof Core.outline = (html) => call('outline', html)
export const setStyle: typeof Core.setStyle = (css, selector, media, declarations) => call('setStyle', css, selector, media, declarations)
export const projectFiles: typeof Core.projectFiles = (project) => mapOf(call<Record<string, string>>('projectFiles', project))
export const diffProjects: typeof Core.diffProjects = (from, to) => call('diffProjects', from, to)
export const invertEdits: typeof Core.invertEdits = (edits) => call('invertEdits', edits)
export const applyEdits: typeof Core.applyEdits = (project, edits) => call('applyEdits', project, edits)

export const hasContent: typeof Core.hasContent = (value) => call('hasContent', value)
export const resolveContent: typeof Core.resolveContent = (value, content, language) => call('resolveContent', value, content, language) ?? null
export const readContent: typeof Core.readContent = (reference, content, language) => call('readContent', reference, content, language)
export const sourceOf: typeof Core.sourceOf = (props, path) => call('sourceOf', props, path)
export const changedList: typeof Core.changedList = (list, change) => call('changedList', list, change)
export const readFixtures: typeof Core.readFixtures = (project, component) => call('readFixtures', project, component)
export const resolveFixture: typeof Core.resolveFixture = (project, fixture, language) => call('resolveFixture', project, fixture, language)

export const renameValue: typeof Core.renameValue = (css, from, to) => call('renameValue', css, from, to)
export const renameValueIn: typeof Core.renameValueIn = (source, from, to) => call('renameValueIn', source, from, to)
export const dropValue: typeof Core.dropValue = (css, name) => call('dropValue', css, name)
export const usesComponent: typeof Core.usesComponent = (source, name) => call('usesComponent', source, name)
export const renameComponentIn: typeof Core.renameComponentIn = (source, from, to) => call('renameComponentIn', source, from, to)

export const checkCss: typeof Core.checkCss = (css) => call('checkCss', css)
export const scopeCss: typeof Core.scopeCss = (css, component, rich) => call('scopeCss', css, component, rich)
export const extendToRichText: typeof Core.extendToRichText = (css, component, rich, wrap) => {
  const [before, after] = wrap('\0').split('\0')
  return call('extendToRichText', css, component, rich, before, after)
}
export const styleRules: typeof Core.styleRules = (css) => call<any[]>('styleRules', css).map((rule) => ({ ...rule, declarations: mapOf(rule.declarations) }))
export const selectorsMatching: typeof Core.selectorsMatching = (css, tag, classes) => call('selectorsMatching', css, tag, classes)
export const widthLimit: typeof Core.widthLimit = (media) => call('widthLimit', media)
export const designValues: typeof Core.designValues = (css) => call('designValues', css)
export const setDesignValue: typeof Core.setDesignValue = (css, name, value) => call('setDesignValue', css, name, value)
export const countUses: typeof Core.countUses = (css, name) => call('countUses', css, name)

export const bundleCss: typeof Core.bundleCss = async (file, reader) => {
  const files: Record<string, readonly [string, string] | null> = {}
  const addresses: Record<string, string> = {}
  for (;;) {
    const answer = call<{ css: string; missing: [string, string][]; unwritten: [string, string][]; problems: string[] }>('bundleCss', file.path, file.css, files, addresses)
    if (answer.missing.length + answer.unwritten.length === 0) {
      answer.problems.forEach(reader.onProblem)
      return answer.css
    }
    for (const [address, from] of answer.missing) {
      const found = await reader.open(address, from)
      files[`${address}\n${from}`] = found ? [found.path, found.css] : null
    }
    for (const [address, from] of answer.unwritten) addresses[`${address}\n${from}`] = reader.address(address, from)
  }
}
