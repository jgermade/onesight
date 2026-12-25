<script setup lang="ts">
import { computed, ref } from 'vue'
import { changeOf, FAMILIES, lengthOf, partsFor, pixelsOf, removalOf, valuesIn } from './box-values'
import type { Target } from './rules'
import type { Offered } from './design'
import TokenChips from './TokenChips.vue'
import TypedInput from './TypedInput.vue'

type Space = 'margin' | 'padding'
type Declarations = ReadonlyMap<string, string>
const props = defineProps<{
  element: Element
  css: string
  /** Spaces of the design system. */
  offered: readonly Offered[]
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

/** Where the next value goes. */
const focused = ref<{ kind: Space; part: number }>()
/** The name of a value has no room here: its size is shown. The name is in the title and under the drawing. */
function short(kind: Space, part: number): string {
  const value = written.value[kind]![part] ?? ''
  return value.startsWith('var(') ? shown(FAMILIES[kind].parts[part]!) : value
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
    return emit('change', target, removalOf(kind, declarations, parts))
  }
  if (!CSS.supports(property, value)) return emit('wrong', property, value)
  emit('change', target, changeOf(kind, declarations, parts, value))
}

/** What is typed takes the place of what was there. */
function onFocus(event: FocusEvent, kind: Space, part: number): void {
  focused.value = { kind, part }
  ;(event.currentTarget as HTMLInputElement).select()
}
function pick(reference: string): void {
  if (focused.value) set(focused.value.kind, focused.value.part, reference)
}

/** The last step of the arrows. A key that is held goes faster than the steps are saved. */
let stepped: { property: string; to: number; at: number } | undefined

function onKeydown(event: KeyboardEvent, kind: Space, part: number): void {
  const input = event.currentTarget as HTMLInputElement
  const step = { ArrowUp: 1, ArrowDown: -1 }[event.key]
  if (step === undefined) stepped = undefined
  if (event.key === 'Enter') {
    held.value = { shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey }
    // Without a change there would be no event, and the other sides can still need it.
    if (held.value.shift || held.value.ctrl) {
      event.preventDefault()
      const text = input.value.trim() || input.placeholder
      set(kind, part, text === short(kind, part) ? written.value[kind]![part] ?? text : text)
    }
  } else if (step !== undefined) {
    event.preventDefault()
    const property = FAMILIES[kind].parts[part]!
    const now = stepped?.property === property && event.timeStamp - stepped.at < 1000 ? stepped.to : pixelsOf(input.value || input.placeholder, sizes()) ?? Number(shown(property))
    const next = now + step * (event.shiftKey ? 10 : 1)
    if (kind === 'padding' && next < 0) return
    stepped = { property, to: next, at: event.timeStamp }
    set(kind, part, String(next))
  }
}
</script>

<template>
  <div class="drawing" role="group" aria-label="Space around and inside">
    <template v-for="kind in KINDS" :key="kind">
      <span class="ring" :class="kind">{{ kind }}</span>
      <TypedInput
        v-for="(side, index) in SIDES" :key="`${kind} ${side}`" :class="[kind, side, { has: written[kind]![index] !== undefined }]" :value="short(kind, index)"
        :placeholder="shown(`${kind}-${side}`)" :aria-label="`${kind === 'margin' ? 'Margin' : 'Padding'} ${side}`" :title="written[kind]![index]"
        @commit="set(kind, index, $event)" @keydown="onKeydown($event, kind, index)" @focus="onFocus($event, kind, index)" @blur="focused = undefined"
      />
    </template>
    <span class="core">{{ size }}</span>
  </div>
  <TokenChips v-if="focused && offered.length > 0" kind="space" :items="offered" :value="written[focused.kind]![focused.part] ?? ''" @pick="pick" />
  <p class="hint">Shift+Enter: the four sides. Ctrl+Enter: also the opposite.</p>
</template>
