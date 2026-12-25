import { Cell } from './derive'

export { derived } from './derive'

export function cell<T>(): Cell<T | undefined>
export function cell<T>(value: T): Cell<T>
export function cell<T>(value?: T): Cell<T | undefined> {
  return new Cell(value)
}
