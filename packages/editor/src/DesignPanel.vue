<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import type { ValueGroup, ValueKind } from './design'
import { isValueName, kindOf, pixelsIn, resolveValue, shortLength, VALUE_GROUPS } from './design'
import type { Brand, DesignValue, NameChange, ValueChange } from './project'
import AppIcon from './AppIcon.vue'
import NameChanger from './NameChanger.vue'
import TypedInput from './TypedInput.vue'

const props = defineProps<{ values: readonly DesignValue[]; brand: Brand | undefined }>()
const emit = defineEmits<{
  save: [changes: ValueChange[]]
  /** Changes a name everywhere. */
  name: [change: NameChange]
  /** Gives a value to the brand. */
  share: [name: string]
  /** A value that is not saved yet, or `undefined` to go back. */
  preview: [value: { name: string; value: string } | undefined]
}>()

const id = useId()
const texts = computed(() => new Map(props.values.map(({ name, value }) => [name, value])))
const shown = computed(() => props.values.map((item) => {
  const resolved = resolveValue(item.value, texts.value)
  return { ...item, resolved, kind: kindOf(item.name, resolved) }
}))
type Shown = (typeof shown)['value'][number]
/** Lengths go from the smallest, wherever they are written. */
const sorted = (kind: ValueKind, items: Shown[]): Shown[] =>
  (['space', 'radius', 'size', 'width'].includes(kind) ? items.sort((a, b) => pixelsIn(a.resolved) - pixelsIn(b.resolved)) : items)
const groups = computed(() => VALUE_GROUPS.map((group) => ({ ...group, items: sorted(group.kind, shown.value.filter(({ kind }) => kind === group.kind)) }))
  .filter(({ kind, items }) => items.length > 0 || !['width', 'other'].includes(kind)))

const chosenName = ref<string>()
/** Whether a value of the brand is changed only in this project. */
const isOnlyHere = ref(false)
const chosen = computed(() => shown.value.find(({ name }) => name === chosenName.value))
const wrong = ref<string>()
/** Whether the chosen one is getting another name, or going away. */
const naming = ref<'rename' | 'remove'>()
function startNaming(what: 'rename' | 'remove'): void {
  naming.value = naming.value === what ? undefined : what
}
function setName(change: NameChange): void {
  // It stays chosen with its new name, if it is saved.
  if (change.action === 'rename') renamed = change
  emit('name', change)
}
let renamed: { name: string; to: string } | undefined
watch(() => props.values, (values) => {
  if (renamed && chosenName.value === renamed.name && values.some(({ name }) => name === renamed!.to)) chosenName.value = renamed.to
  renamed = undefined
}, { flush: 'sync' })
watch(chosenName, () => { naming.value = undefined })
/** The ones that can take its place. */
const othersLike = ({ name, kind }: Shown): string[] => shown.value.filter((item) => item.kind === kind && item.name !== name).map((item) => item.name)
watch([chosenName, () => props.values], () => { wrong.value = undefined })
function choose(name: string): void {
  chosenName.value = chosenName.value === name ? undefined : name
  isOnlyHere.value = false
  adding.value = undefined
  emit('preview', undefined)
  // Its fields are under the others of its kind, which can be many.
  void nextTick(() => document.querySelector('.design .editor')?.scrollIntoView({ block: 'nearest' }))
}

/** The property that would take it, to refuse what is not a value. */
const PROPERTY: Partial<Record<ValueKind, string>> = {
  color: 'color', space: 'width', radius: 'border-radius', size: 'font-size', font: 'font-family', shadow: 'box-shadow', width: 'width',
}
function isValue(kind: ValueKind, value: string): boolean {
  const property = PROPERTY[kind]
  return value !== '' && (property === undefined || CSS.supports(property, resolveValue(value, texts.value)))
}
function save(item: Shown, value: string): void {
  if (value === item.value) return emit('preview', undefined)
  if (!isValue(item.kind, value)) {
    wrong.value = `"${value}" does not work as ${ARTICLES[item.kind]}.`
    return emit('preview', undefined)
  }
  emit('save', [{ name: item.name, before: item.value, value, ...(isOnlyHere.value && item.place === 'brand' && { here: true }) }])
}
const ARTICLES: Record<ValueKind, string> = {
  color: 'a color', space: 'a space', radius: 'a corner', size: 'a text size', font: 'a font', shadow: 'a shadow', width: 'a width', other: 'a value',
}
function remove({ name, value }: Shown): void {
  chosenName.value = undefined
  emit('save', [{ name, before: value, value: null }])
}

