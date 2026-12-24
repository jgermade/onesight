<script setup lang="ts">
import type { CompiledProject, Fixture, NodePath } from '@onesight/core'
import type { Items } from '@onesight/render'
import { renderComponent, renderStyles } from '@onesight/render'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { Place } from './place'
import { dragged, endDrag, startDrag } from './place'
import type { Rendered } from './rendered'
import { renderedFrom } from './rendered'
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
  /** The text of the site that a node shows, if it can be changed in place. */
  textAt: (path: NodePath, items: Items) => string | undefined
  saveText: (path: NodePath, items: Items, text: string) => Promise<void>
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
  const { props: values, slots = {} } = props.fixture
  page.body.replaceChildren(renderComponent(props.project, props.component, {
    props: values, slots, onNode: (node, at, items) => {
      origins.set(node, at)
      itemsOf.set(node, items)
    },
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

/** The text of the site under the pointer. */
function textUnder(event: MouseEvent): Text | undefined {
  const { offsetX: x, offsetY: y } = event
  const element = elementUnder(event)?.element
  const texts = [...element?.childNodes ?? []].filter((node): node is Text =>
    node.nodeType === Node.TEXT_NODE && origins.has(node) && props.textAt(origins.get(node)!, itemsOf.get(node)!) !== undefined)
  const isUnder = (node: Text): boolean => {
    const range = node.ownerDocument.createRange()
    range.selectNode(node)
    return [...range.getClientRects()].some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom)
  }
  return texts.find(isUnder) ?? texts[0]
}

function onDblclick(event: MouseEvent): void {
  const node = textUnder(event)
  if (node) editInPlace(node)
  else emit('edit')
}

/** Lets the user type over the text itself, with its own font and space. */
function editInPlace(node: Text): void {
  const page = node.ownerDocument
  const [at, items] = [origins.get(node)!, itemsOf.get(node)!]
  const before = props.textAt(at, items)!
  const field = page.createElement('span')
  field.contentEditable = 'plaintext-only'
  field.setAttribute('role', 'textbox')
  field.setAttribute('aria-label', 'Text')
  field.style.cssText = 'outline: none; white-space: pre-wrap; cursor: text'
  field.textContent = before
  node.replaceWith(field)
  // It stands for the text in the marks too.
  origins.delete(node)
  origins.set(field, at)
  itemsOf.set(field, items)
  isEditing.value = true
  field.focus()
  page.getSelection()?.selectAllChildren(field)

  // A click must not follow the link or press the button that has the text.
  const stop = (event: Event): void => event.preventDefault()
  page.addEventListener('click', stop, true)
  let isDone = false
  const finish = async (isSaved: boolean): Promise<void> => {
    if (isDone) return
    isDone = true
    page.removeEventListener('click', stop, true)
    const text = (field.textContent ?? '').replace(/\s*\n\s*/g, ' ')
    // The text stays in view until its answer arrives.
    if (isSaved && text !== before) await props.saveText(at, items, text)
    isEditing.value = false
    render()
  }
  field.addEventListener('input', measure)
  field.addEventListener('blur', () => void finish(true))
  field.addEventListener('keydown', (event) => {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
    event.preventDefault()
    void finish(event.key === 'Enter')
  })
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
      <slot v-if="!isEditing && !dragged" :layout="layout"></slot>
    </div>
  </div>
</template>
