<script setup lang="ts">
import type { Node, Operation } from '@onesight/core'
import { setStyle } from '@onesight/core'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { lengthOf, splitValue } from './box-values'
import { fluidTo, measureOn, splitArguments } from './fluid'
import GradientEditor from './GradientEditor.vue'
import { parseGradient } from './gradient'
import type { Rendered } from './rendered'
import type { Pseudo, Target } from './rules'
import { activeRules, keyOf, ownSelector, ruleGiving, withoutPseudo } from './rules'
import type { Page } from './settings'
import type { Decoration } from './decor'
import { decorations, holderFor } from './decor'
import { backgroundImage } from './settings'
import type { Field, Option } from './menu'
import { PARTED, SIDES, columns, itemsFor, nameOf } from './menu'
import { lightOf } from './shade'
import ShadeEditor from './ShadeEditor.vue'
import { colorsOf } from './styles'
import TypedInput from './TypedInput.vue'

const props = defineProps<{
  node: Node & { type: 'element' }
  root: Node | undefined
  /** The element in the canvas. */
  element: Element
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
  /** Whether the site has a place for its images. */
  hasImages: boolean
}>()
const emit = defineEmits<{
  /** The styles with a change that is not saved yet, or `undefined` to go back. */
  preview: [css: string | undefined]
  save: [ops: readonly Operation[]]
  /** Give the element a class of its own, for the next changes. */
  alone: []
  /** Ask for an image of the site. */
  image: [current: string | undefined, use: (src: string) => void]
}>()

/** The side or the corner that is changed, or all of them. */
const side = ref<number>()
const computedOf = (name: Pseudo | undefined): CSSStyleDeclaration => props.element.ownerDocument.defaultView!.getComputedStyle(props.element, name)
/** The box that is changed: the element, or one that its styles add to it. */
const pseudo = ref<Pseudo>()
const styled = computed(() => ({ ...props, pseudo: pseudo.value }))
const boxesNow = (): Pseudo[] => (['::before', '::after'] as const).filter((name) => !['none', 'normal'].includes(computedOf(name).content))
/** The boxes of the element, and how it holds them, without what is being tried. */
const boxes = shallowRef(boxesNow())
const holdingNow = (): Pick<CSSStyleDeclaration, 'position' | 'isolation' | 'zIndex'> => {
  const { position, isolation, zIndex } = computedOf(undefined)
  return { position, isolation, zIndex }
}
let holding = holdingNow()
watch(boxes, (found) => { if (pseudo.value && !found.includes(pseudo.value)) setBox(undefined) })
function setBox(name: Pseudo | undefined): void {
  pseudo.value = pseudo.value === name ? undefined : name
  if (open.value) leave()
  else goBack()
}
/** Draws a line around a box, which the canvas cannot select. */
function showBox(name: Pseudo): void {
  const selector = activeRules(props.css, props.element, name).at(-1)?.selector ?? ownSelector(props.node, props.root) + name
  emit('preview', setStyle(props.css, selector, undefined, { outline: '3px dashed #e8490f !important', 'outline-offset': '-3px !important' }))
}

/** With the color that the design has for what stands out, if its name says so. */
const decor = computed(() => {
  const all = colorsOf(props.tokens, computedOf(undefined))
  return decorations((all.find(({ reference }) => /accent|primary|brand/.test(reference)) ?? all[0])?.reference ?? 'currentColor')
})
/** The rules for a new box, in every width: in one of them it would have no styles in the others. */
function operationsFor(decoration: Decoration): (Operation & { op: 'setStyle' })[] {
  const name = boxes.value.includes('::before') ? '::after' : '::before'
  const every = { ...props, media: undefined }
  const holder = holderFor(decoration, holding)
  const own = ruleGiving(every, () => false).target.selector
  return [
    ...Object.keys(holder).length > 0 ? [{ op: 'setStyle' as const, selector: own, declarations: holder }] : [],
    { op: 'setStyle', selector: (splitArguments(own) ?? [own]).map((part) => part + name).join(', '), declarations: decoration.declarations },
  ]
}
const styledWith = (ops: readonly (Operation & { op: 'setStyle' })[]): string =>
  ops.reduce((css, { selector, media, declarations }) => setStyle(css, selector, media, declarations), props.css)
