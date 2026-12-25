<script setup lang="ts">
import type { Node, Operation, StyleRule } from '@onesight/core'
import { setStyle } from '@onesight/core'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { Bases, Held, Kind } from './box-values'
import { FAMILIES, changeOf, lengthOf, partsFor, pixelsOf, snapTo, splitValue, tokensFor, valueOf, valuesIn } from './box-values'
import type { Fluid } from './fluid'
import { argumentsOf, fluidTo, measureOn } from './fluid'
import type { Rendered } from './rendered'
import type { Target } from './rules'
import { keyOf, ruleGiving } from './rules'

const props = defineProps<{
  node: Node & { type: 'element' }
  root: Node | undefined
  /** The element in the canvas. */
  element: Element
  /** As saved, without the change in course. */
  css: string
  tokens: string
  rendered: Rendered
  /** The rule that the user chose in the panel, if any. */
  rule: string | undefined
  /** Query for the changes, if they are not for every width. */
  media: string | undefined
  /** Changes when the canvas may have moved. */
  layout: object
  /** Pixels on the screen for each one of the design. */
  zoom: number
}>()
const emit = defineEmits<{
  /** The styles with a change that is not saved yet, or `undefined` to go back. */
  preview: [css: string | undefined]
  save: [op: Operation]
  hint: [text: string]
}>()

