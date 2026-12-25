<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { Gradient } from './gradient'
import { addStop, angleOf, moveStop, parseGradient, positionsOf, removeStop, writeGradient } from './gradient'

const props = defineProps<{
  value: string
  /** Colors of the project. */
  colors: readonly { readonly reference: string; readonly value: string }[]
  /** A color without custom properties, that this page does not have. */
  resolve: (color: string) => string
}>()
const emit = defineEmits<{ preview: [value: string]; back: []; save: [value: string] }>()

const saved = computed(() => parseGradient(props.value))
/** While it is being changed. */
const draft = shallowRef<Gradient>()
const now = computed(() => draft.value ?? saved.value)
watch(() => props.value, () => { draft.value = undefined })
const chosen = ref(0)
const current = computed(() => Math.min(chosen.value, (now.value?.stops.length ?? 1) - 1))
const color = computed(() => now.value?.stops[current.value]?.color ?? '')
const wrong = ref(false)
const bar = useTemplateRef<HTMLElement>('bar')

const stops = computed(() => {
  const list = now.value?.stops ?? []
  const positions = positionsOf(list)
  return list.map((stop, index) => ({ ...stop, shown: props.resolve(stop.color), at: Math.round(positions[index]!) }))
})
const track = computed(() => `linear-gradient(90deg, ${stops.value.map(({ shown, at }) => `${shown} calc(8px + (100% - 16px) * ${at / 100})`).join(', ')})`)

function show(gradient: Gradient): void {
  draft.value = gradient
  emit('preview', writeGradient(gradient))
}
function save(gradient: Gradient): void {
  const text = writeGradient(gradient)
  if (text === props.value) return goBack()
  draft.value = gradient
  emit('save', text)
}
function goBack(): void {
  draft.value = undefined
  emit('back')
}

const placeOf = (event: PointerEvent): number => {
  const { left, width } = bar.value!.getBoundingClientRect()
  return Math.min(100, Math.max(0, ((event.clientX - left) / width) * 100))
}
/** The color that the gradient has at a place. */
function colorAt(at: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = 101
  canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  const fill = context.createLinearGradient(0, 0, 101, 0)
  for (const stop of stops.value) fill.addColorStop(Math.min(1, Math.max(0, stop.at / 100)), stop.shown)
  context.fillStyle = fill
  context.fillRect(0, 0, 101, 1)
  const [r, g, b, alpha] = context.getImageData(Math.round(at), 0, 1, 1).data
  if (alpha! < 255) return `rgb(${r} ${g} ${b} / ${Number((alpha! / 255).toFixed(2))})`
  return `#${[r, g, b].map((part) => part!.toString(16).padStart(2, '0')).join('')}`
}

let pulled: { index: number; from: number; isMoved: boolean } | undefined
function onPointerdown(event: PointerEvent): void {
  if (event.button !== 0 || !now.value) return
  const stop = (event.target as Element).closest<HTMLElement>('[role="slider"]')
  if (stop) {
    chosen.value = Number(stop.dataset['index'])
    pulled = { index: chosen.value, from: event.clientX, isMoved: false }
  } else {
    const at = placeOf(event)
    const { gradient, index } = addStop(now.value, at, colorAt(at))
    chosen.value = index
    pulled = { index, from: event.clientX, isMoved: true }
    show(gradient)
  }
  bar.value!.setPointerCapture(event.pointerId)
  event.preventDefault()
  void nextTick(() => focusStop())
}
function onPointermove(event: PointerEvent): void {
  if (!pulled || !now.value) return
  if (!pulled.isMoved && Math.abs(event.clientX - pulled.from) < 3) return
  pulled.isMoved = true
  show(moveStop(now.value, pulled.index, placeOf(event)))
}
function onPointerup(): void {
  const isMoved = pulled?.isMoved
  pulled = undefined
  if (isMoved && draft.value) save(draft.value)
}
function onPointercancel(): void {
  pulled = undefined
  goBack()
}
const focusStop = (): void => bar.value?.querySelector<HTMLElement>(`[data-index="${current.value}"]`)?.focus({ preventScroll: true })