function tryDecoration(decoration: Decoration): void {
  isTrying = true
  emit('preview', styledWith(operationsFor(decoration)))
}
async function addDecoration(decoration: Decoration): Promise<void> {
  const ops = operationsFor(decoration)
  const name = ops.at(-1)!.selector.endsWith('::before') ? '::before' : '::after'
  isTrying = false
  emit('save', ops)
  leave()
  // It is what will be changed next.
  const stop = watch(boxes, (found) => {
    if (!found.includes(name)) return
    stop()
    if (!pseudo.value) setBox(name)
  }, { immediate: true, flush: 'post' })
}
/** Takes the box away, with its rules if they are only for it. */
function removeBox(name: Pseudo): void {
  const ops = activeRules(props.css, props.element, name).map(({ selector, media, declarations }): Operation & { op: 'setStyle' } => {
    const isAlone = (splitArguments(selector) ?? [selector]).every((part) => part.endsWith(name))
    return isAlone
      ? { op: 'setStyle', selector, ...(media !== undefined && { media }), declarations: Object.fromEntries([...declarations.keys()].map((property) => [property, null])) }
      : { op: 'setStyle', selector: ownSelector(props.node, props.root) + name, declarations: { content: 'none' } }
  })
  setBox(undefined)
  // If they are of the site, it is only hidden here.
  emit('save', ops.length > 0 ? ops : [{ op: 'setStyle', selector: ownSelector(props.node, props.root) + name, declarations: { content: 'none' } }])
}

const items = computed(() => {
  void props.layout
  // Another component sets its own styles, also if its element has none of them.
  if (props.node.name.includes('-')) return []
  return itemsFor({ element: props.element, style: styleNow(), tokens: props.tokens, pseudo: pseudo.value, boxes: boxes.value, side: side.value })
})

/** The color under the pointer. */
const pointed = ref<string>()
const openName = ref<string>()
const open = computed(() => items.value.find(({ name }) => name === openName.value))
const menu = useTemplateRef<HTMLElement>('menu')
const panel = useTemplateRef<HTMLElement>('panel')

const styleNow = (): CSSStyleDeclaration => computedOf(pseudo.value)
function looksLike(style: CSSStyleDeclaration): Record<string, string> {
  if (style.display.includes('flex')) return { display: 'flex', 'flex-direction': style.flexDirection }
  const isSplit = style.display.includes('grid') && splitValue(style.gridTemplateColumns).length > 1
  return { display: 'grid', 'grid-template-columns': isSplit ? '1fr 1fr' : '1fr' }
}
const shown = computed(() => {
  void props.layout
  void props.css
  const style = styleNow()
  const read = (property: string): string => style.getPropertyValue(property)
  return {
    of: new Map(items.value.flatMap(({ fields }) => fields.map((field) => [field.name, /^background-(?:size|position)$/.test(field.shown) ? splitArguments(read(field.shown))?.at(-1) ?? '' : read(field.shown)]))),
    background: read('background'), color: read('color'), weight: read('font-weight'),
    hasBorder: read('border-top-style') !== 'none' && read('border-top-width') !== '0px' && read('border-top-color') !== 'rgba(0, 0, 0, 0)',
    layout: looksLike(style),
    border: `${Math.min(4, Number.parseFloat(read('border-top-width')))}px ${read('border-top-style')} ${read('border-top-color')}`,
  }
})
const colors = computed(() => (open.value ? colorsOf(props.tokens, styleNow()) : []))

