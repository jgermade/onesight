export interface Box { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

/** A line between two boxes, with its length. */
export interface Distance extends Box { readonly pixels: number }

/** The space between two boxes, or on the four sides if one is inside the other. */
export function distancesBetween(a: Box, b: Box): Distance[] {
  const [x, y] = [axisOf(a, 'left', 'width'), axisOf(a, 'top', 'height')]
  const [otherX, otherY] = [axisOf(b, 'left', 'width'), axisOf(b, 'top', 'height')]
  const holds = (outer: Axis, inner: Axis): boolean => outer[0] <= inner[0] + 0.5 && outer[1] >= inner[1] - 0.5
  const isInside = (holds(otherX, x) && holds(otherY, y)) || (holds(x, otherX) && holds(y, otherY))
  const gaps = (one: Axis, two: Axis): Axis[] => isInside
    ? [sorted(one[0], two[0]), sorted(one[1], two[1])]
    : one[1] <= two[0] ? [[one[1], two[0]]] : two[1] <= one[0] ? [[two[1], one[0]]] : []
  const [atX, atY] = [middle(x, otherX), middle(y, otherY)]
  return [
    ...gaps(x, otherX).map(([from, to]) => ({ left: from, top: atY, width: to - from, height: 0, pixels: to - from })),
    ...gaps(y, otherY).map(([from, to]) => ({ left: atX, top: from, width: 0, height: to - from, pixels: to - from })),
  ].filter(({ pixels }) => pixels >= 0.5)
}

type Axis = readonly [from: number, to: number]
const axisOf = (box: Box, start: 'left' | 'top', size: 'width' | 'height'): Axis => [box[start], box[start] + box[size]]
const sorted = (a: number, b: number): Axis => [Math.min(a, b), Math.max(a, b)]

/** The middle of what both share, or of the first one if they share nothing. */
function middle(a: Axis, b: Axis): number {
  const [from, to] = [Math.max(a[0], b[0]), Math.min(a[1], b[1])]
  return from < to ? (from + to) / 2 : (a[0] + a[1]) / 2
}
