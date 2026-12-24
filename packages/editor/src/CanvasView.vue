<script setup lang="ts">
import type { CompiledProject, DataPath, Fixture, NodePath } from '@onesight/core'
import { isSafeAddress } from '@onesight/core'
import type { Items } from '@onesight/render'
import { renderComponent, renderStyles } from '@onesight/render'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { Place } from './place'
import { dragged, endDrag, startDrag } from './place'
import type { Rendered } from './rendered'
import { renderedFrom } from './rendered'
import type { Mark } from './rich'
import { markAround, richTextFrom, toggleMark } from './rich'
import { contains, idOf } from './tree'

const props = defineProps<{
  project: CompiledProject
  component: string
  fixture: Fixture
  siteStyles: string
  /** Styles of the component with a change that is not saved yet. */
  previewCss: string | undefined
  /** Pixels around the component, or `undefined` for the usual space. */
  margin: number | undefined
  /** Viewport width in pixels, or `undefined` to fill the space. */
  width: number | undefined
  selected: NodePath | undefined
  hovered: NodePath | undefined
  /** Where the dragged item would go. */
  place: Place | undefined
  holds: (path: NodePath) => boolean
  countChildren: (path: NodePath) => number
  labelOf: (path: NodePath) => string
  /** The text of the site at a place of the props, if it can be changed in the canvas. */
  textAt: (place: DataPath) => string | undefined
  saveText: (place: DataPath, text: string) => Promise<void>
}>()
const emit = defineEmits<{ select: [id: string | undefined, items: Items | undefined]; hover: [id: string | undefined]; edit: []; place: [place: Place | undefined]; drop: []; rendered: [rendered: Rendered] }>()

interface Box { left: number; top: number; width: number; height: number }

const MARGIN = 24
const margin = computed(() => props.margin ?? MARGIN)
const frame = ref<HTMLIFrameElement>()
const height = ref(200)
/** Where each rendered node comes from. Replaced on every render. */
let origins = new Map<Node, NodePath>()
let itemsOf = new Map<Node, Items>()
/** Where the texts at any depth come from, also inside other components. */
let places = new Map<Node, DataPath>()
/** While a text is edited in its place, nothing else is rendered. */
const isEditing = ref(false)
/** Changes when the boxes have to be measured again. */
const layout = shallowRef({})
let observer: ResizeObserver | undefined

function render(): void {
  const page = frame.value?.contentDocument
  if (!page?.body || isEditing.value) return
  setStyles(page, 'site', props.siteStyles)
  setStyles(page, 'components', componentStyles())
  page.body.style.margin = `${margin.value}px`
  origins = new Map()
  itemsOf = new Map()
  places = new Map()
  const { props: values, slots = {} } = props.fixture
  page.body.replaceChildren(renderComponent(props.project, props.component, {
    props: values, slots, onNode: (node, at, items) => {
      origins.set(node, at)
      itemsOf.set(node, items)
    },
    onValue: (text, place) => { places.set(text, place) },
  }, page))
  showEmpty()
  measure()
  emit('rendered', renderedFrom(origins, itemsOf))
}

function componentStyles(): string {
  const { project, component, previewCss } = props
  const model = project.components.get(component)!
  if (previewCss === undefined) return renderStyles(project)
  return renderStyles({ ...project, components: new Map(project.components).set(component, { ...model, css: previewCss }) })
}

/** Only when they change: with the ones of a site, the browser would load its fonts again. */
function setStyles(page: Document, id: string, css: string): void {
  let style = page.getElementById(`onesight-${id}`)
  if (!style) {
    style = page.createElement('style')
    style.id = `onesight-${id}`
    page.head.append(style)
  }
  if (style.textContent !== css) style.textContent = css
}

