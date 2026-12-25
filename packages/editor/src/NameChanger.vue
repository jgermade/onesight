<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { componentName } from './names'
import type { NameChange, NamedKind, Uses } from './project'

/** Renames or deletes something that others use, and says first what changes with it. */
const props = defineProps<{
  kind: NamedKind
  name: string
  what: 'rename' | 'remove'
  /** The values that can take the place of this one. */
  others?: readonly string[]
}>()
const emit = defineEmits<{ change: [change: NameChange]; cancel: [] }>()

const uses = shallowRef<Uses>()
onMounted(async () => {
  // Without it, the change can still be made: the server knows whether it is possible.
  uses.value = await fetch(`/api/uses?${new URLSearchParams({ kind: props.kind, name: props.name })}`).then((response) => (response.ok ? response.json() : undefined), () => undefined)
})

const list = (items: readonly string[]): string => new Intl.ListFormat('en').format(items)
const times = (count: number): string => (count === 1 ? 'once' : `${count} times`)
const reach = computed(() => {
  if (!uses.value) return ''
  const { count, components, projects, isCopy } = uses.value
  if (isCopy && props.what === 'remove') return 'It is the one of this project. The one of the brand comes back.'
  const where = props.kind === 'component' ? `Used in ${list(components)}` : `Used ${times(count)}`
  return count === 0 ? 'Nothing uses it.' : `${where}${projects.length > 1 ? `. It is shared by ${list(projects)}` : ''}.`
})
/** A component that others use has nothing to go in its place. */
const isBlocked = computed(() => props.what === 'remove' && props.kind === 'component' && uses.value !== undefined && uses.value.count > 0 && !uses.value.isCopy)
const needsOther = computed(() => props.what === 'remove' && props.kind === 'value' && (uses.value?.count ?? 0) > 0)

const typed = ref(props.name)
const field = useTemplateRef<HTMLInputElement>('field')
onMounted(() => {
  field.value?.focus()
  field.value?.select()
})
const wanted = computed(() => {
  const text = typed.value.trim()
  return props.kind === 'component' ? componentName(text) : text === '' || text.startsWith('--') ? text : `--${text}`
})
const instead = ref('')
const canChange = computed(() => (props.what === 'rename' ? wanted.value !== '' && wanted.value !== props.name : uses.value !== undefined && !isBlocked.value && (!needsOther.value || instead.value !== '')))
function submit(): void {
  const { kind, name } = props
  if (!canChange.value) return
  if (props.what === 'rename') emit('change', { action: 'rename', kind, name, to: wanted.value })
  else emit('change', needsOther.value ? { action: 'replace', name, to: instead.value } : { action: 'remove', kind, name })
}
</script>

<template>
  <form class="changer" :aria-label="`${what === 'rename' ? 'Rename' : 'Delete'} ${name}`" @submit.prevent="submit" @keydown.esc.stop="emit('cancel')">
    <input v-if="what === 'rename'" ref="field" v-model="typed" aria-label="New name" autocomplete="off" spellcheck="false" maxlength="80">
    <small v-if="what === 'rename' && wanted !== '' && wanted !== typed.trim()">It will be “{{ wanted }}”.</small>
    <p class="hint">{{ reach }}{{ isBlocked ? ' Take it out of there first.' : '' }}</p>
    <label v-if="needsOther">
      Use in its place
      <select v-model="instead">
        <option value="" disabled>Choose one</option>
        <option v-for="other in others" :key="other">{{ other }}</option>
      </select>
    </label>
    <p v-if="uses && uses.outside.length > 0 && !isBlocked" class="outside">
      Change it by hand in {{ list(uses.outside.slice(0, 5)) }}{{ uses.outside.length > 5 ? ` and ${uses.outside.length - 5} more` : '' }}: that code is not of onesight.
    </p>
    <span class="buttons">
      <button v-if="!isBlocked" type="submit" class="action primary" :disabled="!canChange">{{ what === 'rename' ? 'Rename' : needsOther ? 'Replace and delete' : 'Delete' }}</button>
      <button type="button" class="action" @click="emit('cancel')">Cancel</button>
    </span>
  </form>
</template>
