import { call as callRust } from '#wasm'
import { ContentError } from './content.js'
import type { Diagnostic } from './diagnostics.js'
import { FormatError } from './diagnostics.js'
import { OperationError } from './operations.js'
import { TreeError } from './tree.js'

interface Failure { readonly name: string; readonly message: string; readonly diagnostic?: Diagnostic; readonly index?: number }

/** Calls a function of the core in Rust. What goes in and out is JSON. */
export function call<T>(name: string, ...args: readonly unknown[]): T {
  const { value, error } = JSON.parse(callRust(name, JSON.stringify(args))) as { value?: T; error?: Failure }
  // Rust has one way to say that there is nothing.
  if (!error) return value ?? (undefined as T)
  const { name: kind, message, diagnostic, index } = error
  if (kind === 'FormatError') throw new FormatError(diagnostic!.code, message, diagnostic!.span)
  if (kind === 'OperationError') throw new OperationError(index!, message)
  if (kind === 'ContentError') throw new ContentError(message)
  throw kind === 'TreeError' ? new TreeError(message) : kind === 'TypeError' ? new TypeError(message) : new Error(message)
}

/** An object with a value for each name, as a map. */
export const mapOf = <T, R = T>(object: Readonly<Record<string, T>>, change: (value: T) => R = (value) => value as unknown as R): Map<string, R> =>
  new Map(Object.entries(object).map(([name, value]) => [name, change(value)]))
