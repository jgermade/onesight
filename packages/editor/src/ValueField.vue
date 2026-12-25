<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'

const props = defineProps<{
  label: string
  value: string
  placeholder?: string | undefined
  /** Suggestions; the only values allowed if `closed`. */
  options?: readonly string[] | undefined
  closed?: boolean
  multiline?: boolean
  /** The color that the element has, to show it. */
  swatch?: string | undefined
}>()
const emit = defineEmits<{ commit: [value: string] }>()

const id = useId()
const draft = ref(props.value)
const isDirty = ref(false)
const choices = computed(() => {
  const options = props.options ?? []
  return props.value === '' || options.includes(props.value) ? options : [props.value, ...options]
})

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

function onSelect(event: Event): void {
  const select = event.currentTarget as HTMLSelectElement
  const { value } = select
  // Shows the saved value until the change is saved.
  select.value = props.value
  if (value !== props.value) emit('commit', value)
}
</script>

<template>
  <div class="value" :class="{ colored: swatch }">
    <label :for="id">{{ label }}</label>
    <span v-if="swatch" class="color" aria-hidden="true"><i :style="{ background: swatch }"></i></span>
    <select v-if="closed" :id="id" :value="value" @change="onSelect">
      <option value="">{{ placeholder ? `${placeholder} (current)` : '' }}</option>
      <option v-for="choice in choices" :key="choice" :value="choice">{{ choice }}</option>
    </select>
    <textarea v-else-if="multiline" :id="id" rows="3" :value="draft" @input="onInput" @blur="commit" @keydown="onKeydown"></textarea>
    <template v-else>
      <input
        :id="id" type="text" autocomplete="off" spellcheck="false" :value="draft" :placeholder="placeholder"
        :list="options?.length ? `${id}-options` : undefined" @input="onInput" @blur="commit" @keydown="onKeydown"
      >
      <datalist v-if="options?.length" :id="`${id}-options`">
        <option v-for="option in options" :key="option" :value="option"></option>
      </datalist>
    </template>
  </div>
</template>
