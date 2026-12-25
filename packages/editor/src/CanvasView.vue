<script setup lang="ts">
import type { CompiledProject, DataPath, Fixture, NodePath } from '@onesight/core'
import { isSafeAddress } from '@onesight/core'
import type { Items } from '@onesight/render'
import { renderComponent, renderStyles } from '@onesight/render'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { Box } from './distances'
import { distancesBetween } from './distances'
import type { Place } from './place'
import { chooseEffect, dragged, endDrag, startDrag } from './place'
import type { Rendered } from './rendered'
import { renderedFrom } from './rendered'
import type { Mark } from './rich'
import type { BlockName } from './blocks'
import { BLOCK_TOOLS, blockAt, lineAt, richBlocksFrom, setBlock } from './blocks'
import { markAround, richTextFrom, toggleMark } from './rich'
import { contains, idOf } from './tree'

const props = defineProps<{
  project: CompiledProject
  component: string
  fixture: Fixture
  siteStyles: string
  /** Styles of the component with a change that is not saved yet. */
  previewCss: string | undefined
  /** A value of the design system that is being tried. */
  previewValue: { readonly name: string; readonly value: string } | undefined
  /** Pixels around the component, or `undefined` for the usual space. */
  margin: number | undefined
  /** Viewport width in pixels, or `undefined` to fill the space. */
  width: number | undefined
  /** Pixels on the screen for each one of the design. */
  zoom: number
  selected: NodePath | undefined
  /** The copy that was picked, if the node is in a list. */
  selectedElement: Element | undefined
  hovered: NodePath | undefined
  /** Where the dragged item would go. */
  place: Place | undefined
  holds: (path: NodePath) => boolean
  countChildren: (path: NodePath) => number
  labelOf: (path: NodePath) => string
  /** The text of the site at a place of the props, if it can be changed in the canvas. */
  textAt: (place: DataPath) => string | undefined
  saveText: (place: DataPath, text: string) => Promise<void>
  /** The text that is written in the component itself. */
  literalAt: (path: NodePath) => string | undefined
  saveLiteral: (path: NodePath, text: string) => Promise<void>
}>()
const emit = defineEmits<{ select: [id: string | undefined, items: Items | undefined]; hover: [id: string | undefined]; edit: []; place: [place: Place | undefined]; drop: []; file: [file: File, over: { id: string; items: Items | undefined } | undefined]; zoom: [zoom: number]; rendered: [rendered: Rendered] }>()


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
  tryValue()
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

