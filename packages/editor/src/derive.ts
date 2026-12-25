import { $computed, $raw, $reactive } from 'jq79'

/** A value that is replaced and not changed. Who reads it knows about the next one. */
export class Cell<T> {
  readonly #store: { $held: T }
  constructor(value: T) { this.#store = $reactive({ $held: $raw(value) }) }
  get value(): T { return this.#store.$held }
  set value(next: T) { this.#store.$held = $raw(next) }
}

/** What the one that is being computed reads. */
let sources: Set<Derived<unknown>> | undefined

/**
 * `$computed(() => $raw(get()))`, with two corrections that jq79 0.9.2 does not have, and that are proposed there.
 * With the version that has them, this class goes away.
 * - It is up to date in the middle of a change too, when what has changed is what its sources read, and not a
 *   source. `$computed` gives the value from before.
 * - One that reads another wakes itself without end if it gives an object. Here what it gives is
 *   always `true`, and the result is apart.
 */
class Derived<T> {
  readonly #result = new Cell<T | undefined>(undefined)
  readonly #run
  #sources: ReadonlySet<Derived<unknown>> = new Set()
  constructor(get: () => T) {
    this.#run = $computed(() => {
      const outer = sources
      const own = sources = new Set<Derived<unknown>>()
      try {
        this.#result.value = get()
      } finally {
        sources = outer
        this.#sources = own
      }
      return true
    })
  }
  /** `seen`: two of its sources may read the same third one. */
  #settle(seen: Set<unknown> = new Set()): void {
    if (seen.has(this)) return
    seen.add(this)
    for (const source of this.#sources) source.#settle(seen)
    // Reading it computes it, if something has told it to.
    void this.#run.value
  }
  get value(): T {
    this.#settle()
    sources?.add(this)
    return this.#result.value as T
  }
  stop(): void { this.#run.$dispose() }
}

/** For a component, which stops it when it goes away: `derivedIn($destroyed)`. */
export const derivedIn = (onEnd: (stop: () => void) => unknown) => <T>(get: () => T): { readonly value: T } => {
  const result = new Derived(get)
  onEnd(() => result.stop())
  return result
}
export const derived = derivedIn(() => {})

export function cell<T>(): Cell<T | undefined>
export function cell<T>(value: T): Cell<T>
export function cell<T>(value?: T): Cell<T | undefined> {
  return new Cell(value)
}
