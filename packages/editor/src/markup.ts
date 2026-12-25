/** A look as the text of a `style` attribute. */
export const styleOf = (look: Readonly<Record<string, string>>): string => Object.entries(look).map(([property, value]) => `${property}: ${value}`).join('; ')

let last = 0
/** For a field and its label. */
export const newId = (): string => `field-${++last}`