function tryValue(): void {
  const page = frame.value?.contentDocument
  if (!page?.body) return
  const tried = props.previewValue
  page.documentElement.removeAttribute('style')
  if (tried) page.documentElement.style.setProperty(tried.name, tried.value)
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
  const nodes = [...origins].filter(([node, at]) => node.isConnected && contains(path, at)).map(([node]) => node)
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

watch(() => props.previewValue, () => {
  tryValue()
  measure()
})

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

function onClick(event: MouseEvent): void {
  // The keys are for the element now, and not for the button that was pressed before.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  const found = event.shiftKey ? containerUnder(event) : elementUnder(event)
  emit('select', found && idOf(found.at), found && itemsOf.get(found.element))
}

/** What contains the element under the pointer or, if that is selected, what contains it. */
function containerUnder(event: MouseEvent): { element: Element; at: NodePath } | undefined {
  const under = elementUnder(event)
  if (!under) return undefined
  const isSelected = (element: Element): boolean => props.selected !== undefined && idOf(origins.get(element) ?? []) === idOf(props.selected)
  const above: Element[] = []
  for (let element: Element | null = under.element; element; element = element.parentElement) if (origins.has(element)) above.push(element)
  const element = above[above.findIndex(isSelected) + 1] ?? above.at(-1)!
  const container = above.some(isSelected) ? element : above[1] ?? under.element
  return { element: container, at: origins.get(container)! }
}

/** The element under the pointer, to measure how far it is from the selected one. */
const pointed = shallowRef<Element>()
const isMeasuring = ref(false)
function onPointermove(event: PointerEvent): void {
  const found = elementUnder(event)
  pointed.value = found?.element
  isMeasuring.value = event.altKey
  emit('hover', found && idOf(found.at))
}
function onPointerleave(): void {
  pointed.value = undefined
  emit('hover', undefined)
}
const distances = computed(() => {
  void layout.value
  const other = pointed.value
  if (!isMeasuring.value || !other?.isConnected || selectedBoxes.value.length === 0) return []
  const own = props.selectedElement
  const isSame = other === own
  // Over the selected one, how far it is from what contains it.
  const target = (isSame ? other.parentElement! : other).getBoundingClientRect()
  const farness = (box: Box): number => Math.hypot(box.left + box.width / 2 - target.left - target.width / 2, box.top + box.height / 2 - target.top - target.height / 2)
  const from = own ? own.getBoundingClientRect() : [...selectedBoxes.value].sort((a, b) => farness(a) - farness(b))[0]!
  return distancesBetween(from, target)
})

/* Space and the pointer move the canvas, and with Ctrl they change its zoom. */
const canvas = useTemplateRef<HTMLElement>('canvas')
const sheet = useTemplateRef<HTMLElement>('sheet')
const isOver = ref(false)
const tool = ref<'pan' | 'zoom'>()
let grip: { x: number; y: number; left: number; top: number; zoom: number; tool: 'pan' | 'zoom'; isMoved: boolean } | undefined
/** The click that ends the use of a tool does not select. */
let isClickUsed = false

/** The point of the screen that stays in its place. Otherwise, the middle of the canvas. */
let anchor: { x: number; y: number } | undefined
function zoomTo(zoom: number, x: number, y: number): void {
  anchor = { x, y }
  emit('zoom', zoom)
}
watch(() => props.zoom, async (zoom, before) => {
  const [view, page] = [canvas.value, sheet.value]
  if (!view || !page) return
  const outer = view.getBoundingClientRect()
  const { x, y } = anchor ?? { x: outer.left + view.clientWidth / 2, y: outer.top + view.clientHeight / 2 }
  anchor = undefined
  const old = page.getBoundingClientRect()
  const [atX, atY] = [(x - old.left) / before, (y - old.top) / before]
  await nextTick()
  const now = page.getBoundingClientRect()
  view.scrollBy({ left: now.left + atX * zoom - x, top: now.top + atY * zoom - y, behavior: 'instant' })
  // The menus follow what is in view.
  layout.value = {}
})

function onWheel(event: WheelEvent): void {
  // A pinch on a touchpad comes as a wheel with Ctrl.
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  const pixels = event.deltaMode === 0 ? event.deltaY : event.deltaY * 30
  zoomTo(props.zoom * Math.exp(-Math.max(-60, Math.min(60, pixels)) / 200), event.clientX, event.clientY)
}
function onGrab(event: PointerEvent): void {
  isClickUsed = false
  const used = event.button === 1 ? 'pan' : event.button === 0 ? tool.value : undefined
  if (!used || !canvas.value) return
  event.preventDefault()
  event.stopPropagation()
  isClickUsed = event.button === 0
  const { scrollLeft: left, scrollTop: top } = canvas.value
  grip = { x: event.clientX, y: event.clientY, left, top, zoom: props.zoom, tool: used, isMoved: false }
  canvas.value.setPointerCapture(event.pointerId)
}
function onGrabMove(event: PointerEvent): void {
  if (!grip || !canvas.value) return
  const [dx, dy] = [event.clientX - grip.x, event.clientY - grip.y]
  if (!grip.isMoved && Math.hypot(dx, dy) < 3) return
  grip.isMoved = true
  if (grip.tool === 'pan') canvas.value.scrollTo({ left: grip.left - dx, top: grip.top - dy, behavior: 'instant' })
  else zoomTo(grip.zoom * Math.exp(dx / 150), grip.x, grip.y)
}
function onGrabEnd(event: PointerEvent): void {
  if (grip?.tool === 'zoom' && !grip.isMoved && event.type === 'pointerup') zoomTo(props.zoom * (event.altKey ? 2 / 3 : 1.5), event.clientX, event.clientY)
  grip = undefined
}
function onCanvasClick(event: MouseEvent): void {
  if (isClickUsed) event.stopPropagation()
  isClickUsed = false
}
function onMousedown(event: MouseEvent): void {
  // The middle button scrolls on its own in some systems, and the left one would drag a node.
  if (event.button === 1 || tool.value) event.preventDefault()
}

let isSpaceHeld = false
/** A button that was clicked keeps the focus, but nobody is using it with the keyboard. */
let isKeyboardUsed = false
const onPointerUse = (): void => { isKeyboardUsed = false }
function onKey(event: KeyboardEvent): void {
  if (event.key === 'Tab') isKeyboardUsed = true
  if (event.key === 'Alt') {
    isMeasuring.value = event.type === 'keydown'
    // On its own, Alt opens the menu of some browsers.
    if (isOver.value && props.selected) event.preventDefault()
  }
  if (event.code === 'Space') {
    const target = event.target as Element
    // There, Space writes, or presses what the keyboard is on.
    const isTaken = isEditing.value || target.closest?.('input, textarea, select') || (isKeyboardUsed && target.matches?.('button, a, [tabindex]'))
    const isStart = event.type === 'keydown' && isOver.value && !isTaken
    if (isStart || isSpaceHeld) event.preventDefault()
    isSpaceHeld = event.type === 'keydown' && (isSpaceHeld || isStart)
  }
  tool.value = !isSpaceHeld ? undefined : event.ctrlKey || event.metaKey ? 'zoom' : 'pan'
}
function onWindowBlur(): void {
  isSpaceHeld = false
  tool.value = undefined
  isMeasuring.value = false
}

/** The element that holds a text with markup, if the text is in one. */
function richHolder(node: Node): Element | undefined {
  for (let element = node.parentElement; element; element = element.parentElement) {
    // The tags of the markup have no scope of any component.
    const scope = [...element.attributes].find(({ name }) => name.startsWith('data-c-'))
    if (scope) return scope.value === 'rich' || scope.value === 'blocks' ? element : undefined
  }
  return undefined
}

/** A text that can be changed in place, and how: of the site, or written in the component. */
function editable(node: Node): { readonly before: string; readonly save: (text: string) => Promise<void> } | undefined {
  const place = places.get(node)
  if (place) {
    const before = props.textAt(place)
    return before === undefined ? undefined : { before, save: (text) => props.saveText(place, text) }
  }
  const at = origins.get(node)
  const isText = node.nodeType === Node.TEXT_NODE
  if (!at || !isText || props.literalAt(at) === undefined) return undefined
  // The spaces around it are of the document, next to other nodes.
  return { before: node.nodeValue ?? '', save: (text) => props.saveLiteral(at, text.trim()) }
}

/** The text under the pointer that can be changed, also inside other components. */
function textUnder(event: MouseEvent): Text | undefined {
  const { offsetX: x, offsetY: y } = event
  const element = frame.value?.contentDocument?.elementFromPoint(x, y)
  if (!element) return undefined
  const texts = [...new Set([...places.keys(), ...origins.keys()])].filter((node) => element.contains(node) && editable(node) !== undefined) as Text[]
  const isUnder = (node: Text): boolean => {
    const range = node.ownerDocument.createRange()
    range.selectNode(node)
    return [...range.getClientRects()].some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom)
  }
  return texts.find(isUnder) ?? texts.find((node) => (richHolder(node) ?? node.parentElement) === element)
}

