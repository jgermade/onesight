/**
 * The core for JavaScript. It is written in Rust, in `rust/core`, and runs here as WebAssembly:
 * this has its types, and what only walks a tree or a model that is already in JavaScript.
 */
import type { Node } from './ast.js'
import { call, mapOf } from './call.js'
import type { ContentReference, DataPath, Fixture, ListChange, ProjectContent, ValueSource } from './content.js'
import type { DesignValue, StyleRule } from './css.js'
import type { CompileResult, CompiledProject, ComponentModel, ModelNode } from './model.js'
import type { Member, RichKind, Type } from './types.js'
import type { ProjectSource } from './validate.js'

export * from './ast.js'
export * from './content.js'
export * from './css.js'
export * from './diagnostics.js'
export * from './expression.js'
export * from './model.js'
export * from './operations.js'
export * from './tree.js'
export * from './types.js'
export * from './validate.js'

/** Throws `FormatError`. */
export const parse = (source: string): readonly Node[] => call('parse', source)
export const serialize = (nodes: readonly Node[]): string => call('serialize', nodes)
/** The structure of a component, one node per line with its path. */
export const outline = (html: string): string => call('outline', html)
export const isAssignable = (from: Type, to: Type): boolean => call('isAssignable', from, to)
/** Whether a link may go to an address. */
export const isSafeAddress = (address: string): boolean => call('isSafeAddress', address)

type Model = Omit<ComponentModel, 'events'> & { readonly events: Readonly<Record<string, Member | null>> }
type Project = Omit<CompiledProject, 'components'> & { readonly components: Readonly<Record<string, Model>> }

/** Validates a project and builds its model. A project with errors has no model. */
export function compileProject(source: ProjectSource): CompileResult {
  const result = call<{ ok: true; project: Project } | Extract<CompileResult, { ok: false }>>('compileProject', source)
  if (!result.ok) return result
  const components = mapOf(result.project.components, (model): ComponentModel => ({ ...model, events: mapOf(model.events, (member) => member ?? undefined) }))
  return { ok: true, project: { ...result.project, components } }
}
/** Builds the model of static HTML, such as the slot content of a fixture. */
export const compileStatic = (html: string): readonly ModelNode[] => call('compileStatic', html)

/** Sets declarations of one rule, and creates it if needed. `null` removes one. Throws `TreeError`. */
export const setStyle = (css: string, selector: string, media: string | undefined, declarations: Readonly<Record<string, string | null>>): string =>
  call('setStyle', css, selector, media, declarations)
/** The rules that `setStyle` can change, in order. Of two equal ones, the last. */
export const styleRules = (css: string): StyleRule[] =>
  call<(Omit<StyleRule, 'declarations'> & { declarations: Record<string, string> })[]>('styleRules', css).map((rule) => ({ ...rule, declarations: mapOf(rule.declarations) }))
/** The widest viewport, in pixels, of a query that only has an upper limit. */
export const widthLimit = (media: string): number | undefined => call('widthLimit', media)
/** The values that a stylesheet gives to the whole document, in order. Of two equal names, the last. */
export const designValues = (css: string): DesignValue[] => call('designValues', css)
/** Limits every rule to the elements with the scope attribute, and to the texts with markup of the kinds in `rich`. */
export const scopeCss = (css: string, component: string, rich?: readonly RichKind[]): string => call('scopeCss', css, component, rich)

/** Throws `ContentError`. */
export const readContent = (reference: ContentReference, content: ProjectContent | undefined, language: string | undefined): unknown =>
  call('readContent', reference, content, language)
/** Where to change the value at a path of some props, as written in the fixtures. */
export const sourceOf = (props: unknown, path: DataPath): ValueSource | undefined => call('sourceOf', props, path)
/** A copy of a list with a change. The copy of an item with an `id` gets another one. */
export const changedList = (list: readonly unknown[], change: ListChange): unknown[] => call('changedList', list, change)
/** The cases of a component as written, with references. The project has to be valid. */
export const readFixtures = (project: ProjectSource, component: string): Record<string, Fixture> => call('readFixtures', project, component)
/** A case ready to render, in a language: the first one if there is none. The project has to be valid. */
export const resolveFixture = (project: ProjectSource, fixture: Fixture, language?: string): Fixture => call('resolveFixture', project, fixture, language)
