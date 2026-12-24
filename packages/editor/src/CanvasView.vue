<script setup lang="ts">
import type { CompiledProject, NodePath } from '@onesight/core'
import { renderComponent, renderStyles } from '@onesight/render'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { Fixture } from './project'
import type { Rendered } from './rendered'
import { renderedFrom } from './rendered'
import { contains, idOf } from './tree'

const props = defineProps<{
  project: CompiledProject
  component: string
  fixture: Fixture
  /** Viewport width in pixels, or `undefined` to fill the space. */
  width: number | undefined
  selected: NodePath | undefined
  hovered: NodePath | undefined
}>()
const emit = defineEmits<{ select: [id: string | undefined]; hover: [id: string | undefined]; edit: []; rendered: [rendered: Rendered] }>()

interface Box { left: number; top: number; width: number; height: number }

const MARGIN = 24
const frame = ref<HTMLIFrameElement>()
const height = ref(200)
/** Where each rendered node comes from. Replaced on every render. */
let origins = new Map<Node, NodePath>()
/** Changes when the boxes have to be measured again. */
const layout = shallowRef({})
let observer: ResizeObserver | undefined

function render(): void {
  const page = frame.value?.contentDocument
  if (!page?.body) return
  let style = page.querySelector('style')
  if (!style) {
    style = page.createElement('style')
    page.head.append(style)
  }
  style.textContent = renderStyles(props.project)
  page.body.style.margin = `${MARGIN}px`
  origins = new Map()
  const { props: values, slots = {} } = props.fixture
  page.body.replaceChildren(renderComponent(props.project, props.component, {
    props: values, slots, onNode: (node, at) => origins.set(node, at),
  }, page))
  measure()
  emit('rendered', renderedFrom(origins))
}

function measure(): void {
  const page = frame.value?.contentDocument
  if (!page?.body) return
  const bottoms = [...page.body.querySelectorAll('*')].map((element) => element.getBoundingClientRect().bottom)
  height.value = Math.ceil(Math.max(120, ...bottoms) + MARGIN)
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

/** The node of the document under the pointer, if any. */
function nodeUnder(event: MouseEvent): string | undefined {
  let element: Node | null | undefined = frame.value?.contentDocument?.elementFromPoint(event.offsetX, event.offsetY)
  for (; element; element = element.parentNode) {
    const at = origins.get(element)
    if (at) return idOf(at)
  }
  return undefined
}

const pixels = ({ left, top, width, height }: Box): Record<string, string> => ({
  left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
})

watch(() => [props.project, props.component, props.fixture], render)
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
        @pointermove="emit('hover', nodeUnder($event))"
        @pointerleave="emit('hover', undefined)"
        @click="emit('select', nodeUnder($event))"
        @dblclick="emit('edit')"
      ></div>
      <div class="marks" aria-hidden="true">
        <div v-for="(box, index) in hoveredBoxes" :key="index" class="mark hover" :style="pixels(box)"></div>
        <div v-for="(box, index) in selectedBoxes" :key="index" class="mark selection" :style="pixels(box)"></div>
      </div>
    </div>
  </div>
</template>
