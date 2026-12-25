<script setup lang="ts">
import { computed, ref } from 'vue'
import { changeOf, FAMILIES, lengthOf, partsFor, pixelsOf, valuesIn } from './box-values'
import type { Target } from './rules'
import TypedInput from './TypedInput.vue'

type Space = 'margin' | 'padding'
type Declarations = ReadonlyMap<string, string>
const props = defineProps<{
  element: Element
  css: string
  /** The rule to change for one of them, with what it has. */
  ruleFor: (kind: Space) => { readonly target: Target; readonly declarations: Declarations }
}>()
const emit = defineEmits<{ change: [target: Target, declarations: Record<string, string | null>]; wrong: [property: string, value: string] }>()

const SIDES = ['top', 'right', 'bottom', 'left'] as const
const KINDS = ['margin', 'padding'] as const
const style = computed(() => {
  void props.css
  return props.element.ownerDocument.defaultView!.getComputedStyle(props.element)
})
const rules = computed(() => ({ margin: props.ruleFor('margin'), padding: props.ruleFor('padding') }))
const written = computed(() => Object.fromEntries(KINDS.map((kind) => [kind, valuesIn(kind, rules.value[kind].declarations)])))
const shown = (property: string): string => String(Math.round(Number.parseFloat(style.value.getPropertyValue(property)) || 0))
const size = computed(() => {
  void props.css
  const { width, height } = props.element.getBoundingClientRect()
  return `${Math.round(width)} × ${Math.round(height)}`
})
const sizes = (): { root: number; own: number } => {
  const view = props.element.ownerDocument.defaultView!
  return { root: Number.parseFloat(view.getComputedStyle(props.element.ownerDocument.documentElement).fontSize), own: Number.parseFloat(style.value.fontSize) }
}

/** The keys that were held when the value was given, as with the handles of the canvas. */
const held = ref({ shift: false, ctrl: false })

function set(kind: Space, part: number, text: string): void {
  const property = FAMILIES[kind].parts[part]!
  const { target, declarations } = rules.value[kind]
  const before = written.value[kind]![part]
  // Without a unit, they are pixels, in the unit that was there.
  const value = /^-?[\d.]+$/.test(text) ? lengthOf(Number(text), before, sizes()) : text
  const parts = partsFor(kind, part, held.value)
  held.value = { shift: false, ctrl: false }
  if (value === '') {
    if (before === undefined) return
    const names = [...parts.map((index) => FAMILIES[kind].parts[index]!)]
    // The others stay as they are.
    const rest = Object.fromEntries(written.value[kind]!.flatMap((own, index) => (own === undefined || parts.includes(index) ? [] : [[FAMILIES[kind].parts[index]!, own]])))
    const own = [FAMILIES[kind].shorthand, ...Object.keys(FAMILIES[kind].pairs), ...names].filter((name) => declarations.has(name))
    return emit('change', target, { ...Object.fromEntries(own.map((name) => [name, null])), ...rest })
  }
  if (!CSS.supports(property, value)) return emit('wrong', property, value)
  emit('change', target, changeOf(kind, declarations, parts, value))
}

function onKeydown(event: KeyboardEvent, kind: Space, part: number): void {
  const input = event.currentTarget as HTMLInputElement
  const step = { ArrowUp: 1, ArrowDown: -1 }[event.key]
  if (event.key === 'Enter') {
    held.value = { shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey }
    // Without a change there would be no event, and the other sides can still need it.
    if (held.value.shift || held.value.ctrl) {
      event.preventDefault()
      set(kind, part, input.value.trim() || input.placeholder)
    }
  } else if (step !== undefined) {
    event.preventDefault()
    const now = pixelsOf(input.value || input.placeholder, sizes()) ?? Number(shown(FAMILIES[kind].parts[part]!))
    const next = now + step * (event.shiftKey ? 10 : 1)
    if (kind === 'padding' && next < 0) return
    set(kind, part, String(next))
  }
}
</script>

<template>
  <div class="drawing" role="group" aria-label="Space around and inside">
    <template v-for="kind in KINDS" :key="kind">
      <span class="ring" :class="kind">{{ kind }}</span>
      <TypedInput
        v-for="(side, index) in SIDES" :key="`${kind} ${side}`" :class="[kind, side, { has: written[kind]![index] !== undefined }]" :value="written[kind]![index] ?? ''"
        :placeholder="shown(`${kind}-${side}`)" :aria-label="`${kind === 'margin' ? 'Margin' : 'Padding'} ${side}`" :title="written[kind]![index]"
        @commit="set(kind, index, $event)" @keydown="onKeydown($event, kind, index)"
      />
    </template>
    <span class="core">{{ size }}</span>
  </div>
  <p class="hint">Shift+Enter: the four sides. Ctrl+Enter: also the opposite.</p>
</template>
