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
import type { Page, Setting } from './settings'
import type { Decoration } from './decor'
import { decorations, holderFor, placeInside } from './decor'
import { aroundImage, background, backgroundImage, border, imageShade, single, space } from './settings'
import type { ValueKind } from './design'
import { offeredFor, shortLength } from './design'
import { lightOf } from './shade'
import ShadeEditor from './ShadeEditor.vue'
import { colorsOf, shadowsOf } from './styles'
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

interface Option {
  readonly value: string
  readonly label: string
  /** How the button shows it. */
  readonly look: Readonly<Record<string, string>>
  /** How the browser tells it, if it is not as it is written. */
  readonly computed?: string
  /** Instead of a drawing. */
  readonly text?: string
}
interface Field {
  readonly name: string
  readonly kind: 'color' | 'image' | 'shade' | 'options' | 'range' | 'decoration'
  readonly setting: Setting
  /** Where the browser tells the value. */
  readonly shown: string
  readonly options?: readonly Option[]
  readonly min?: number
  readonly max?: number
}
interface Item {
  readonly name: string
  readonly fields: readonly Field[]
}

const options = (values: readonly (string | readonly [string, string])[], look: (value: string) => Record<string, string>): Option[] =>
  values.map((value) => (typeof value === 'string' ? [value, value] as const : value)).map(([value, label]) => ({ value, label, look: look(value) }))

const PLACES = ['left', 'center', 'right'].flatMap((x, column) => ['top', 'center', 'bottom'].map((y, row) => ({ x, y, column, row })))
  .sort((a, b) => a.row - b.row)
