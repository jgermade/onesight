import type { Bases, Kind } from './box-values'
import { FAMILIES } from './box-values'

export interface Handle {
  readonly key: string
  readonly kind: Kind
  readonly part: number
  readonly label: string
  /** Pixels that it has now. */
  readonly pixels: number
  readonly max: number
  readonly min?: number
  readonly left: number
  readonly top: number
  /** Where pulling makes it larger. */
  readonly direction: readonly [number, number]
}

export const ARROWS = 'M1 10 7 4v4h6V4l6 6-6 6v-4H7v4z'
/** The size is a bar on the edge, and the text has its own signs. */
const BAR = { path: 'M7 2h6v16H7z', isUpright: false }
export const SHAPES: Partial<Record<Kind, { path: string; isUpright: boolean }>> = {
  width: BAR, 'max-width': BAR, height: BAR, 'min-height': BAR,
  'font-size': { path: 'M8 2h4l6 16h-4l-1.3-4H7.3L6 18H2zM10 6l-1.7 5h3.4z', isUpright: true },
  'line-height': { path: 'M2 3h16v3H2zM2 14h16v3H2zM10 7l3 3-3 3-3-3z', isUpright: true },
}
const CORNERS = ['top left', 'top right', 'bottom right', 'bottom left']
const SIDES = ['top', 'right', 'bottom', 'left']
/** Under this size there is no room inside for the handles. */
const ROOMY = 72

const styleOf = (element: Element): CSSStyleDeclaration => element.ownerDocument.defaultView!.getComputedStyle(element)
const px = (value: string): number => Number.parseFloat(value) || 0

/** What the relative units are of. */
export function basesOf(element: Element, kind?: Kind): Bases {
  const parent = element.parentElement
  const outer = parent && styleOf(parent)
  const around = parent && outer ? parent.clientWidth - px(outer.paddingLeft) - px(outer.paddingRight) : 0
  // The `em` of a font size is the one of the parent.
  return { root: px(styleOf(element.ownerDocument.documentElement).fontSize), own: px((kind === 'font-size' && outer ? outer : styleOf(element)).fontSize), around }
}

