<script setup lang="ts">
import { ref, useId, watch } from 'vue'
import type { Offered, ValueKind } from './design'
import TokenChips from './TokenChips.vue'

const props = defineProps<{
  label: string
  value: string
  placeholder?: string | undefined
  /** Suggestions. */
  options?: readonly string[] | undefined
  /** Values of the design system, shown while it is being changed. */
  kind?: ValueKind | undefined
  offered?: readonly Offered[]
  multiline?: boolean
  /** The color that the element has, to show it. */
  swatch?: string | undefined
}>()
const emit = defineEmits<{ commit: [value: string] }>()

const isFocused = ref(false)
const id = useId()
const draft = ref(props.value)
const isDirty = ref(false)

// A change from outside does not take away what someone is typing.
watch(() => props.value, (value) => { if (!isDirty.value) draft.value = value })

function onInput(event: Event): void {
  draft.value = (event.currentTarget as HTMLInputElement | HTMLTextAreaElement).value
  isDirty.value = draft.value !== props.value
}

function commit(): void {
  if (!isDirty.value) return
  isDirty.value = false
  emit('commit', draft.value)
}

function leave(): void {
  isFocused.value = false
  commit()
}
function pick(reference: string): void {
  draft.value = reference
  isDirty.value = reference !== props.value
  commit()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    commit()
  } else if (event.key === 'Escape' && isDirty.value) {
    event.stopPropagation()
    draft.value = props.value
    isDirty.value = false
  } else if ((event.ctrlKey || event.metaKey) && 'zy'.includes(event.key.toLowerCase()) && isDirty.value) {
    // The browser undoes the typing; the project is not involved yet.
    event.stopPropagation()
  }
}
</script>

<template>
  <div class="value" :class="{ colored: swatch }">
    <label :for="id">{{ label }}</label>
    <span v-if="swatch" class="color" aria-hidden="true"><i :style="{ background: swatch }"></i></span>
    <textarea v-if="multiline" :id="id" rows="3" :value="draft" @input="onInput" @blur="commit" @keydown="onKeydown"></textarea>
    <template v-else>
      <input
        :id="id" type="text" autocomplete="off" spellcheck="false" :value="draft" :placeholder="placeholder"
        :list="options?.length ? `${id}-options` : undefined" @input="onInput" @focus="isFocused = true" @blur="leave" @keydown="onKeydown"
      >
      <TokenChips v-if="isFocused && kind && offered?.length" :kind="kind" :items="offered" :value="draft" @pick="pick" />
      <datalist v-if="options?.length" :id="`${id}-options`">
        <option v-for="option in options" :key="option" :value="option"></option>
      </datalist>
    </template>
  </div>
</template>