const PHOTO: readonly Field[] = [
  { name: 'Shade', kind: 'shade', setting: imageShade, shown: 'background-image' },
  {
    name: 'Fit', kind: 'options', setting: aroundImage('background-size'), shown: 'background-size',
    options: options([['cover', 'Fill'], ['contain', 'Fit'], ['auto', 'Repeat']], (value) => (
      value === 'cover' ? { inset: '0' } : value === 'contain' ? { inset: '0 28%' } : { inset: '0', background: 'repeating-conic-gradient(currentColor 0 25%, transparent 0 50%) 0 0 / 8px 8px' })),
  },
  {
    name: 'Position', kind: 'options', setting: aroundImage('background-position'), shown: 'background-position',
    options: PLACES.map(({ x, y, column, row }) => ({
      value: x === y ? 'center' : `${x} ${y}`, label: x === y ? 'Center' : `${y} ${x}`.replace(/^./, (letter) => letter.toUpperCase()), look: {}, computed: `${column * 50}% ${row * 50}%`,
    })),
  },
]
/** Whether the browser has one image, maybe with a shade over it. */
function isPhoto(style: CSSStyleDeclaration): boolean {
  const layers = splitArguments(style.backgroundImage) ?? []
  return layers.at(-1)!.startsWith('url(') && (layers.length === 1 || (layers.length === 2 && layers[0]!.startsWith('linear-gradient(')))
}
const backgroundOf = (style: CSSStyleDeclaration): Item => ({
  name: 'Background',
  fields: [
    { name: 'Background', kind: 'color', setting: background, shown: 'background-color' },
    { name: 'Image', kind: 'image', setting: backgroundImage, shown: 'background-image' },
    ...isPhoto(style) ? PHOTO : [],
  ],
})
const COLOR: Item = { name: 'Color', fields: [{ name: 'Text color', kind: 'color', setting: single('color'), shown: 'color' }] }
const WEIGHT: Field = {
  name: 'Weight', kind: 'options', setting: single('font-weight'), shown: 'font-weight',
  options: options([['400', 'Regular'], ['500', 'Medium'], ['600', 'Semibold'], ['700', 'Bold']], (value) => ({ 'font-weight': value })),
}
/** The values of the design system for a field or, if there are none, some usual ones. */
function scaleOf(kind: ValueKind, usual: readonly (readonly [string, string])[], look: (length: string) => Record<string, string>, first: readonly (readonly [string, string])[] = [], last: readonly (readonly [string, string])[] = []): Option[] {
  const own = offeredFor(kind, props.tokens, styleNow())
  const option = ([value, label]: readonly [string, string], length = value): Option => ({ value, label, look: look(length), text: shortLength(length) })
  return [...first.map((item) => option(item)), ...own.length > 0 ? own.map(({ name, reference, resolved }) => option([reference, name], resolved)) : usual.map((item) => option(item)), ...last.map((item) => option(item))]
}
const pixels = (...values: number[]): (readonly [string, string])[] => values.map((value) => [`${value}px`, `${value} pixels`])
const typeOf = (): Item => ({
  name: 'Type',
  fields: [
    ...offeredFor('size', props.tokens, styleNow()).length > 0
      ? [{ name: 'Sizes', kind: 'options' as const, setting: single('font-size'), shown: 'font-size', options: scaleOf('size', [], () => ({})) }] : [],
    { name: 'Size', kind: 'range', setting: single('font-size'), shown: 'font-size', min: 8, max: 96 },
    WEIGHT,
    {
      name: 'Align', kind: 'options', setting: single('text-align'), shown: 'text-align',
      options: options([['start', 'Start'], ['center', 'Center'], ['end', 'End']], (value) => ({ 'justify-items': value })),
    },
  ],
})
function cornersOf(): Item {
  const setting = side.value === undefined ? single('border-radius') : space('radius', [side.value])
  const seen = `border-${CORNERS[side.value ?? 0]!.replace(' ', '-')}-radius`
  return {
    name: 'Corners',
    fields: [
      {
        name: 'Shape', kind: 'options', setting, shown: seen,
        options: scaleOf('radius', [['4px', 'Small'], ['8px', 'Medium'], ['16px', 'Large']], (value) => ({ 'border-top-left-radius': value }), [['0px', 'Square']], [['999px', 'Round']]),
      },
      { name: 'Radius', kind: 'range', setting, shown: seen, min: 0, max: 64 },
    ],
  }
}
function spacesOf(style: CSSStyleDeclaration): Item {
  const row = (name: string, setting: Setting, shown: string): Field =>
    ({ name, kind: 'options', setting, shown, options: scaleOf('space', pixels(4, 8, 16, 24, 32, 48), () => ({}), [['0px', 'None']]) })
  return {
    name: 'Space',
    fields: [
      row('Inside, at the sides', space('padding', [3, 1]), 'padding-left'),
      row('Inside, above and below', space('padding', [0, 2]), 'padding-top'),
      ...props.element.childElementCount > 1 && /flex|grid/.test(style.display) ? [row('Between', single('gap'), 'column-gap')] : [],
      row('Outside, above and below', space('margin', [0, 2]), 'margin-top'),
    ],
  }
}
const OPACITY: Item = { name: 'Opacity', fields: [{ name: 'Opacity', kind: 'range', setting: single('opacity'), shown: 'opacity', min: 0, max: 100 }] }
const SIDES = ['top', 'right', 'bottom', 'left'] as const
const CORNERS = ['top left', 'top right', 'bottom right', 'bottom left'] as const
/** The side or the corner that is changed, or all of them. */
const side = ref<number>()
const PARTED: Readonly<Record<string, { readonly name: string; readonly parts: readonly string[] }>> = {
  Border: { name: 'Side', parts: SIDES }, Corners: { name: 'Corner', parts: CORNERS },
}
const borderOf = (): Item => {
  const chosen = side.value === undefined ? undefined : SIDES[side.value]
  const seen = `border-${chosen ?? 'top'}`
  return {
    name: 'Border',
    fields: [
      { name: 'Border color', kind: 'color', setting: border('color', chosen), shown: `${seen}-color` },
      {
        name: 'Width', kind: 'options', setting: border('width', chosen), shown: `${seen}-width`,
        options: options(['1px', '2px', '4px', '8px'], (value) => ({ 'border-top': `${value} solid` })),
      },
      {
        name: 'Line', kind: 'options', setting: border('style', chosen), shown: `${seen}-style`,
        options: options([['none', 'None'], ['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']], (value): Record<string, string> => (value === 'none' ? {} : { 'border-top': `3px ${value}` })),
      },
    ],
  }
}
const SHADOWS = [
  ['0 1px 2px rgb(0 0 0 / 0.2)', 'Small'], ['0 4px 12px rgb(0 0 0 / 0.2)', 'Medium'], ['0 16px 40px rgb(0 0 0 / 0.25)', 'Large'],
] as const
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