/** Gives a size to the boxes that have nothing yet, so that they can be seen and filled. */
function showEmpty(): void {
  for (const node of origins.keys()) {
    if (node.nodeType !== Node.ELEMENT_NODE || node.childNodes.length > 0) continue
    // The shapes of a drawing are not boxes.
    if ((node as Element).namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
    const element = node as HTMLElement
    if (element.offsetHeight > 0 || !props.holds(origins.get(node)!) || getComputedStyle(element).display === 'none') continue
    element.style.minHeight = '40px'
    element.style.minWidth = '40px'
    element.style.outline = '1px dashed #9aa3ad'
    element.style.outlineOffset = '-1px'
  }
}

/** Entrances would play again with each change, and boxes would be measured on their way. */
function settle(page: Document): void {
  for (const animation of page.getAnimations()) {
    if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish()
  }
}

function measure(): void {
  const page = frame.value?.contentDocument
  if (!page?.body) return
  settle(page)
  const bottoms = [...page.body.querySelectorAll('*')].map((element) => element.getBoundingClientRect().bottom)
  height.value = Math.ceil(Math.max(120, ...bottoms) + margin.value)
  layout.value = {}
}

function onLoad(): void {
  observer?.disconnect()
  observer = new ResizeObserver(measure)
  const body = frame.value?.contentDocument?.body
  if (body) observer.observe(body)
  render()
}

/** The outermost rendered nodes that a node of the document produced: many inside a list. */
function boxesOf(path: NodePath | undefined): Box[] {
  void layout.value
  if (!path) return []
  const nodes = [...origins].filter(([, at]) => contains(path, at)).map(([node]) => node)
  const inside = new Set(nodes)
  const isOutermost = (node: Node): boolean => {
    for (let parent = node.parentNode; parent; parent = parent.parentNode) if (inside.has(parent)) return false
    return true
  }
  return nodes.filter(isOutermost).flatMap((node) => {
    const range = node.ownerDocument!.createRange()
    range.selectNode(node)
    const { left, top, width, height } = node.nodeType === Node.ELEMENT_NODE
      ? (node as Element).getBoundingClientRect()
      : range.getBoundingClientRect()
    return width > 0 || height > 0 ? [{ left, top, width, height }] : []
  })
}

const selectedBoxes = computed(() => boxesOf(props.selected))
const hoveredBoxes = computed(() => boxesOf(props.hovered))

/** The element of the document under the pointer, if any. */
function elementUnder(event: MouseEvent): { element: Element; at: NodePath } | undefined {
  let element: Node | null | undefined = frame.value?.contentDocument?.elementFromPoint(event.offsetX, event.offsetY)
  for (; element; element = element.parentNode) {
    const at = origins.get(element)
    if (at) return { element: element as Element, at }
  }
  return undefined
}

function nodeUnder(event: MouseEvent): string | undefined {
  const found = elementUnder(event)
  return found && idOf(found.at)
}

function onClick(event: MouseEvent): void {
  const found = elementUnder(event)
  emit('select', found && idOf(found.at), found && itemsOf.get(found.element))
}

/** The element that holds a text with markup, if the text is in one. */
function richHolder(node: Node): Element | undefined {
  for (let element = node.parentElement; element; element = element.parentElement) {
    // The tags of the markup have no scope of any component.
    const scope = [...element.attributes].find(({ name }) => name.startsWith('data-c-'))
    if (scope) return scope.value === 'rich' ? element : undefined
  }
  return undefined
}

/** The text of the site under the pointer, also inside other components. */
function textUnder(event: MouseEvent): Text | undefined {
  const { offsetX: x, offsetY: y } = event
  const element = frame.value?.contentDocument?.elementFromPoint(x, y)
  if (!element) return undefined
  const texts = [...places].filter(([node, place]) => element.contains(node) && props.textAt(place) !== undefined).map(([node]) => node as Text)
  const isUnder = (node: Text): boolean => {
    const range = node.ownerDocument.createRange()
    range.selectNode(node)
    return [...range.getClientRects()].some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom)
  }
  return texts.find(isUnder) ?? texts.find((node) => (richHolder(node) ?? node.parentElement) === element)
}

function onDblclick(event: MouseEvent): void {
  const node = textUnder(event)
  if (node) editInPlace(node)
  else emit('edit')
}