/** As it is written for every width. */
function photoOf(): string | undefined {
  const { declarations } = ruleGiving({ ...styled.value, media: undefined, rule: undefined }, backgroundImage.gives)
  const found = backgroundImage.read(declarations, { isColor: () => false, isBorderless: false, isSized: false, photo: undefined })
  return found !== undefined && /^url\(/.test(found) ? found : undefined
}
function readPage(): Page {
  const style = styleNow()
  return {
    isColor: (value) => CSS.supports('color', /^var\((--[\w-]+)\)$/.exec(value)?.[1] ? style.getPropertyValue(nameOf(value)).trim() : value),
    isBorderless: (side.value === undefined ? SIDES : [SIDES[side.value]!]).every((name) => style.getPropertyValue(`border-${name}-style`) === 'none'),
    isSized: style.backgroundSize !== 'auto',
    photo: photoOf(),
  }
}
/** As the element is without what is being tried, which would seem to be there already. */
const page = shallowRef(readPage())
let isTrying = false
watch(() => [props.layout, props.css, props.element, side.value, pseudo.value], () => {
  if (isTrying) return
  page.value = readPage()
  holding = holdingNow()
  const found = boxesNow()
  if (found.join() !== boxes.value.join()) boxes.value = found
})

interface State {
  readonly target: Target
  readonly declarations: ReadonlyMap<string, string>
  /** As it is in the rule. */
  readonly written: string
  readonly canRemove: boolean
}
const states = computed(() => new Map(open.value?.fields.map(({ name, setting }): [string, State] => {
  const { target, declarations } = ruleGiving(styled.value, setting.gives)
  const canRemove = Object.keys(setting.remove(declarations, page.value)).length > 0
  return [name, { target, declarations, written: setting.read(declarations, page.value) ?? '', canRemove }]
})))
const rules = computed(() => {
  const added = open.value?.name === 'Decoration' ? [ruleGiving({ ...props, media: undefined }, () => false).target] : [...states.value.values()].map(({ target }) => target)
  const targets = new Map(added.map((target) => [keyOf(target), target]))
  return [...targets].map(([key, { selector }]) => ({ key, count: props.rendered.matching(withoutPseudo(selector)).length }))
})
const isShared = computed(() => rules.value.some(({ count }) => count > 1))

/** The operation that gives a value, or removes it if it is empty. */
function operationFor({ name, setting }: Field, value: string): Operation & { op: 'setStyle' } | undefined {
  // The fields follow the layout, also while it is tried: the pointer can leave one that is gone.
  const state = states.value.get(name)
  if (!state) return undefined
  const { target: { selector, media }, declarations } = state
  const change = value === '' ? setting.remove(declarations, page.value) : setting.write(value, declarations, page.value)
  if (Object.entries(change).every(([property, text]) => (declarations.get(property) ?? null) === text)) return undefined
  return { op: 'setStyle', selector, ...(media !== undefined && { media }), declarations: change }
}

function preview(field: Field, value: string): void {
  const op = operationFor(field, value)
  isTrying = op !== undefined
  emit('preview', op && setStyle(props.css, op.selector, op.media, op.declarations))
}
function goBack(): void {
  isTrying = false
  emit('preview', undefined)
}

/** The field with something typed that is not a value for it. */
const wrong = ref<string>()
function pick(field: Field, value: string): void {
  wrong.value = value !== '' && !CSS.supports(field.setting.property, value) ? field.name : undefined
  if (wrong.value) return
  const op = operationFor(field, value)
  isTrying = false
  if (op) emit('save', [op])
  else goBack()
}
const valueOf = (event: Event): string => (event.currentTarget as HTMLInputElement).value.trim()

/** What the color field of the browser takes. */
function hexOf({ name }: Field): string {
  const [r, g, b] = (shown.value.of.get(name) ?? '').match(/[\d.]+/g) ?? []
  return `#${[r, g, b].map((part) => Math.round(Number(part ?? 0)).toString(16).padStart(2, '0')).join('')}`
}

const isOpacity = ({ shown: property }: Field): boolean => property === 'opacity'
const amountOf = (field: Field): number =>
  Math.round(Number.parseFloat(shown.value.of.get(field.name) ?? '0') * (isOpacity(field) ? 100 : 1))
function amountFor(field: Field, amount: string): string {
  if (isOpacity(field)) return `${Number(amount) / 100}`
  const view = props.element.ownerDocument.defaultView!
  const sizeOf = (element: Element): number => Number.parseFloat(view.getComputedStyle(element).fontSize)
  // The `em` of a font size is the one of the parent.
  const from = field.shown === 'font-size' ? props.element.parentElement ?? props.element : props.element
  const sizes = { root: sizeOf(props.element.ownerDocument.documentElement), own: sizeOf(from) }
  const { written } = states.value.get(field.name)!
  return fluidTo(written, Number(amount), {
    measure: measureOn(props.element, field.shown), write: (pixels, before) => lengthOf(pixels, before, sizes),
  }) ?? lengthOf(Number(amount), written, sizes)
}

/** The address in a `url()`. */
const addressIn = (image: string | undefined): string | undefined => /^url\(\s*(["']?)(.*?)\1\s*\)$/.exec(image ?? '')?.[2]
const image = computed(() => states.value.get('Image')?.written ?? '')
const resolve = (color: string): string => {
  const style = styleNow()
  return color.replace(/var\((--[\w-]+)\)/g, (whole, name: string) => style.getPropertyValue(name).trim() || whole)
}
/** The color of the element if its text can be read on it, or else the opposite of the text. */
const shadeColor = computed(() => {
  const text = lightOf(shown.value.color) ?? 0
  const own = lightOf(shown.value.of.get('Background') ?? '')
  const written = states.value.get('Background')?.written ?? ''
  if (own !== undefined && Math.abs(own - text) > 0.5) return page.value.isColor(written) && written !== '' ? written : shown.value.of.get('Background')!
  return text > 0.5 ? '#000' : '#fff'
})
function chooseImage(field: Field): void {
  goBack()
  emit('image', addressIn(image.value), (src) => pick(field, `url("${src.replaceAll('"', '%22')}")`))
}
/** From the color that it has to another one of the project. */
function startGradient(field: Field): void {
  const written = states.value.get('Background')!.written
  const now = page.value.isColor(written) && written !== 'transparent' ? written : undefined
  const from = now ?? colors.value[0]?.reference ?? '#1f5fd0'
  const to = colors.value.find(({ reference, value }) => reference !== from && value !== resolve(from))?.reference ?? '#7ab8ff'
  pick(field, `linear-gradient(135deg, ${from}, ${to})`)
}

const isPressed = ({ name }: Field, { value, computed: told }: Option): boolean =>
  (told !== undefined && shown.value.of.get(name) === told) ||
  // The browser gives the columns in pixels.
  (name === 'Columns' && splitValue(shown.value.of.get(name) ?? '').length === [1, 2, 3, 4].find((count) => columns(count) === value)) || states.value.get(name)!.written === value || shown.value.of.get(name) === value

/* Where it goes. It stays there while it is open, although the element changes its size. */
interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
const box = shallowRef<Box>({ left: 0, top: 0, right: 0, bottom: 0 })
/** The part of the design in view. */
const view = shallowRef<Box>(box.value)
const panelHeight = ref(0)
const barWidth = ref(350)

function look(): void {
  const canvas = menu.value?.closest('.canvas')
  const sheet = menu.value?.closest('.sheet')
  if (!canvas || !sheet) return
  barWidth.value = menu.value!.querySelector<HTMLElement>('.quick-bar')!.offsetWidth
  const [outer, inner] = [canvas.getBoundingClientRect(), sheet.getBoundingClientRect()]
  const [left, top] = [outer.left - inner.left, outer.top - inner.top]
  view.value = { left, top, right: left + canvas.clientWidth, bottom: top + canvas.clientHeight }
  if (open.value) return
  const { left: x, top: y, right, bottom } = props.element.getBoundingClientRect()
  const { zoom } = props
  box.value = { left: x * zoom, top: y * zoom, right: right * zoom, bottom: bottom * zoom }
}
watch(() => [props.layout, props.element, props.zoom], look, { flush: 'post' })

const BAR = 36
const PANEL = 264
/** Room for the handles around the element. */
const AROUND = 28
/** Under a small one, the handle of its height is further. */
const UNDER = 52

const bar = computed(() => {
  const { left, top, bottom } = box.value
  const above = top - BAR - AROUND
  const below = bottom + UNDER
  const isBelow = above < view.value.top && below + BAR <= view.value.bottom
  const inside = Math.max(top, view.value.top) + 8
  const x = Math.max(view.value.left + 4, Math.min(left, view.value.right - barWidth.value - 4))
  return { x, y: above >= view.value.top ? above : isBelow ? below : inside, isBelow }
})
/** Next to the bar, and off the element if there is room: what changes has to be seen. */
const place = computed(() => {
  const { x, y, isBelow } = bar.value
  const { left, top, right, bottom } = box.value
  const height = panelHeight.value
  const limit = view.value
  const beside = Math.max(limit.top + 4, Math.min(top, limit.bottom - height - 4))
  const under = isBelow || y > bottom ? y + BAR + 4 : bottom + UNDER
  const over = isBelow ? top - AROUND - height : Math.min(y, top) - height - 4
  const spots = [
    ...isBelow ? [{ x, y: under }, { x, y: over }] : [{ x, y: over }, { x, y: under }],
    { x: right + AROUND, y: beside }, { x: left - AROUND - PANEL, y: beside },
  ]
  const fits = (spot: { x: number; y: number }): boolean =>
    spot.y >= limit.top && spot.y + height <= limit.bottom && spot.x >= limit.left && spot.x + PANEL <= limit.right
  return spots.find(fits) ?? { x, y: Math.max(limit.top + 4, Math.min(y + BAR + 4, limit.bottom - height - 4)) }
})
const at = ({ x, y }: { x: number; y: number }): Record<string, string> => ({ left: `${x}px`, top: `${y}px` })

// A new image has more to choose.
watch(() => [open.value?.fields.length, image.value], () => { panelHeight.value = panel.value?.offsetHeight ?? 0 }, { flush: 'post' })

async function toggle(name: string): Promise<void> {
  side.value = undefined
  openName.value = openName.value === name ? undefined : name
  wrong.value = undefined
  goBack()
  await nextTick()
  panelHeight.value = panel.value?.offsetHeight ?? 0
  look()
  await nextTick()
  const first = panel.value?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? panel.value?.querySelector<HTMLElement>('button, input')
  first?.focus({ preventScroll: true })
}
function leave(): void {
  openName.value = undefined
  wrong.value = undefined
  goBack()
  void nextTick(look)
}
function close(): void {
  const name = openName.value
  leave()
  menu.value?.querySelector<HTMLElement>(`[data-item="${name}"]`)?.focus({ preventScroll: true })
}

function onKeydown(event: KeyboardEvent): void {
  // Those tools are for the selected element, and so are the keys.
  if ((event.target as Element).closest('.node-tools')) return
  // Its keys are not for the selected element: Delete, or Alt and an arrow.
  if (event.ctrlKey || event.metaKey) return
  if (event.key === 'Escape') {
    if (!open.value) return
    close()
  }
  if (event.key.toLowerCase() !== 'w') event.stopPropagation()
}
function onPointerdown(event: PointerEvent): void {
  const target = event.target as Element
  // An image is being chosen for it.
  if (open.value && !menu.value?.contains(target) && !target.closest('dialog')) leave()
}
/** `W`, as in spriteman. */
function onShortcut(event: KeyboardEvent): void {
  const isTyping = event.target instanceof Element && event.target.closest('input:not([type="range"]), textarea, select') !== null
  if (isTyping || event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() !== 'w') return
  event.preventDefault()
  if (open.value) close()
  else if (items.value[0]) void toggle(items.value[0].name)
}

let canvas: Element | null = null
onMounted(() => {
  look()
  canvas = menu.value!.closest('.canvas')
  canvas?.addEventListener('scroll', look)
  window.addEventListener('resize', look)
  window.addEventListener('pointerdown', onPointerdown)
  window.addEventListener('keydown', onShortcut)
})
onUnmounted(() => {
  canvas?.removeEventListener('scroll', look)
  window.removeEventListener('resize', look)
  window.removeEventListener('pointerdown', onPointerdown)
  window.removeEventListener('keydown', onShortcut)
  if (open.value) goBack()
})
</script>

<template>
  <div ref="menu" class="quick" role="group" aria-label="Quick styles" @keydown="onKeydown">
    <div class="quick-bar" :style="at(bar)">
      <button
        v-for="(item, index) in items" :key="item.name" type="button" :data-item="item.name" :aria-label="item.name"
        :aria-expanded="open === item" :aria-keyshortcuts="index === 0 ? 'W' : undefined" :data-tip="index === 0 ? `${item.name} (W)` : item.name" @click="toggle(item.name)"
      >
        <span v-if="item.name === 'Background'" class="tool checks"><i :style="{ background: shown.background }"></i></span>
        <span v-else-if="item.name === 'Color'" class="letter" :style="{ '--color': shown.color }">A</span>
        <span v-else-if="item.name === 'Border'" class="tool line" :class="{ has: shown.hasBorder }" :style="shown.hasBorder ? { border: shown.border } : {}"></span>
        <AppIcon v-else-if="item.name === 'Space'" name="space" />
        <span v-else-if="item.name === 'Type'" :style="{ fontWeight: shown.weight }">Aa</span>
        <span v-else-if="item.name === 'Layout'" class="flow" :style="shown.layout"><i></i><i></i><i></i></span>
        <AppIcon v-else-if="item.name === 'Corners'" name="corners" />
        <AppIcon v-else-if="item.name === 'Decoration'" name="decoration" />
        <AppIcon v-else-if="item.name === 'Size'" name="size" />
        <AppIcon v-else-if="item.name === 'Opacity'" name="opacity" />
        <span v-else class="tool card"></span>
      </button>
      <button
        v-for="name in boxes" :key="name" type="button" class="box" :aria-pressed="pseudo === name" :title="`Change ${name} and not the element`"
        @pointerenter="open || showBox(name)" @pointerleave="open || goBack()" @click="setBox(name)"
      >{{ name }}</button>
      <button v-if="pseudo" type="button" class="box" :aria-label="`Remove ${pseudo}`" :title="`Remove ${pseudo}`" @click="removeBox(pseudo)"><AppIcon name="trash" /></button>
      <slot></slot>
    </div>
    <div v-if="open" ref="panel" :key="open.name" class="quick-panel" role="group" :aria-label="open.name" :style="at(place)">
      <div v-if="PARTED[open.name]" class="parts" role="group" :aria-label="PARTED[open.name]!.name">
        <button type="button" aria-label="All" title="All" :aria-pressed="side === undefined" @click="side = undefined"><i class="all"></i></button>
        <button
          v-for="(part, index) in PARTED[open.name]!.parts" :key="part" type="button" :aria-label="`Only ${part}`" :title="`Only ${part}`" :aria-pressed="side === index"
          @click="side = index"
        ><i :class="[open.name === 'Border' ? 'edge' : 'bend', part.replace(' ', '-')]"></i></button>
      </div>
      <fieldset v-for="field in open.fields" :key="field.name">
        <legend>{{ field.name }}</legend>
        <template v-if="field.kind === 'color'">
          <div class="swatches">
            <button
              v-for="color in colors" :key="color.reference" type="button" class="swatch" :style="{ '--color': color.value }"
              :title="nameOf(color.reference)" :aria-label="nameOf(color.reference)" :aria-pressed="states.get(field.name)!.written === color.reference"
              @pointerenter="pointed = nameOf(color.reference); preview(field, color.reference)" @pointerleave="pointed = undefined; goBack()" @click="pick(field, color.reference)"
            ></button>
          </div>
          <small class="dye-name">{{ pointed ?? (states.get(field.name)!.written.startsWith('var(') ? nameOf(states.get(field.name)!.written) : colors.length > 0 ? 'Colors of the design' : 'Add colors in Design to have them here') }}</small>
          <div class="custom">
            <input
              type="color" :aria-label="`Pick: ${field.name}`" :value="hexOf(field)"
              @input="preview(field, valueOf($event))" @change="pick(field, valueOf($event))"
            >
            <TypedInput
              :aria-label="`Value: ${field.name}`" :value="states.get(field.name)!.written" :aria-invalid="wrong === field.name"
              :placeholder="shown.of.get(field.name)" @commit="pick(field, $event)"
            />
            <button type="button" :disabled="!states.get(field.name)!.canRemove" @click="pick(field, '')">Remove</button>
          </div>
          <small v-if="wrong === field.name" role="alert">Not a value for {{ field.setting.property }}.</small>
        </template>
        <template v-else-if="field.kind === 'image'">
          <div class="image-tools">
            <button v-if="hasImages" type="button" :aria-pressed="addressIn(image) !== undefined" @click="chooseImage(field)">Image…</button>
            <button type="button" :aria-pressed="parseGradient(image) !== undefined" @click="parseGradient(image) || startGradient(field)">Gradient</button>
            <button type="button" aria-label="Remove the image" :disabled="!states.get(field.name)!.canRemove" @click="pick(field, '')">Remove</button>
          </div>
          <GradientEditor
            v-if="parseGradient(image)" :value="image" :colors="colors" :resolve="resolve"
            @preview="preview(field, $event)" @back="goBack" @save="pick(field, $event)"
          />
          <small v-else-if="image && addressIn(image) === undefined">It has several layers or positions. Change it as text.</small>
        </template>
        <div v-else-if="field.kind === 'decoration'" class="options decorations">
          <button
            v-for="decoration in decor" :key="decoration.name" type="button" :title="decoration.name" :aria-label="decoration.name"
            @pointerenter="tryDecoration(decoration)" @pointerleave="goBack" @click="addDecoration(decoration)"
          ><span :class="{ flat: !decoration.isPlaced }" aria-hidden="true"><i :style="{ ...decoration.declarations, 'z-index': 'auto', background: 'currentColor' }"></i>{{ decoration.isPlaced ? '' : 'Ag' }}</span></button>
        </div>
        <ShadeEditor
          v-else-if="field.kind === 'shade'" :value="states.get(field.name)!.written" :suggested="shadeColor" :colors="colors"
          @preview="preview(field, $event)" @back="goBack" @save="pick(field, $event)"
        />
        <div v-else-if="field.kind === 'options'" class="options" :class="[field.name.toLowerCase(), { lengths: field.name === 'Sizes' || open.name === 'Space' }]">
          <button
            v-for="option in field.options" :key="option.value" type="button" :title="option.label" :aria-label="option.label"
            :aria-pressed="isPressed(field, option)"
            @pointerenter="preview(field, option.value)" @pointerleave="goBack" @click="pick(field, option.value)"
          >
            <span v-if="field.name === 'Weight'" :style="option.look">Ag</span>
            <span v-else-if="field.name === 'Align'" class="lines" :style="option.look"><i></i><i></i><i></i></span>
            <template v-else-if="field.name === 'Sizes' || open.name === 'Space'"><span aria-hidden="true">{{ option.text }}</span></template>
            <span v-else-if="field.name === 'Shape'" class="corner" :style="option.look"></span>
            <span v-else-if="field.name === 'Fit'" class="photo"><i :style="option.look"></i></span>
            <span v-else-if="field.name === 'Position'" class="dot"></span>
            <span v-else-if="field.name === 'Place'" class="inside"><i :style="option.look"></i></span>
            <span v-else-if="open.name === 'Layout'" class="flow" :style="option.look"><i></i><i></i><i></i><i v-if="field.name === 'Columns'"></i></span>
            <span v-else :class="field.name === 'Shadow' ? 'sample' : 'stroke'" :style="option.look"></span>
          </button>
        </div>
        <label v-else class="range">
          <input
            type="range" :aria-label="field.name" :min="field.min!" :max="Math.max(field.max!, amountOf(field))" :value="amountOf(field)"
            @input="preview(field, amountFor(field, valueOf($event)))" @change="pick(field, amountFor(field, valueOf($event)))"
          >
          <output>{{ amountOf(field) }}{{ isOpacity(field) ? '%' : 'px' }}</output>
        </label>
      </fieldset>
      <footer>
        <small v-for="{ key, count } in rules" :key="key">{{ key }}{{ count > 1 ? ` · changes ${count} nodes` : '' }}</small>
        <button v-if="isShared" type="button" @click="emit('alone')">Only this one</button>
      </footer>
    </div>
  </div>
</template>
