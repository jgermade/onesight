<script setup lang="ts">
import type { CompiledProject, Fixture } from '@onesight/core'
import { renderComponent } from '@onesight/render'
import { inject, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import type { Framing } from './thumbs'
import { frameOf, NARROW, THUMBS, WIDE } from './thumbs'

const props = defineProps<{ name: string }>()
const thumbs = inject(THUMBS)!

const box = useTemplateRef<HTMLElement>('box')
const frame = useTemplateRef<HTMLIFrameElement>('frame')
/** A frame is only made when it is going to be seen. */
const isWanted = ref(false)
const isShown = ref(false)
const framing = ref<Framing>({ width: WIDE, height: 800, scale: 0.1 })
let isVisible = false
let isOld = true
let timer: ReturnType<typeof setTimeout> | undefined
let visibility: IntersectionObserver | undefined
let sizes: ResizeObserver | undefined

function render(): void {
  const page = frame.value?.contentDocument
  const content = thumbs.value
  if (!page?.body || !content) return
  isOld = false
  const fixture = content.fixtureOf(props.name)
  const root = fixture && draw(page, content.project, fixture, content.files)
  if (!root) {
    isShown.value = false
    return
  }
  for (const [id, css] of [['site', content.siteStyles], ['components', content.styles], ['still', STILL]] as const) {
    let style = page.getElementById(id)
    if (!style) page.head.append(style = Object.assign(page.createElement('style'), { id }))
    if (style.textContent !== css) style.textContent = css
  }
  page.body.replaceChildren(root)
  fit()
  sizes?.disconnect()
  sizes = new ResizeObserver(fit)
  sizes.observe(root)
}

/** Nothing moves in a miniature: what enters is already in its place. */
const STILL = `*, ::before, ::after { animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; transition: none !important; }
body { margin: 0 !important; overflow: hidden !important; }`

/** `undefined` if its example does not match the component, which is told elsewhere. */
function draw(page: Document, project: CompiledProject, { props: values, slots = {} }: Fixture, files: string | undefined): Element | undefined {
  try {
    if (files === undefined) return renderComponent(project, props.name, { props: values, slots }, page)
    // Where nothing is loaded, until the addresses are right.
    const root = renderComponent(project, props.name, { props: values, slots }, document.implementation.createHTMLDocument())
    for (const element of [root, ...root.querySelectorAll('[src], [srcset], [poster]')]) {
      for (const name of ['src', 'srcset', 'poster']) {
        const value = element.getAttribute(name)
        if (value !== null) element.setAttribute(name, value.replace(name === 'srcset' ? /(^|,\s*)\/(?!\/)/g : /^()\/(?!\/)/, `$1${files}/`))
      }
    }
    return page.adoptNode(root)
  } catch {
    return undefined
  }
}

/** Measured in a screen and, if it is not much there, in a narrow one. */
function fit(): void {
  const [element, holder] = [frame.value, box.value]
  const body = element?.contentDocument?.body
  const root = body?.firstElementChild
  if (!element || !holder || !body || !root) return
  body.style.padding = '0'
  const measure = (width: number): DOMRect => {
    element.style.width = `${width}px`
    element.style.height = '800px'
    return root.getBoundingClientRect()
  }
  let size = measure(WIDE)
  if (size.height < 320) size = measure(NARROW)
  const next = frameOf(size, holder.clientWidth, holder.clientHeight)
  body.style.padding = next.padding
  element.style.width = `${next.width}px`
  element.style.height = `${next.height}px`
  framing.value = next
  isShown.value = size.width > 0 && size.height > 0
}

function refresh(): void {
  isOld = true
  if (!isVisible) return
  isWanted.value = true
  clearTimeout(timer)
  timer = setTimeout(render, 250)
}
watch([thumbs, () => props.name], refresh)
onMounted(() => {
  visibility = new IntersectionObserver((entries) => {
    isVisible = entries.at(-1)!.isIntersecting
    if (isVisible && isOld) refresh()
  }, { rootMargin: '100px' })
  visibility.observe(box.value!)
})
onUnmounted(() => {
  clearTimeout(timer)
  visibility?.disconnect()
  sizes?.disconnect()
})
</script>

<template>
  <div ref="box" class="thumb" :class="{ shown: isShown }" aria-hidden="true" inert>
    <AppIcon v-if="!isShown" name="component" />
    <iframe
      v-if="isWanted" ref="frame" sandbox="allow-same-origin" tabindex="-1" srcdoc="<!DOCTYPE html><html><head></head><body></body></html>"
      :style="{ transform: `scale(${framing.scale})` }" @load="render"
    ></iframe>
  </div>
</template>