interface Handle {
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

const ARROWS = 'M1 10 7 4v4h6V4l6 6-6 6v-4H7v4z'
/** The size is a bar on the edge, and the text has its own signs. */
const BAR = { path: 'M7 2h6v16H7z', isUpright: false }
const SHAPES: Partial<Record<Kind, { path: string; isUpright: boolean }>> = {
  width: BAR, 'max-width': BAR, height: BAR, 'min-height': BAR,
  'font-size': { path: 'M8 2h4l6 16h-4l-1.3-4H7.3L6 18H2zM10 6l-1.7 5h3.4z', isUpright: true },
  'line-height': { path: 'M2 3h16v3H2zM2 14h16v3H2zM10 7l3 3-3 3-3-3z', isUpright: true },
}
const CORNERS = ['top left', 'top right', 'bottom right', 'bottom left']
const SIDES = ['top', 'right', 'bottom', 'left']
/** Under this size there is no room inside for the handles. */
const ROOMY = 72
const isMac = /Mac|iP(?:hone|ad)/.test(navigator.platform)

const held = ref<Held>({ shift: false, ctrl: false, alt: false })
const hovered = ref<string>()
const focused = ref<string>()

const styleOf = (element: Element): CSSStyleDeclaration => element.ownerDocument.defaultView!.getComputedStyle(element)
const px = (value: string): number => Number.parseFloat(value) || 0

const sizes = computed<Bases>(() => {
  void props.layout
  const { element } = props
  const parent = element.parentElement
  const outer = parent && styleOf(parent)
  const around = parent && outer ? parent.clientWidth - px(outer.paddingLeft) - px(outer.paddingRight) : 0
  return { root: px(styleOf(element.ownerDocument.documentElement).fontSize), own: px(styleOf(element).fontSize), around }
})
/** The `em` of a font size is the one of the parent. */
function basesFor(kind: Kind): Bases {
  const parent = props.element.parentElement
  return kind === 'font-size' && parent ? { ...sizes.value, own: px(styleOf(parent).fontSize) } : sizes.value
}

const handles = computed<Handle[]>(() => {
  void props.layout
  const { element } = props
  // The handles have the same size on the screen with any zoom.
  const unit = 1 / props.zoom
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
    if (part !== 1 && !held.value.shift && active.value?.key !== `radius-${part}`) continue
    const written = style.getPropertyValue(FAMILIES.radius.parts[part]!).split(' ')[0]!
    const pixels = Math.min(max, written.endsWith('%') ? (px(written) / 100) * box.width : px(written))
    const [x, y] = [part === 0 || part === 3 ? 1 : -1, part < 2 ? 1 : -1] as const
    const offset = isRoomy ? Math.max(pixels, 16 * unit) : -12 * unit
    found.push({
      key: `radius-${part}`, kind: 'radius', part, label: held.value.shift ? `Radius ${corner}` : 'Radius', pixels, max, direction: [x, y],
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
  const isShown = (kind: Kind): boolean => !held.value.shift || active.value?.key === kind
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
})

interface Change {
  readonly key: string
  readonly handle: Handle
  readonly target: Target
  readonly declarations: StyleRule['declarations']
  /** What the rule sets now for this handle. */
  readonly written: string | undefined
  readonly fluid: Fluid
}

function ruleFor({ kind, part }: Pick<Handle, 'kind' | 'part'>): Omit<Change, 'key' | 'handle'> {
  const found = ruleGiving(props, (declarations) =>
    valuesIn(kind, declarations)[part] !== undefined || ((kind === 'font-size' || kind === 'line-height') && declarations.has('font')))
  const fluid: Fluid = {
    measure: measureOn(props.element, FAMILIES[kind].parts[part]!),
    write: (pixels, before) => valueOf(kind, pixels, before, basesFor(kind)),
  }
  return { ...found, written: valuesIn(kind, found.declarations)[part], fluid }
}

/** The change in course. It is seen in the canvas and saved when it ends. */
const active = shallowRef<Change & { readonly value: string }>()
let latest: Record<string, string | null> | undefined

const begin = (handle: Handle): Change => ({ key: handle.key, handle, ...ruleFor(handle) })

function show(change: Change, value: string, keys: Pick<Held, 'shift' | 'ctrl'>): void {
  const { handle: { kind, part }, declarations, target: { selector, media } } = change
  const written = splitValue(value)
  latest = {}
  if (written.length > 1) {
    // Typed as in CSS, with a value for each part.
    latest = changeOf(kind, declarations, FAMILIES[kind].parts.map((_, index) => index), '0')
    latest[FAMILIES[kind].shorthand] = value
  } else {
    latest = changeOf(kind, declarations, partsFor(kind, part, keys), value)
  }
  active.value = { ...change, value }
  emit('preview', setStyle(props.css, selector, media, latest))
}

function finish(isSaved: boolean): void {
  const change = active.value
  active.value = undefined
  if (!change || !latest) return
  const isSame = Object.entries(latest).every(([property, value]) => (change.declarations.get(property) ?? null) === value)
  if (!isSaved || isSame) return emit('preview', undefined)
  const { selector, media } = change.target
  emit('save', { op: 'setStyle', selector, ...(media !== undefined && { media }), declarations: latest })
}

/** The value for some pixels: a token if there is one near, unless Alt is held. */
function valueFor({ handle, written, fluid }: Change, pixels: number, isFree: boolean): string {
  // It has to keep following the screen.
  const adapted = written && argumentsOf(written) && fluidTo(written, Math.min(handle.max, Math.max(handle.min ?? 0, pixels)), fluid)
  if (adapted) return adapted
  const amount = Math.min(handle.max, Math.max(handle.min ?? 0, pixels))
  const bases = basesFor(handle.kind)
  const token = isFree ? undefined : snapTo(amount, tokensFor(handle.kind, props.tokens, bases))
  return token?.reference ?? valueOf(handle.kind, amount, written, bases)
}

let pull: { change: Change; x: number; y: number; at: { x: number; y: number }; isMoved: boolean } | undefined

function onPointerdown(event: PointerEvent, handle: Handle): void {
  if (event.button !== 0) return
  // Ctrl and a click is the right button on a Mac.
  event.preventDefault()
  const element = event.currentTarget as HTMLElement
  element.focus()
  element.setPointerCapture(event.pointerId)
  editing.value = undefined
  const { clientX: x, clientY: y } = event
  pull = { change: begin(handle), x, y, at: { x, y }, isMoved: false }
}

function onPointermove(event: PointerEvent): void {
  if (!pull) return
  pull.at = { x: event.clientX, y: event.clientY }
  followPointer()
}

function followPointer(): void {
  if (!pull) return
  const { change, x, y, at } = pull
  const [dx, dy] = [(at.x - x) / props.zoom, (at.y - y) / props.zoom]
  if (!pull.isMoved && Math.hypot(at.x - x, at.y - y) < 3) return
  pull.isMoved = true
  const [towardsX, towardsY] = change.handle.direction
  const along = (dx * towardsX + dy * towardsY) / (Math.abs(towardsX) + Math.abs(towardsY))
  show(change, valueFor(change, change.handle.pixels + along, held.value.alt), held.value)
}

function onPointerup(handle: Handle): void {
  const isClick = pull && !pull.isMoved
  pull = undefined
  if (isClick) void edit(handle)
  else finish(true)
}

function cancel(): void {
  pull = undefined
  finish(false)
}

const editing = shallowRef<{ change: Change; text: string; isWrong: boolean }>()
const input = ref<HTMLInputElement[]>()
const buttons = ref<HTMLButtonElement[]>()

/** Opens the field of a handle, with its value or with the first key that was typed. */
async function edit(handle: Handle, typed?: string): Promise<void> {
  const change = begin(handle)
  editing.value = { change, text: typed ?? change.written ?? valueOf(handle.kind, handle.pixels, undefined, basesFor(handle.kind)), isWrong: false }
  await nextTick()
  const field = input.value?.[0]
  field?.focus()
  if (typed === undefined) field?.select()
}

function onInput(event: Event): void {
  if (editing.value) editing.value = { ...editing.value, text: (event.currentTarget as HTMLInputElement).value, isWrong: false }
}

/** Saves what was typed, and tells whether it could. */
function commit(keys: Pick<Held, 'shift' | 'ctrl'>): boolean {
  if (!editing.value) return true
  const { change, text } = editing.value
  const { kind } = change.handle
  // A number alone takes the unit that the value had.
  const typed = text.trim()
  const unit = /[\d.](rem|em)$/.exec(change.written ?? '')?.[1] ?? (kind === 'line-height' ? '' : 'px')
  const value = /^-?\d*\.?\d+$/.test(typed) ? (Number(typed) === 0 ? '0' : `${typed}${unit}`) : typed
  if (value !== '' && !CSS.supports(FAMILIES[kind].shorthand, value)) {
    editing.value = { ...editing.value, isWrong: true }
    return false
  }
  editing.value = undefined
  if (value === '') return true
  show(change, value, keys)
  finish(true)
  return true
}

const buttonOf = (key: string): HTMLButtonElement | undefined => buttons.value?.find((button) => button.dataset.handle === key)

function onFieldKeydown(event: KeyboardEvent): void {
  event.stopPropagation()
  const key = editing.value?.change.key
  if (!key || event.isComposing) return
  if (event.key === 'Escape') {
    editing.value = undefined
    buttonOf(key)?.focus()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    if (commit({ shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey })) buttonOf(key)?.focus()
  } else if (event.key === 'Tab') {
    event.preventDefault()
    const order = handles.value.map((handle) => handle.key)
    const next = order[(order.indexOf(key) + (event.shiftKey ? -1 : 1) + order.length) % order.length]!
    if (commit({ shift: false, ctrl: false })) buttonOf(next)?.focus()
  }
}

function onKeydown(event: KeyboardEvent, handle: Handle): void {
  const { key } = event
  if (key === 'Escape') {
    // While pulling, it only stops that. Otherwise the selection goes too.
    if (!pull && !active.value) return
    event.stopPropagation()
    return cancel()
  }
  const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[key]
  if (step !== undefined && !event.altKey) {
    event.preventDefault()
    event.stopPropagation()
    const change = active.value ?? begin(handle)
    const now = active.value ? pixelsOf(active.value.value, basesFor(handle.kind)) ?? handle.pixels : handle.pixels
    return show(change, valueFor(change, Math.round(now) + step, true), held.value)
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (key === 'Enter' || key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    void edit(handle)
  } else if (key === 'Delete' || key === 'Backspace') {
    // These keys delete the element when no handle has the focus.
    event.preventDefault()
    event.stopPropagation()
  } else if (/^[\w.\-]$/.test(key)) {
    event.preventDefault()
    event.stopPropagation()
    void edit(handle, key)
  }
}

/** Holding an arrow is one change, which ends with the key. */
function onKeyup(event: KeyboardEvent): void {
  if (!pull && active.value && /^(?:Arrow|Page)/.test(event.key)) finish(true)
}

function onBlur(): void {
  focused.value = undefined
  if (!pull && active.value) finish(true)
}

function onModifier(event: KeyboardEvent): void {
  const { shiftKey: shift, altKey: alt } = event
  held.value = { shift, ctrl: event.ctrlKey || event.metaKey, alt }
  if (!pull) return
  // On its own, Alt opens the menu of some browsers.
  if (event.key === 'Alt') event.preventDefault()
  followPointer()
}
const release = (): void => { held.value = { shift: false, ctrl: false, alt: false } }

onMounted(() => {
  window.addEventListener('keydown', onModifier, true)
  window.addEventListener('keyup', onModifier, true)
  window.addEventListener('blur', release)
})
onUnmounted(() => {
  window.removeEventListener('keydown', onModifier, true)
  window.removeEventListener('keyup', onModifier, true)
  window.removeEventListener('blur', release)
  emit('hint', '')
  if (active.value) emit('preview', undefined)
})

const pointed = computed(() => {
  const key = pull?.change.key ?? active.value?.key ?? hovered.value ?? focused.value
  return handles.value.find((handle) => handle.key === key)
})
const label = computed(() => {
  const handle = pointed.value
  if (!handle || editing.value) return undefined
  const { target, written } = active.value ?? ruleFor(handle)
  const value = active.value?.value ?? written ?? `${Math.round(handle.pixels)}px`
  const count = props.rendered.matching(target.selector).length
  return { handle, value, selector: keyOf(target), count }
})

/** Beside the handle and out of the element, so that it does not cover what changes. */
function besideOf({ kind, left: x0, top: y0, direction }: Handle): Record<string, string> {
  const [left, top] = [x0 * props.zoom, y0 * props.zoom]
  const clientWidth = props.element.ownerDocument.documentElement.clientWidth * props.zoom
  let [x, y] = kind === 'gap' ? [0, 1] : [-direction[0], -direction[1]]
  // Without room there, above or below.
  if ((x < 0 && left < 240) || (x > 0 && left > clientWidth - 240)) [x, y] = [0, y || 1]
  if (y < 0 && top < 90) y = 1
  const move = (side: number): string => `calc(-50% + ${side} * (50% + 14px))`
  return { left: `${left}px`, top: `${top}px`, transform: `translate(${move(x)}, ${move(y)})` }
}

watch(() => pointed.value?.kind, (kind) => {
  const { shift, ctrl } = { shift: 'Shift', ctrl: isMac ? 'Cmd' : 'Ctrl' }
  const keys: Partial<Record<Kind, string[]>> = {
    radius: [`${shift}: only this corner`, `${shift}+${ctrl}: and the opposite`],
    padding: [`${shift}: the four sides`, `${ctrl}: and the opposite`],
    gap: [`${shift}: only this direction`],
  }
  const parts = kind && (keys[kind] ?? [])
  emit('hint', parts ? ['Pull, or type a value', ...parts, 'Alt: any size'].join('  ·  ') : '')
})
</script>

<template>
  <div class="handles">
    <button
      v-for="handle in handles" :key="handle.key" ref="buttons" type="button" class="handle" :class="handle.kind"
      role="slider" :data-handle="handle.key" :aria-label="handle.label" :aria-valuenow="Math.round(handle.pixels)" aria-valuemin="0"
      :aria-valuetext="`${Math.round(handle.pixels)} pixels`"
      :style="{ left: `${handle.left * zoom}px`, top: `${handle.top * zoom}px`, '--turn': `${SHAPES[handle.kind]?.isUpright ? 0 : Math.atan2(handle.direction[1], handle.direction[0])}rad` }"
      @pointerdown="onPointerdown($event, handle)" @pointermove="onPointermove" @pointerup="onPointerup(handle)" @pointercancel="cancel"
      @pointerenter="hovered = handle.key" @pointerleave="hovered = undefined" @contextmenu.prevent
      @focus="focused = handle.key" @blur="onBlur" @keydown="onKeydown($event, handle)" @keyup="onKeyup"
    >
      <svg viewBox="0 0 20 20" aria-hidden="true"><path :d="SHAPES[handle.kind]?.path ?? ARROWS" /></svg>
    </button>
    <p v-if="label" class="amount" :style="besideOf(label.handle)">
      <strong>{{ label.value }}</strong> {{ label.handle.label }}
      <small>{{ label.selector }}{{ label.count > 1 ? ` · changes ${label.count} nodes` : '' }}</small>
    </p>
    <template v-for="handle in handles" :key="handle.key">
      <label v-if="editing?.change.key === handle.key" class="amount field" :style="besideOf(handle)">
        {{ handle.label }}
        <input
          ref="input" :value="editing.text" :aria-invalid="editing.isWrong" autocomplete="off" spellcheck="false" list="handle-tokens"
          @input="onInput" @keydown="onFieldKeydown" @blur="commit({ shift: false, ctrl: false })"
        >
        <datalist id="handle-tokens">
          <option v-for="token in tokensFor(handle.kind, tokens, sizes)" :key="token.reference" :value="token.reference">{{ token.pixels }}px</option>
        </datalist>
        <small v-if="editing.isWrong" role="alert">Not a value for {{ FAMILIES[handle.kind].shorthand }}.</small>
      </label>
    </template>
  </div>
</template>
