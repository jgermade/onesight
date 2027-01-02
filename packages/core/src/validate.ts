import type { ProjectContent } from './content.js'
import type { Diagnostic } from './diagnostics.js'

export interface ComponentSource {
  readonly html: string
  readonly css: string
  /** Text of the fixtures JSON. */
  readonly fixtures: string
  /** Text of the code of a view, which runs in the browser, if it has any. */
  readonly code?: string | undefined
}

export interface ProjectSource {
  /** Text of `types.ts`. */
  readonly types: string
  /** Text of `tokens.css`. */
  readonly tokens: string
  /** Text of `views.json`, if there is one. */
  readonly views?: string | undefined
  /** The components, and the states of the apps by the name of their app and their own: `checkout/cart`. */
  readonly components: Readonly<Record<string, ComponentSource>>
  /** Text of the file of each app, `checkout/checkout.app.json`. A design has apps or views. */
  readonly apps?: Readonly<Record<string, string>> | undefined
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