function onKeydown(event: KeyboardEvent, index: number): void {
  if (!now.value) return
  const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
  if (step !== undefined) {
    event.preventDefault()
    chosen.value = index
    save(moveStop(now.value, index, stops.value[index]!.at + step * (event.shiftKey ? 10 : 1)))
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    remove(index)
  }
}
function remove(index: number): void {
  if (!now.value || now.value.stops.length < 3) return
  chosen.value = Math.max(0, index - 1)
  save(removeStop(now.value, index))
  void nextTick(focusStop)
}

const withColor = (value: string): Gradient => ({ ...now.value!, stops: now.value!.stops.with(current.value, { ...now.value!.stops[current.value]!, color: value }) })
const isColor = (value: string): boolean => CSS.supports('color', value)
function typeColor(value: string): void {
  wrong.value = !isColor(value)
  if (!wrong.value) save(withColor(value))
}
const hex = computed(() => {
  const context = document.createElement('canvas').getContext('2d')!
  context.fillStyle = props.resolve(color.value)
  const text = context.fillStyle
  if (text.startsWith('#')) return text
  return `#${(text.match(/[\d.]+/g) ?? []).slice(0, 3).map((part) => Math.round(Number(part)).toString(16).padStart(2, '0')).join('')}`
})
const turned = (degrees: string): Gradient => ({ ...now.value!, shape: `${degrees}deg` })
function setKind(kind: Gradient['kind']): void {
  if (now.value && now.value.kind !== kind) save({ kind, shape: undefined, stops: now.value.stops })
}
const valueOf = (event: Event): string => (event.currentTarget as HTMLInputElement).value.trim()
</script>

<template>
  <div v-if="now" class="gradient">
    <div
      ref="bar" class="gradient-bar" title="Click to add a color" @pointerdown="onPointerdown" @pointermove="onPointermove"
      @pointerup="onPointerup" @pointercancel="onPointercancel"
    >
      <span class="gradient-track"><i :style="{ background: track }"></i></span>
      <span
        v-for="(stop, index) in stops" :key="index" role="slider" tabindex="0" :data-index="index" :class="{ chosen: index === current }"
        :aria-label="`Color ${index + 1}`" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="stop.at" :aria-valuetext="`${stop.color} at ${stop.at}%`"
        :style="{ left: `${stop.at}%`, '--color': stop.shown }" @focus="chosen = index" @keydown="onKeydown($event, index)"
      ></span>
    </div>
    <div class="swatches" role="group" :aria-label="`Color ${current + 1} of the gradient`">
      <button
        v-for="item in colors" :key="item.reference" type="button" class="swatch" :style="{ '--color': item.value }"
        :title="item.reference.slice(4, -1)" :aria-label="item.reference.slice(4, -1)" :aria-pressed="color === item.reference"
        @pointerenter="show(withColor(item.reference))" @pointerleave="goBack" @click="save(withColor(item.reference))"
      ></button>
    </div>
    <div class="custom">
      <input type="color" aria-label="Pick: gradient color" :value="hex" @input="show(withColor(valueOf($event)))" @change="save(withColor(valueOf($event)))">
      <input type="text" aria-label="Value: gradient color" :value="color" :aria-invalid="wrong" autocomplete="off" spellcheck="false" @change="typeColor(valueOf($event))">
      <button type="button" :disabled="stops.length < 3" aria-label="Remove the color" @click="remove(current)">Remove</button>
    </div>
    <small v-if="wrong" role="alert">Not a color.</small>
    <div class="options">
      <button type="button" aria-label="Linear" title="Linear" :aria-pressed="now.kind === 'linear'" @click="setKind('linear')"><i class="sample linear"></i></button>
      <button type="button" aria-label="Radial" title="Radial" :aria-pressed="now.kind === 'radial'" @click="setKind('radial')"><i class="sample radial"></i></button>
    </div>
    <label v-if="now.kind === 'linear'" class="range">
      <input type="range" aria-label="Angle" min="0" max="359" :value="angleOf(now)" @input="show(turned(valueOf($event)))" @change="save(turned(valueOf($event)))">
      <output>{{ angleOf(now) }}°</output>
    </label>
  </div>
</template>