/** The handles of an element, in the pixels of its page. */
export function handlesOf(element: Element, { zoom, isEachCorner, active }: {
  readonly zoom: number
  /** Whether each corner can be pulled on its own. */
  readonly isEachCorner: boolean
  /** The one that is being used. */
  readonly active: { readonly key: string; readonly kind: Kind } | undefined
}): Handle[] {
  // The handles have the same size on the screen with any zoom.
  const unit = 1 / zoom
  if (!element.isConnected || !('offsetWidth' in element)) return []
  const box = element.getBoundingClientRect()
  const style = styleOf(element)
  if (box.width === 0 || box.height === 0 || style.display === 'contents') return []
  const { clientWidth, clientHeight } = element.ownerDocument.documentElement
  const at = (left: number, top: number) => ({
    left: Math.min(Math.max(left, 12 * unit), clientWidth - 12 * unit), top: Math.min(Math.max(top, 12 * unit), clientHeight - 12 * unit),
  })
  const isRoomy = Math.min(box.width, box.height) >= ROOMY * unit
  const found: Handle[] = []

  const max = Math.min(box.width, box.height) / 2
  for (const [part, corner] of CORNERS.entries()) {
    // One is enough, unless each can be pulled on its own.
    if (part !== 1 && !isEachCorner && active?.key !== `radius-${part}`) continue
    const written = style.getPropertyValue(FAMILIES.radius.parts[part]!).split(' ')[0]!
    const pixels = Math.min(max, written.endsWith('%') ? (px(written) / 100) * box.width : px(written))
    const [x, y] = [part === 0 || part === 3 ? 1 : -1, part < 2 ? 1 : -1] as const
    const offset = isRoomy ? Math.max(pixels, 16 * unit) : -12 * unit
    found.push({
      key: `radius-${part}`, kind: 'radius', part, label: isEachCorner ? `Radius ${corner}` : 'Radius', pixels, max, direction: [x, y],
      ...at((x > 0 ? box.left : box.right) + x * offset, (y > 0 ? box.top : box.bottom) + y * offset),
    })
  }

  // An image has no inside.
  if (!['IMG', 'VIDEO', 'IFRAME', 'HR'].includes(element.tagName)) {
    for (const [part, side] of SIDES.entries()) {
      const pixels = px(style.getPropertyValue(FAMILIES.padding.parts[part]!))
      const inside = pixels + px(style.getPropertyValue(`border-${side}-width`))
      const offset = isRoomy ? inside : -14 * unit
      const [x, y] = ([[0, 1], [-1, 0], [0, -1], [1, 0]] as const)[part]!
      const start = [x > 0 ? box.left : x < 0 ? box.right : box.left + box.width / 2, y > 0 ? box.top : y < 0 ? box.bottom : box.top + box.height / 2]
      found.push({
        key: `padding-${part}`, kind: 'padding', part, label: `Padding ${side}`, pixels, max: Infinity, direction: [x, y],
        ...at(start[0]! + x * offset, start[1]! + y * offset),
      })
    }
  }

  if (/flex|grid/.test(style.display)) {
    const boxes = [...element.children].filter((child) => !['absolute', 'fixed'].includes(styleOf(child).position))
      .map((child) => child.getBoundingClientRect()).filter(({ width, height }) => width > 0 && height > 0)
    const pairs = boxes.flatMap((a, index) => boxes.slice(index + 1).map((b) => [a, b] as const))
    const beside = pairs.find(([a, b]) => b.left >= a.right - 1 && b.top < a.bottom && b.bottom > a.top)
    const under = pairs.find(([a, b]) => b.top >= a.bottom - 1 && b.left < a.right && b.right > a.left)
    if (under) {
      const [a, b] = under
      found.push({
        key: 'gap-0', kind: 'gap', part: 0, label: 'Gap between rows', pixels: px(style.rowGap), max: Infinity, direction: [0, 1],
        ...at((Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2, (a.bottom + b.top) / 2),
      })
    }
    if (beside) {
      const [a, b] = beside
      found.push({
        key: 'gap-1', kind: 'gap', part: 1, label: 'Gap between columns', pixels: px(style.columnGap), max: Infinity, direction: [1, 0],
        ...at((a.right + b.left) / 2, (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2),
      })
    }
  }
  // Shift is for the corners, which need this room.
  const isShown = (kind: Kind): boolean => !isEachCorner || active?.kind === kind
  const add = (kind: Kind, label: string, pixels: number, left: number, top: number, direction: Handle['direction'], min = 0): void => {
    if (isShown(kind)) found.push({ key: kind, kind, part: 0, label, pixels, max: Infinity, min, direction, ...at(left, top) })
  }
  // The size of an inline element is the one of its text.
  if (/^[\d.]+px$/.test(style.width) && style.display !== 'inline') {
    // Where a limit decides the size, the limit is what has to change.
    const isLimited = Math.abs(px(style.maxWidth) - px(style.width)) < 1 && style.maxWidth.endsWith('px')
    const isStretched = style.minHeight !== '0px' && Math.abs(px(style.minHeight) - px(style.height)) < 1
    const [x, y] = isRoomy ? [box.right, box.bottom - 14 * unit] : [box.right + 36 * unit, box.top + box.height / 2]
    add(isLimited ? 'max-width' : 'width', isLimited ? 'Max width' : 'Width', px(style.width), x, y, [1, 0])
    const [left, top] = isRoomy ? [box.left + 14 * unit, box.bottom] : [box.left + box.width / 2, box.bottom + 36 * unit]
    add(isStretched ? 'min-height' : 'height', isStretched ? 'Min height' : 'Height', px(style.height), left, top, [0, 1])
  }
  if ([...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim() !== '')) {
    const size = px(style.fontSize)
    // `normal` depends on the font, and it is about this.
    const line = style.lineHeight === 'normal' ? size * 1.2 : px(style.lineHeight)
    add('font-size', 'Font size', size, box.left - 12 * unit, box.top - 12 * unit, [0, -1], 1)
    add('line-height', 'Line height', line, box.left - 12 * unit, box.bottom + 12 * unit, [0, 1], 1)
  }
  return found
}