/** A text with markup that is being edited: where its tools go, and what they do. */
const richEdit = shallowRef<{ box: Box; marks: ReadonlySet<Mark>; toggle: (mark: Mark, address?: string) => void; focus: () => void; address: string }>()
/** The address that is being written for a link. */
const linkAddress = ref<string>()

/** Lets the user type over the text itself, with its own font and space. */
function editInPlace(node: Text): void {
  const page = node.ownerDocument
  const place = places.get(node)!
  const before = props.textAt(place)!
  const holder = richHolder(node)
  const isRich = holder !== undefined
  const field = page.createElement('span')
  field.contentEditable = isRich ? 'true' : 'plaintext-only'
  field.setAttribute('role', 'textbox')
  field.setAttribute('aria-label', 'Text')
  field.style.cssText = `outline: none; cursor: text; white-space: ${isRich ? 'normal' : 'pre-wrap'}`
  if (isRich) {
    field.append(...holder.childNodes)
    holder.append(field)
  } else {
    field.textContent = before
    node.replaceWith(field)
  }
  // It stands for the text in the marks too. The text of another component has no place here.
  const [at, items] = [origins.get(node), itemsOf.get(node)]
  if (at && items) {
    for (const [other, path] of origins) if (idOf(path) === idOf(at) && (other === node || field.contains(other))) origins.delete(other)
    origins.set(field, at)
    itemsOf.set(field, items)
  }
  const initial = isRich ? richTextFrom(field) : before
  isEditing.value = true
  field.focus()
  const selection = page.getSelection()!
  selection.selectAllChildren(field)

  const update = (): void => {
    measure()
    if (!isRich || selection.rangeCount === 0 || isDone) return
    const range = selection.getRangeAt(0)
    if (!field.contains(range.commonAncestorContainer)) return
    const around = MARKS.filter((mark) => markAround(range, mark, field))
    const { left, top, width, height } = holder.getBoundingClientRect()
    richEdit.value = {
      box: { left, top, width, height }, marks: new Set(around), address: markAround(range, 'a', field)?.getAttribute('href') ?? '',
      // The selection is lost while the address is written.
      focus: () => {
        field.focus()
        selection.removeAllRanges()
        selection.addRange(range)
      },
      toggle: (mark, address) => {
        richEdit.value?.focus()
        toggleMark(selection, mark, field, address)
        update()
      },
    }
  }
  // A click must not follow the link or press the button that has the text.
  const stop = (event: Event): void => event.preventDefault()
  page.addEventListener('click', stop, true)
  page.addEventListener('selectionchange', update)
  let isDone = false
  const finish = async (isSaved: boolean): Promise<void> => {
    if (isDone) return
    isDone = true
    page.removeEventListener('click', stop, true)
    page.removeEventListener('selectionchange', update)
    richEdit.value = undefined
    linkAddress.value = undefined
    const text = isRich ? richTextFrom(field) : (field.textContent ?? '').replace(/\s*\n\s*/g, ' ')
    // The text stays in view until its answer arrives.
    if (isSaved && text !== initial) await props.saveText(place, text)
    isEditing.value = false
    render()
  }
  finishEditing = finish
  field.addEventListener('input', update)
  field.addEventListener('blur', () => { if (linkAddress.value === undefined) void finish(true) })
  field.addEventListener('paste', (event) => {
    if (!isRich) return
    event.preventDefault()
    page.execCommand('insertText', false, event.clipboardData?.getData('text/plain').replace(/\s*\n\s*/g, ' ') ?? '')
  })
  field.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    const mark = isRich && (event.ctrlKey || event.metaKey) ? ({ b: 'strong', i: 'em', k: 'a' } as const)[event.key.toLowerCase()] : undefined
    if (mark) {
      event.preventDefault()
      useMark(mark)
      return
    }
    // In a text with markup, Shift+Enter breaks the line.
    if ((event.key !== 'Enter' || (isRich && event.shiftKey)) && event.key !== 'Escape') return
    event.preventDefault()
    void finish(event.key === 'Enter')
  })
  update()
}