defineExpose({
  /** Types over the first text of the selected element. */
  editSelected(): void {
    const element = props.selectedElement
    const node = element && [...places.keys(), ...origins.keys()].find((candidate) => element.contains(candidate) && editable(candidate) !== undefined)
    if (node) editInPlace(node as Text)
    else emit('edit')
  },
})

function onDblclick(event: MouseEvent): void {
  const node = textUnder(event)
  if (node) editInPlace(node, { x: event.offsetX, y: event.offsetY })
  else emit('edit')
}

/** A text with markup that is being edited: where its tools go, and what they do. */
const richEdit = shallowRef<{ box: Box; marks: ReadonlySet<Mark>; toggle: (mark: Mark, address?: string) => void; focus: () => void; address: string
  /** Of a text with paragraphs and lists: what its line is. */
  blocks?: { now: BlockName | undefined; set: (name: BlockName) => void } }>()
/** The address that is being written for a link. */
const linkAddress = ref<string>()

/** Lets the user type over the text itself, with its own font and space. */
function editInPlace(node: Text, point?: { x: number; y: number }): void {
  const page = node.ownerDocument
  const { before, save } = editable(node)!
  const holder = richHolder(node)
  const isRich = holder !== undefined
  const hasBlocks = holder !== undefined && [...holder.attributes].some(({ name, value }) => name.startsWith('data-c-') && value === 'blocks')
  const written = (): string => (hasBlocks ? richBlocksFrom(field) : isRich ? richTextFrom(field) : (field.textContent ?? '').replace(/\s*\n\s*/g, ' '))
  // Blocks are edited in their own element: another one between them could change their styles.
  const field = hasBlocks ? holder as HTMLElement : page.createElement('span')
  field.contentEditable = isRich ? 'true' : 'plaintext-only'
  field.setAttribute('role', 'textbox')
  field.setAttribute('aria-label', 'Text')
  if (!hasBlocks) field.style.cssText = `outline: none; cursor: text; white-space: ${isRich ? 'normal' : 'pre-wrap'}`
  if (hasBlocks) {
    field.style.outline = 'none'
    page.execCommand('defaultParagraphSeparator', false, 'p')
  } else if (isRich) {
    field.append(...holder.childNodes)
    holder.append(field)
  } else {
    field.textContent = before
    node.replaceWith(field)
  }
  // It stands for the text in the marks too. The text of another component has no place here.
  const [at, items] = [origins.get(node), itemsOf.get(node)]
  if (at && items && !hasBlocks) {
    for (const [other, path] of origins) if (idOf(path) === idOf(at) && (other === node || field.contains(other))) origins.delete(other)
    origins.set(field, at)
    itemsOf.set(field, items)
  }
  const initial = isRich ? written() : before
  isEditing.value = true
  field.focus()
  const selection = page.getSelection()!
  // It can be long: it goes where the click was, and does not take the whole place of what there is.
  const clicked = hasBlocks && point ? page.caretRangeFromPoint(point.x, point.y) : null
  selection.selectAllChildren(field)
  if (hasBlocks) selection.collapseToStart()
  if (clicked && field.contains(clicked.startContainer)) selection.collapse(clicked.startContainer, clicked.startOffset)

  const update = (): void => {
    measure()
    if (!isRich || selection.rangeCount === 0 || isDone) return
    const range = selection.getRangeAt(0)
    if (!field.contains(range.commonAncestorContainer)) return
    const around = MARKS.filter((mark) => markAround(range, mark, field))
    const { left, top, width, height } = ((hasBlocks && lineAt(range, holder)) || holder).getBoundingClientRect()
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
      ...(hasBlocks && { blocks: { now: blockAt(range, holder), set: (name) => {
        richEdit.value?.focus()
        setBlock(page, selection.getRangeAt(0), holder, name)
        update()
      } } }),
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
    const text = written()
    // The text stays in view until its answer arrives.
    if (isSaved && text !== initial) await save(hasBlocks && before.endsWith('\n') ? `${text}\n` : text)
    isEditing.value = false
    render()
  }
  finishEditing = finish
  field.addEventListener('input', update)
  field.addEventListener('blur', () => { if (linkAddress.value === undefined) void finish(true) })
  field.addEventListener('paste', (event) => {
    if (!isRich) return
    event.preventDefault()
    const html = hasBlocks ? event.clipboardData?.getData('text/html') : ''
    if (html) {
      // In a document of its own, where nothing of it runs.
      const clean = richBlocksFrom(new DOMParser().parseFromString(html, 'text/html').body)
      page.execCommand('insertHTML', false, /^<p>((?:(?!<\/p>)[^])*)<\/p>$/.exec(clean)?.[1] ?? clean)
      return
    }
    if (hasBlocks) return void page.execCommand('insertText', false, event.clipboardData?.getData('text/plain') ?? '')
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
    if (hasBlocks) {
      // Enter is another paragraph. What was written is not lost by leaving: there is an undo.
      const isDone = event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))
      const isIndent = event.key === 'Tab' && ['ul', 'ol'].includes(blockAt(selection.getRangeAt(0), field) ?? '')
      if (!isDone && !isIndent) return
      event.preventDefault()
      if (isDone) void finish(true)
      else page.execCommand(event.shiftKey ? 'outdent' : 'indent')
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
    : isRow ? { kind, left: left + width * end - 1, top, width: 3 / props.zoom, height }
      : { kind, left, top: top + height * end - 1, width, height: 3 / props.zoom }
  emit('place', { kind, path })
}

const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') === true
/** The image that a file from outside would replace. */
let replaced: { element: Element; at: NodePath } | undefined
function onDragleave(event: DragEvent): void {
  emit('place', undefined)
  if (!hasFiles(event)) return
  // Nothing tells the end of a drag that comes from outside.
  emit('hover', undefined)
  endDrag()
}
function onDrop(event: DragEvent): void {
  if (!hasFiles(event)) return emit('drop')
  const file = event.dataTransfer?.files[0]
  emit('hover', undefined)
  if (file) emit('file', file, replaced && { id: idOf(replaced.at), items: itemsOf.get(replaced.element) })
  else endDrag()
}

function onDragover(event: DragEvent): void {
  if (hasFiles(event)) {
    if (!dragged.value) dragged.value = { label: 'Image', tag: 'img' }
    event.dataTransfer!.dropEffect = 'copy'
    const under = elementUnder(event)
    replaced = under?.element.tagName === 'IMG' ? under : undefined
    emit('hover', replaced && idOf(replaced.at))
    if (replaced) return emit('place', undefined)
  }
  chooseEffect(event)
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
  if (tool.value || !found || found.at.length < 2) return event.preventDefault()
  emit('select', idOf(found.at), itemsOf.get(found.element))
  const label = props.labelOf(found.at)
  startDrag(event, { label, tag: label, path: found.at })
}

const pixels = ({ left, top, width, height }: Box): Record<string, string> => ({
  left: `${left * props.zoom}px`, top: `${top * props.zoom}px`, width: `${width * props.zoom}px`, height: `${height * props.zoom}px`,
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
  window.addEventListener('keydown', onKey)
  window.addEventListener('keyup', onKey)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('pointerdown', onPointerUse, true)
  // An empty frame may have loaded before the listener was there.
  if (frame.value?.contentDocument?.readyState === 'complete') onLoad()
})
onUnmounted(() => {
  observer?.disconnect()
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('keyup', onKey)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('pointerdown', onPointerUse, true)
})
</script>

<template>
  <div
    ref="canvas" class="canvas" :class="tool" @wheel="onWheel" @pointerenter="isOver = true" @pointerleave="isOver = false"
    @pointerdown.capture="onGrab" @pointermove="onGrabMove" @pointerup="onGrabEnd" @pointercancel="onGrabEnd"
    @click.capture="onCanvasClick" @mousedown.capture="onMousedown"
  >
    <div ref="sheet" class="sheet" :style="{ width: width ? `${width * zoom}px` : `${100 * zoom}%`, height: `${height * zoom}px` }">
      <div class="stage" :style="{ width: `${100 / zoom}%`, height: `${height}px`, transform: `scale(${zoom})` }">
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
          @pointermove="onPointermove"
          @pointerleave="onPointerleave"
          @click="onClick"
          @dblclick="onDblclick"
          draggable="true"
          @dragstart="onDragstart"
          @dragend="endDrag"
          @dragover.prevent="onDragover"
          @dragleave="onDragleave"
          @drop.prevent="onDrop"
        ></div>
      </div>
      <div class="marks" aria-hidden="true">
        <div v-for="(box, index) in hoveredBoxes" :key="index" class="mark hover" :style="pixels(box)"></div>
        <div v-for="(box, index) in selectedBoxes" :key="index" class="mark selection" :style="pixels(box)"></div>
        <div v-if="place && dropBox" class="mark" :class="`drop-${dropBox.kind}`" :style="pixels(dropBox)"></div>
        <div v-for="(line, index) in distances" :key="index" class="mark distance" :class="{ across: line.width > 0 }" :style="pixels(line)">
          <span>{{ Math.round(line.pixels * 10) / 10 }}</span>
        </div>
      </div>
      <div v-if="richEdit" class="rich-tools" :style="{ left: `${richEdit.box.left * zoom}px`, top: `${richEdit.box.top * zoom}px` }">
        <template v-if="richEdit.blocks">
          <button
            v-for="tool in BLOCK_TOOLS" :key="tool.name" type="button" :aria-label="tool.label" :title="tool.label" :aria-pressed="richEdit.blocks.now === tool.name"
            @mousedown.prevent @click="richEdit.blocks.set(tool.name)"
          ><span aria-hidden="true">{{ tool.sign }}</span></button>
          <span class="divider"></span>
        </template>
        <button type="button" aria-label="Strong" title="Strong (Ctrl+B)" :aria-pressed="richEdit.marks.has('strong')" @mousedown.prevent @click="useMark('strong')"><strong>B</strong></button>
        <button type="button" aria-label="Emphasis" title="Emphasis (Ctrl+I)" :aria-pressed="richEdit.marks.has('em')" @mousedown.prevent @click="useMark('em')"><em>I</em></button>
        <button type="button" aria-label="Link" title="Link (Ctrl+K)" :aria-pressed="richEdit.marks.has('a')" @mousedown.prevent @click="useMark('a')"><u>A</u></button>
        <button v-if="richEdit.blocks" type="button" class="done" title="Done (Escape)" @mousedown.prevent @click="finishEditing(true)">Done</button>
        <input
          v-if="linkAddress !== undefined" ref="linkField" type="text" aria-label="Address of the link" placeholder="/contacto/" :value="linkAddress"
          :aria-invalid="linkAddress !== '' && !isSafeAddress(linkAddress)" spellcheck="false" @input="setAddress" @keydown="onLinkKeydown" @blur="onLinkBlur"
        >
      </div>
      <slot v-if="!isEditing && !dragged" :layout="layout"></slot>
    </div>
  </div>
</template>
