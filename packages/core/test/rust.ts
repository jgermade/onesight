/** The functions of the core that the tests check: the ones of the editor, and the ones that only the server uses. */
import { call, mapOf } from '../src/call.js'
import type { Member, Operation, ProjectDiagnostic, ProjectSource, Prop, RichKind, Type } from '../src/index.js'

export * from '../src/index.js'

export interface CssFile {
  /** What the addresses inside it are relative to, for the caller. */
  readonly path: string
  readonly css: string
}

export interface CssReader {
  /** The file that an `@import` names, or `undefined` if there is none. */
  readonly open: (address: string, from: string) => Promise<CssFile | undefined>
  /** The address to write instead of one in `url()`. */
  readonly address: (address: string, from: string) => string
  readonly onProblem: (message: string) => void
}

/** A replacement in one file. `null` stands for a file that does not exist. */
export interface Edit {
  readonly file: string
  readonly start: number
  readonly before: string | null
  readonly after: string | null
}

export interface OperationResult {
  readonly project: ProjectSource
  /** What changed, file by file. `invertEdits` gives the undo. */
  readonly edits: readonly Edit[]
  /** Problems that the operations introduced. A caller should not save when there are any. */
  readonly introduced: readonly ProjectDiagnostic[]
}

/** What other components can see. */
export interface Signature {
  readonly name: string
  readonly isView: boolean
  readonly props: ReadonlyMap<string, Prop>
  readonly slots: ReadonlySet<string>
  /** Type of the argument of each event, or `undefined` when it has none. */
  readonly events: ReadonlyMap<string, Member | undefined>
}

export interface ProjectAnalysis {
  readonly diagnostics: readonly ProjectDiagnostic[]
  readonly types: TypeTable
  /** Components whose syntax and props could be read. */
  readonly signatures: ReadonlyMap<string, Signature>
}

export type Members = ReadonlyMap<string, Member>

export type TypeTable = ReadonlyMap<string, Members>

export interface ExportResult {
  /** Text of each file, by path. */
  readonly files: Readonly<Record<string, string>>
  /** Places where the framework cannot behave exactly like the format. */
  readonly warnings: readonly string[]
}

/** The code of a project, which has to be valid. */
export const exportTo = (target: 'vue' | 'react' | 'svelte' | 'jq79' | 'astro', project: ProjectSource): ExportResult => call('export', target, project)

export const positionAt = (source: string, offset: number): { line: number; column: number } => call('positionAt', source, offset)
export const printJson = (value: unknown): string => call('printJson', value)
export const richTextProblem = (text: string, kind?: RichKind): string | undefined => call('richTextProblem', text, kind)
export const parseProps = (source: string): readonly Prop[] => call('parseProps', source)
export const parseTypes = (source: string): TypeTable => mapOf(call<Record<string, Record<string, Member>>>('parseTypes', source), (members) => mapOf(members))
export const printType = (type: Type): string => call('printType', type)

export const turnToApps = (designs: readonly (readonly [string, ProjectSource])[]): { project: ProjectSource; renamed: [string, string, string][] } => call('turnToApps', designs)
export const published = (project: ProjectSource, app: string): ProjectSource => call('published', project, app)
export const renameInApp = (project: ProjectSource, name: string, to: string): ProjectSource => call('renameInApp', project, name, to)
export const removeInApp = (project: ProjectSource, name: string): ProjectSource => call('removeInApp', project, name)
export const usersInApps = (project: ProjectSource, name: string): string[] => call('usersInApps', project, name)

export function validateProject(project: ProjectSource): ProjectAnalysis {
  interface Written { name: string; isView: boolean; props: Record<string, Prop>; slots: string[]; events: Record<string, Member | null> }
  const { diagnostics, types, signatures } = call<{ diagnostics: ProjectDiagnostic[]; types: Record<string, Record<string, Member>>; signatures: Record<string, Written> }>('validateProject', project)
  return {
    diagnostics,
    types: mapOf(types, (members) => mapOf(members)),
    signatures: mapOf(signatures, ({ name, isView, props, slots, events }): Signature => ({ name, isView, props: mapOf(props), slots: new Set(slots), events: mapOf(events, (member) => member ?? undefined) })),
  }
}

/** Throws `OperationError` if one cannot be applied. */
export const applyOperations = (project: ProjectSource, component: string, operations: readonly Operation[]): OperationResult =>
  call('applyOperations', project, component, operations)
export const invertEdits = (edits: readonly Edit[]): Edit[] => call('invertEdits', edits)
/** Throws if a file has changed since the edits were made. */
export const applyEdits = (project: ProjectSource, edits: readonly Edit[]): ProjectSource => call('applyEdits', project, edits)

/** Throws `FormatError`. */
export const checkCss = (css: string): void => call('checkCss', css)
export function extendToRichText(css: string, component: string, rich: readonly RichKind[], wrap: (selector: string) => string): string {
  // A function cannot go to Rust: what it puts before and after a selector does.
  const [before, after] = wrap('\0').split('\0')
  return call('extendToRichText', css, component, rich, before, after)
}
export const selectorsMatching = (css: string, tag: string, classes: readonly string[]): string[] => call('selectorsMatching', css, tag, classes)
export const setDesignValue = (css: string, name: string, value: string | null): string => call('setDesignValue', css, name, value)
export const countUses = (css: string, name: string): number => call('countUses', css, name)

/** Puts the content of each `@import` in its place, and rewrites the addresses of other files. */
export async function bundleCss(file: CssFile, reader: CssReader): Promise<string> {
  const files: Record<string, readonly [string, string] | null> = {}
  const addresses: Record<string, string> = {}
  // Rust says which files it needs and does not have, and starts again with them.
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
