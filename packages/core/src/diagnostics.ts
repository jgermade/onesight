import type { Span } from './ast.js'

export interface Diagnostic {
  /** Stable kebab-case identifier. */
  readonly code: string
  readonly message: string
  readonly span?: Span
}

export class FormatError extends Error {
  readonly diagnostic: Diagnostic

  constructor(code: string, message: string, span?: Span) {
    super(message)
    this.name = 'FormatError'
    this.diagnostic = span ? { code, message, span } : { code, message }
  }
}