let finishEditing: (isSaved: boolean) => Promise<void> = async () => {}
const MARKS: readonly Mark[] = ['strong', 'em', 'a']
const linkField = useTemplateRef<HTMLInputElement>('linkField')

function useMark(mark: Mark): void {
  if (mark !== 'a') return richEdit.value?.toggle(mark)
  linkAddress.value = richEdit.value?.address ?? ''
  void nextTick(() => linkField.value?.select())
}
function setAddress(event: Event): void {
  linkAddress.value = (event.currentTarget as HTMLInputElement).value.trim()
}
/** Without an address, the link goes away. */
function saveLink(): void {
  const address = linkAddress.value ?? ''
  if (address !== '' && !isSafeAddress(address)) return
  // Before the focus goes back to the text: leaving the field any other way ends the edition.
  linkAddress.value = undefined
  if (address !== '' || richEdit.value?.marks.has('a')) richEdit.value?.toggle('a', address || undefined)
  else richEdit.value?.focus()
}
function onLinkKeydown(event: KeyboardEvent): void {
  event.stopPropagation()
  if (event.key === 'Enter') {
    event.preventDefault()
    saveLink()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    linkAddress.value = undefined
    richEdit.value?.focus()
  }
}
function onLinkBlur(): void {
  if (linkAddress.value !== undefined) void finishEditing(true)
}

/** The mark of where the dragged item would go. */
const dropBox = ref<Box & { kind: Place['kind'] }>()

/** Whether a box has its siblings beside it, and not above and below. */
function isBeside(box: Box, siblings: readonly Box[]): boolean {
  return siblings.some(({ left, top, width, height }) =>
    (left >= box.left + box.width - 1 || left + width <= box.left + 1) && top < box.top + box.height && top + height > box.top)
}

function show(kind: Place['kind'], path: NodePath, box: Box, isRow: boolean): void {
  const { left, top, width, height } = box
  const end = kind === 'after' ? 1 : 0
  dropBox.value = kind === 'inside' ? { kind, left, top, width, height }
    : isRow ? { kind, left: left + width * end - 1, top, width: 3, height }
      : { kind, left, top: top + height * end - 1, width, height: 3 }
  emit('place', { kind, path })
}

function onDragover(event: DragEvent): void {
  if (!dragged.value) return
  const { offsetX: x, offsetY: y } = event
  const root = [0]
  const { element, at } = elementUnder(event) ?? { element: undefined, at: root }
  const box: Box | undefined = element?.getBoundingClientRect() ?? boxesOf(root)[0]
  if (!box) return
  const siblings = Array.from({ length: props.countChildren(at.slice(0, -1)) }, (_, index) => [...at.slice(0, -1), index])
    .filter((path) => at.length > 1 && idOf(path) !== idOf(at)).flatMap(boxesOf)
  const isRow = isBeside(box, siblings)
  const [position, size] = isRow ? [x - box.left, box.width] : [y - box.top, box.height]
  const holds = props.holds(at)
  const edge = holds ? Math.min(10, size / 4) : size / 2
  if (at.length > 1 && position < edge) return show('before', at, box, isRow)
  if (at.length > 1 && position >= size - edge) return show('after', at, box, isRow)
  if (!holds) return

  // In the space around the children: beside the closest one.
  const children = Array.from({ length: props.countChildren(at) }, (_, index) => [...at, index])
    .flatMap((path) => boxesOf(path).map((child) => ({ path, child })))
    .filter(({ child }) => child.top < box.top + box.height && child.top + child.height > box.top)
  const distance = ({ left, top, width, height }: Box): number =>
    Math.hypot(Math.max(left - x, 0, x - left - width), Math.max(top - y, 0, y - top - height))
  const closest = children.sort((a, b) => distance(a.child) - distance(b.child))[0]
  if (!closest) return show('inside', at, box, false)
  const { path, child } = closest
  const inRow = isBeside(child, children.filter((other) => other !== closest).map((other) => other.child))
  const isBefore = inRow ? x < child.left + child.width / 2 : y < child.top + child.height / 2
  show(isBefore ? 'before' : 'after', path, child, inRow)
}

