import type { ProjectContent } from './content.js'
import type { Diagnostic } from './diagnostics.js'

export interface ComponentSource {
  readonly html: string
  readonly css: string
  /** Text of the fixtures JSON. */
  readonly fixtures: string
}

export interface ProjectSource {
  /** Text of `types.ts`. */
  readonly types: string
  /** Text of `tokens.css`. */
  readonly tokens: string
  /** Text of `views.json`, if there is one. */
  readonly views?: string | undefined
  readonly components: Readonly<Record<string, ComponentSource>>
  /** What `$content` in the fixtures refers to. */
  readonly content?: ProjectContent | undefined
}

export interface ProjectDiagnostic extends Diagnostic {
  readonly file: string
}

export const BOOLEAN_ATTRIBUTES: ReadonlySet<string> = new Set([
  'allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'controls', 'default', 'defer', 'disabled',
  'formnovalidate', 'hidden', 'inert', 'ismap', 'itemscope', 'loop', 'multiple', 'muted', 'nomodule', 'novalidate',
  'open', 'playsinline', 'readonly', 'required', 'reversed', 'selected',
])

export const DEFAULT_SLOT = 'default'