const shadow = computed<Item>(() => {
  void props.layout
  const own = shadowsOf(props.tokens, styleNow())
  return {
    name: 'Shadow',
    fields: [
      {
        name: 'Shadow', kind: 'options', setting: single('box-shadow'), shown: 'box-shadow',
        options: [
          { value: 'none', label: 'No shadow', look: {} },
          ...own.length > 0
            ? own.map(({ reference, value }) => ({ value: reference, label: nameOf(reference), look: { 'box-shadow': value } }))
            : SHADOWS.map(([value, label]) => ({ value, label, look: { 'box-shadow': value } })),
        ],
      },
    ],
  }
})
/** How the children are placed. */
function layoutOf(style: CSSStyleDeclaration): Item {
  const direction = style.flexDirection
  const pick = (name: string, property: string, choices: readonly (readonly [string, string])[], look: (value: string) => Record<string, string>): Field =>
    ({ name, kind: 'options', setting: single(property), shown: property, options: options(choices, look) })
  const sides = (name: string, property: string, values: readonly string[]): Field => pick(
    name, property, values.map((value) => [value, `${name} ${value.replace('-', ' ')}`] as const),
    (value) => ({ display: 'flex', 'flex-direction': direction, [property]: value }),
  )
  const isFlex = style.display.includes('flex')
  const isGrid = style.display.includes('grid')
  return {
    name: 'Layout',
    fields: [
      pick('Display', 'display', [['block', 'Block'], ['flex', 'Flex'], ['grid', 'Grid']], (value) =>
        value === 'flex' ? { display: 'flex' } : { display: 'grid', 'grid-template-columns': value === 'grid' ? '1fr 1fr' : '1fr' }),
      ...isFlex ? [
        pick('Direction', 'flex-direction', [['row', 'Row'], ['column', 'Column']], (value) => ({ display: 'flex', 'flex-direction': value })),
        sides('Justify', 'justify-content', ['start', 'center', 'end', 'space-between']),
      ] : [],
      ...isGrid ? [
        pick('Columns', 'grid-template-columns', [1, 2, 3, 4].map((count) => [columns(count), `${count} column${count > 1 ? 's' : ''}`] as const),
          (value) => ({ display: 'grid', 'grid-template-columns': value })),
      ] : [],
      ...isFlex || isGrid ? [sides('Items', 'align-items', ['stretch', 'start', 'center', 'end'])] : [],
    ],
  }
}
const columns = (count: number): string => (count === 1 ? 'minmax(0, 1fr)' : `repeat(${count}, minmax(0, 1fr))`)

/** A box that the styles add has no text to give it a size. */
const sizeOfBox = (style: CSSStyleDeclaration): Item => ({
  name: 'Size',
  fields: [
    ...['absolute', 'fixed'].includes(style.position) ? [{
      name: 'Place', kind: 'options' as const, setting: placeInside, shown: 'content',
      options: options([['top left', 'Top left'], ['top', 'Top'], ['top right', 'Top right'], ['left', 'Left'], ['all', 'All of it'], ['right', 'Right'], ['bottom left', 'Bottom left'], ['bottom', 'Bottom'], ['bottom right', 'Bottom right']], (value): Record<string, string> => ({
        ...Object.fromEntries((value === 'all' ? ['top', 'right', 'bottom', 'left'] : value.split(' ')).map((side) => [side, '0'])),
        ...(value === 'top' || value === 'bottom' ? { left: '0', right: '0', width: 'auto' } : value === 'left' || value === 'right' ? { top: '0', bottom: '0', height: 'auto' } : value === 'all' ? { width: 'auto', height: 'auto' } : {}),
      })),
    }] : [],
    { name: 'Width', kind: 'range', setting: single('width'), shown: 'width', min: 0, max: 200 },
    { name: 'Height', kind: 'range', setting: single('height'), shown: 'height', min: 0, max: 200 },
  ],
})
const DECORATION: Item = { name: 'Decoration', fields: [{ name: 'Add', kind: 'decoration', setting: single('content'), shown: 'content' }] }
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
  // Another component sets its own styles.
  if (props.node.name.includes('-')) return []
  if (pseudo.value) {
    const text = styleNow().content === '""' ? [] : [COLOR, { name: 'Type', fields: [WEIGHT] }]
    return [backgroundOf(styleNow()), ...text, sizeOfBox(styleNow()), borderOf(), cornersOf(), shadow.value, OPACITY]
  }
  const hasText = !['IMG', 'VIDEO', 'IFRAME', 'HR'].includes(props.element.tagName)
  return [backgroundOf(styleNow()), ...hasText ? [COLOR, typeOf()] : [], spacesOf(styleNow()), borderOf(), cornersOf(), shadow.value, OPACITY, ...props.element.childElementCount > 0 ? [layoutOf(styleNow())] : [], ...hasText && boxes.value.length < 2 ? [DECORATION] : []]
})
/** `var(--name)` without the function. */
const nameOf = (reference: string): string => reference.slice(4, -1)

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
  const added = open.value === DECORATION ? [ruleGiving({ ...props, media: undefined }, () => false).target] : [...states.value.values()].map(({ target }) => target)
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