function onDragstart(event: DragEvent): void {
  const found = elementUnder(event)
  if (!found || found.at.length < 2) return event.preventDefault()
  emit('select', idOf(found.at), itemsOf.get(found.element))
  const label = props.labelOf(found.at)
  startDrag(event, { label, tag: label, path: found.at })
}

const pixels = ({ left, top, width, height }: Box): Record<string, string> => ({
  left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
})

watch(() => [props.project, props.component, props.fixture, props.siteStyles, props.margin], render)
// The nodes stay, so that a handle that is being pulled keeps its element.
watch(() => props.previewCss, () => {
  const page = frame.value?.contentDocument
  if (!page?.body || isEditing.value) return
  setStyles(page, 'components', componentStyles())
  measure()
}, { flush: 'sync' })
onMounted(() => {
  // An empty frame may have loaded before the listener was there.
  if (frame.value?.contentDocument?.readyState === 'complete') onLoad()
})
onUnmounted(() => observer?.disconnect())
</script>

<template>
  <div class="canvas">
    <div class="sheet" :style="{ width: width ? `${width}px` : '100%', height: `${height}px` }">
      <!-- No scripts run in the frame; the editor fills it from outside. -->
      <iframe
        ref="frame"
        title="Preview"
        sandbox="allow-same-origin"
        srcdoc="<!DOCTYPE html><html><head></head><body></body></html>"
        tabindex="-1"
        @load="onLoad"
      ></iframe>
      <!-- Above the frame, so that links, fields and disabled buttons can be picked too. -->
      <div
        class="picker"
        :class="{ off: isEditing }"
        @pointermove="emit('hover', nodeUnder($event))"
        @pointerleave="emit('hover', undefined)"
        @click="onClick"
        @dblclick="onDblclick"
        draggable="true"
        @dragstart="onDragstart"
        @dragend="endDrag"
        @dragover.prevent="onDragover"
        @dragleave="emit('place', undefined)"
        @drop.prevent="emit('drop')"
      ></div>
      <div class="marks" aria-hidden="true">
        <div v-for="(box, index) in hoveredBoxes" :key="index" class="mark hover" :style="pixels(box)"></div>
        <div v-for="(box, index) in selectedBoxes" :key="index" class="mark selection" :style="pixels(box)"></div>
        <div v-if="place && dropBox" class="mark" :class="`drop-${dropBox.kind}`" :style="pixels(dropBox)"></div>
      </div>
      <div v-if="richEdit" class="rich-tools" :style="{ left: `${richEdit.box.left}px`, top: `${richEdit.box.top}px` }">
        <button type="button" aria-label="Strong" title="Strong (Ctrl+B)" :aria-pressed="richEdit.marks.has('strong')" @mousedown.prevent @click="useMark('strong')"><strong>B</strong></button>
        <button type="button" aria-label="Emphasis" title="Emphasis (Ctrl+I)" :aria-pressed="richEdit.marks.has('em')" @mousedown.prevent @click="useMark('em')"><em>I</em></button>
        <button type="button" aria-label="Link" title="Link (Ctrl+K)" :aria-pressed="richEdit.marks.has('a')" @mousedown.prevent @click="useMark('a')"><u>A</u></button>
        <input
          v-if="linkAddress !== undefined" ref="linkField" type="text" aria-label="Address of the link" placeholder="/contacto/" :value="linkAddress"
          :aria-invalid="linkAddress !== '' && !isSafeAddress(linkAddress)" spellcheck="false" @input="setAddress" @keydown="onLinkKeydown" @blur="onLinkBlur"
        >
      </div>
      <slot v-if="!isEditing && !dragged" :layout="layout"></slot>
    </div>
  </div>
</template>