/** What the color field of the browser takes. The transparency is kept apart. */
function hexOf(color: string): string {
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  context.fillStyle = color
  context.fillRect(0, 0, 1, 1)
  const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data
  const isClear = alpha! > 0 && alpha! < 255
  return `#${[r, g, b].map((part) => Math.min(255, part!).toString(16).padStart(2, '0')).join('')}${isClear ? alpha!.toString(16).padStart(2, '0') : ''}`
}
const picked = (item: Shown, event: Event): string => (event.currentTarget as HTMLInputElement).value + hexOf(item.resolved).slice(7)

/** Only a plain length can be pulled. */
const isPlain = ({ kind, value }: Shown): boolean => ['space', 'radius', 'size', 'width'].includes(kind) && /^[\d.]+(?:px|rem|em)$/.test(value)
const limitOf = ({ kind, value }: Shown): number => Math.max(({ space: 128, radius: 48, size: 96, width: 1600 } as Partial<Record<ValueKind, number>>)[kind] ?? 100, pixelsIn(value))
function pulled({ value }: Shown, event: Event): string {
  const pixels = Number((event.currentTarget as HTMLInputElement).value)
  const unit = /[a-z]+$/.exec(value)![0]
  return `${unit === 'px' ? pixels : Number((pixels / 16).toFixed(4))}${unit}`
}

const adding = ref<ValueKind>()
const newName = ref('')
const newValue = ref('')
const nameField = ref<HTMLInputElement[]>()
async function startAdding(group: ValueGroup): Promise<void> {
  chosenName.value = undefined
  adding.value = adding.value === group.kind ? undefined : group.kind
  newName.value = group.prefix
  newValue.value = group.initial
  wrong.value = undefined
  await nextTick()
  const field = nameField.value?.[0]
  field?.focus()
  field?.setSelectionRange(group.prefix.length, group.prefix.length)
}
function add(kind: ValueKind): void {
  const [name, value] = [newName.value.trim(), newValue.value.trim()]
  if (!isValueName(name) || name.endsWith('-')) wrong.value = 'Give it a name, such as --color-accent.'
  else if (texts.value.has(name)) wrong.value = `There is already a "${name}".`
  else if (!isValue(kind, value)) wrong.value = `"${value}" does not work as ${ARTICLES[kind]}.`
  else {
    adding.value = undefined
    chosenName.value = name
    emit('save', [{ name, before: null, value }])
  }
}
const scaleOf = ({ prefix, scale = [] }: ValueGroup): ValueChange[] =>
  scale.filter(([name]) => !texts.value.has(prefix + name)).map(([name, value]) => ({ name: prefix + name, before: null, value }))

/** How a value is seen in its tile. */
function lookOf({ kind, resolved }: Shown): Record<string, string> {
  if (kind === 'color') return { background: resolved }
  if (kind === 'radius') return { 'border-top-left-radius': resolved }
  if (kind === 'shadow') return { 'box-shadow': resolved }
  if (kind === 'space') return { width: `${Math.min(64, pixelsIn(resolved))}px` }
  if (kind === 'size') return { 'font-size': `${Math.min(34, pixelsIn(resolved))}px` }
  return kind === 'font' ? { 'font-family': resolved } : {}
}
const labelOf = (name: string, prefix: string): string => (name.startsWith(prefix) && name !== prefix ? name.slice(prefix.length) : name.slice(2))
</script>

