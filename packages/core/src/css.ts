/** Attribute that marks the elements a component writes. */
export function scopeAttribute(component: string): string {
  return `data-c-${component}`
}

export interface StyleRule {
  readonly selector: string
  /** Query of the `@media` rule that contains it. */
  readonly media?: string
  readonly declarations: ReadonlyMap<string, string>
}

/** A custom property of the whole document: a color, a space, a font of the design system. */
export interface DesignValue {
  /** With its hyphens: `--color-accent`. */
  readonly name: string
  readonly value: string
}
