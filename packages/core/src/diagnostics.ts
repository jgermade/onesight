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

/** One-based line and column of an offset. */
export function positionAt(source: string, offset: number): { line: number; column: number } {
  const lines = source.slice(0, offset).split(/\r\n|\r|\n/)
  return { line: lines.length, column: lines[lines.length - 1]!.length + 1 }
}