<template>
  <div class="design">
    <header><h2>Design values</h2></header>
    <slot></slot>
    <p class="note">Every component that uses one changes with it. The menus offer them.</p>
    <div v-if="values.length === 0" class="group"><button type="button" class="action primary" @click="emit('save', VALUE_GROUPS.flatMap(scaleOf))">Start with usual values of every kind</button></div>
    <section v-for="group in groups" :key="group.kind" class="group" :aria-label="group.title">
      <div class="title">
        <h3>{{ group.title }}</h3>
        <button type="button" :aria-expanded="adding === group.kind" :aria-label="`Add to ${group.title}`" @click="startAdding(group)">Add</button>
      </div>
      <div v-if="group.items.length > 0" class="tiles" :class="group.kind">
        <button
          v-for="item in group.items" :key="item.name" type="button" class="tile" :aria-label="item.name" :aria-expanded="chosenName === item.name"
          :title="`${item.name}: ${item.value}`" @click="choose(item.name)"
        >
          <span class="sight" :class="item.kind" aria-hidden="true">
            <i v-if="item.kind !== 'size' && item.kind !== 'font' && item.kind !== 'width' && item.kind !== 'other'" :style="lookOf(item)"></i>
            <b v-else-if="item.kind === 'size' || item.kind === 'font'" :style="lookOf(item)">Aa</b>
            <small v-else>{{ shortLength(item.resolved) }}</small>
          </span>
          <span class="name"><AppIcon v-if="item.place === 'brand'" name="brand" />{{ labelOf(item.name, group.prefix) }}</span>
        </button>
      </div>
      <button v-else-if="group.scale && adding !== group.kind" type="button" class="action" @click="emit('save', scaleOf(group))">Start with a usual set</button>

      <form v-if="adding === group.kind" class="editor" :aria-label="`New in ${group.title}`" @submit.prevent="add(group.kind)">
        <div class="value"><label :for="`${id}-name`">Name</label><input :id="`${id}-name`" ref="nameField" v-model="newName" autocomplete="off" spellcheck="false"></div>
        <div class="value" :class="{ colored: group.kind === 'color' }">
          <label :for="`${id}-value`">Value</label>
          <input v-if="group.kind === 'color'" v-model="newValue" type="color" class="color" aria-label="Pick the color">
          <input :id="`${id}-value`" v-model="newValue" autocomplete="off" spellcheck="false">
        </div>
        <p v-if="wrong" class="problem" role="alert">{{ wrong }}</p>
        <button type="submit" class="action">Create</button>
      </form>

      <div v-if="chosen && chosen.kind === group.kind" :key="chosen.name" class="editor" role="group" :aria-label="chosen.name">
        <div class="titled">
          <strong>{{ chosen.name }}</strong>
          <span class="tools">
            <button type="button" aria-label="Rename" title="Rename" :aria-pressed="naming === 'rename'" @click="startNaming('rename')"><AppIcon name="pencil" /></button>
            <button v-if="chosen.place !== 'project' || chosen.brandValue === undefined" type="button" aria-label="Delete" title="Delete" :aria-pressed="naming === 'remove'" @click="startNaming('remove')"><AppIcon name="trash" /></button>
          </span>
        </div>
        <NameChanger v-if="naming" :key="naming" kind="value" :name="chosen.name" :what="naming" :others="othersLike(chosen)" @change="setName" @cancel="naming = undefined" />
        <div class="value" :class="{ colored: chosen.kind === 'color' }">
          <label :for="`${id}-now`">Value</label>
          <input
            v-if="chosen.kind === 'color'" type="color" class="color" :aria-label="`Pick ${chosen.name}`" :value="hexOf(chosen.resolved).slice(0, 7)"
            @input="emit('preview', { name: chosen.name, value: picked(chosen, $event) })" @change="save(chosen, picked(chosen, $event))"
          >
          <TypedInput :id="`${id}-now`" :value="chosen.value" @commit="save(chosen, $event)" />
        </div>
        <label v-if="isPlain(chosen)" class="range">
          <input
            type="range" min="0" :max="limitOf(chosen)" :value="pixelsIn(chosen.value)" :aria-label="`Size of ${chosen.name}`"
            @input="emit('preview', { name: chosen.name, value: pulled(chosen, $event) })" @change="save(chosen, pulled(chosen, $event))"
          >
          <output>{{ shortLength(chosen.value) }}px</output>
        </label>
        <p v-if="wrong" class="problem" role="alert">{{ wrong }}</p>
        <div class="uses">
          <span class="hint">{{ chosen.uses === 0 ? 'Not used yet.' : `Used ${chosen.uses} ${chosen.uses === 1 ? 'time' : 'times'}.` }}</span>
          <button v-if="chosen.place === 'project' && chosen.brandValue !== undefined" type="button" class="action" @click="remove(chosen)">Back to the brand</button>
        </div>
        <label v-if="chosen.place === 'brand'" class="check"><input v-model="isOnlyHere" type="checkbox">Change it only in this project</label>
        <button v-else-if="brand && chosen.place === 'project'" type="button" class="action" @click="emit('share', chosen.name)">Share it with the brand</button>
      </div>
    </section>
  </div>
</template>
