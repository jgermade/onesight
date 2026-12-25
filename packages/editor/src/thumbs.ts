import type { CompiledProject, Fixture } from '@onesight/core'
import type { InjectionKey, Ref } from 'vue'

/** What the miniatures of the components are drawn with. */
export interface Thumbs {
  readonly project: CompiledProject
  /** The ones of every component, written once for all the miniatures. */
  readonly styles: string
  readonly siteStyles: string
  /** Before the addresses that start with `/`, when they are of another server. */
  readonly files?: string
  /** The default example, if the component has one. */
  readonly fixtureOf: (name: string) => Fixture | undefined
}
export const THUMBS: InjectionKey<Readonly<Ref<Thumbs | undefined>>> = Symbol('thumbs')

/** The screens that a component is measured in. */
export const WIDE = 1280
export const NARROW = 400
const GAP = 10

export interface Framing { width: number; height: number; scale: number }

/** How a component goes in a box: whole and in the middle if it is small, and from its top if it is long. */
export function frameOf(size: { width: number; height: number }, width: number, height: number): Framing & { padding: string } {
  const isWide = size.width >= WIDE * 0.9
  const gap = isWide ? 0 : GAP
  const room = width - 2 * gap
  // What is much longer than the box would be too small if it was whole.
  const scale = Math.min(1, room / Math.max(1, size.width), isWide ? 1 : Math.max((height - 2 * gap) / Math.max(1, size.height), room / size.width / 2))
  const frame = { width: width / scale, height: height / scale }
  const side = Math.max(0, (frame.width - size.width) / 2)
  const top = isWide ? Math.max(0, (frame.height - size.height) / 2) : Math.max(gap / scale, (frame.height - size.height) / 2)
  return { ...frame, scale, padding: `${top}px ${side}px` }
}
