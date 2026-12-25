import { splitArguments } from './fluid'

export type ValueKind = 'color' | 'space' | 'radius' | 'size' | 'font' | 'shadow' | 'width' | 'other'

export interface ValueGroup {
  readonly kind: ValueKind
  readonly title: string
  /** How the names of new ones start. */
  readonly prefix: string
  readonly initial: string
  /** To start with, when there is none. */
  readonly scale?: readonly (readonly [string, string])[]
}

export const VALUE_GROUPS: readonly ValueGroup[] = [
  {
    kind: 'color', title: 'Colors', prefix: '--color-', initial: '#1f5fd0',
    scale: [['text', '#1c1e21'], ['muted', '#5f6670'], ['surface', '#ffffff'], ['border', '#d5d9de'], ['accent', '#1f5fd0'], ['on-accent', '#ffffff']],
  },
  {
    kind: 'space', title: 'Spaces', prefix: '--space-', initial: '16px',
    scale: [['1', '4px'], ['2', '8px'], ['3', '12px'], ['4', '16px'], ['5', '24px'], ['6', '32px'], ['7', '48px'], ['8', '64px']],
  },
  { kind: 'radius', title: 'Corners', prefix: '--radius-', initial: '8px', scale: [['sm', '4px'], ['md', '8px'], ['lg', '16px'], ['full', '999px']] },
  {
    kind: 'size', title: 'Text sizes', prefix: '--text-', initial: '1rem',
    scale: [['sm', '0.875rem'], ['md', '1rem'], ['lg', '1.25rem'], ['xl', '1.75rem'], ['2xl', '2.5rem']],
  },
  { kind: 'font', title: 'Fonts', prefix: '--font-', initial: 'system-ui, sans-serif', scale: [['body', 'system-ui, sans-serif']] },
  {
    kind: 'shadow', title: 'Shadows', prefix: '--shadow-', initial: '0 4px 12px rgb(0 0 0 / 0.2)',
    scale: [['sm', '0 1px 2px rgb(0 0 0 / 0.12)'], ['md', '0 4px 12px rgb(0 0 0 / 0.16)'], ['lg', '0 16px 40px rgb(0 0 0 / 0.2)']],
  },
  { kind: 'width', title: 'Widths and heights', prefix: '--width-', initial: '1200px' },
  { kind: 'other', title: 'Others', prefix: '--', initial: '1' },
]

const LENGTH = /^-?\d*\.?\d+(?:px|rem|em|vw|vh|ch|%)$|^0$|^(?:clamp|min|max|calc)\(/

/** What a value is for, by how it is and what its name says. `resolved` has no `var()`. */
export function kindOf(name: string, resolved: string): ValueKind {
  if (LENGTH.test(resolved)) {
    if (/radius|round|corner/.test(name)) return 'radius'
    if (/spac|gap|gutter|pad|margin/.test(name)) return 'space'
    if (/width|height|container|measure|screen/.test(name)) return 'width'
    return /font|text|size|fs|heading|title/.test(name) ? 'size' : 'other'
  }
  if (/font|family|typeface/.test(name) && !/^\d+$/.test(resolved)) return 'font'
  if (CSS.supports('color', resolved)) return 'color'
  return /\s/.test(resolved) && CSS.supports('box-shadow', resolved) ? 'shadow' : 'other'
}

/** A value without the other ones that it names, as far as they are known. */
export function resolveValue(value: string, values: ReadonlyMap<string, string>, depth = 0): string {
  if (depth > 8) return value
  return value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/g, (whole, name: string, fallback?: string) => {
    const found = values.get(name) ?? fallback
    return found === undefined ? whole : resolveValue(found, values, depth + 1)
  }).trim()
}

/** A value of the design system that a field offers. */
export interface Offered {
  readonly name: string
  /** As a value: `var(--space-2)`. */
  readonly reference: string
  readonly resolved: string
}

/** The values of a kind, as an element has them, from the smallest. The colors, as they are written. */
export function offeredFor(kind: ValueKind, css: string, style: CSSStyleDeclaration): Offered[] {
  const names = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name!))
  const found = [...names].flatMap((name): Offered[] => {
    const resolved = style.getPropertyValue(name).trim()
    return resolved !== '' && kindOf(name, resolved) === kind ? [{ name, reference: `var(${name})`, resolved }] : []
  })
  return ['color', 'font', 'shadow'].includes(kind) ? found : found.sort((a, b) => pixelsIn(a.resolved) - pixelsIn(b.resolved))
}

/** About how many pixels a length has, to sort it and to draw it. */
export function pixelsIn(length: string): number {
  const inner = /^(?:clamp|min|max)\((.*)\)$/.exec(length)?.[1]
  if (inner !== undefined) return pixelsIn(splitArguments(inner)?.at(-1)?.trim() ?? '')
  const number = Number.parseFloat(length) || 0
  return /r?em$/.test(length) ? number * 16 : number
}

/** A short text for a length: the pixels, or what is written. */
export const shortLength = (length: string): string => (/^[\d.]+(?:px|rem|em)$|^0$/.test(length) ? String(Math.round(pixelsIn(length) * 10) / 10) : length)

/** Whether a name can be used for a new value. */
export const isValueName = (name: string): boolean => /^--[A-Za-z_][\w-]*$/.test(name)
