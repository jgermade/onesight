/** A look as the text of a `style` attribute. */
export const styleOf = (look: Readonly<Record<string, string>>): string => Object.entries(look).map(([property, value]) => `${property}: ${value}`).join('; ')

let last = 0
/** For a field and its label. */
export const newId = (): string => `field-${++last}`

/**
 * What an effect runs when it is given something else, once if there are several changes.
 * It runs after them, so what it reads does not wake the effect.
 */
export function later(run: () => void): (..._: readonly unknown[]) => void {
  let isWaiting = false
  return () => {
    if (isWaiting) return
    isWaiting = true
    queueMicrotask(() => {
      isWaiting = false
      run()
    })
  }
}
