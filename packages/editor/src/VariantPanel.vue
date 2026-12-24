<script setup lang="ts">
import type { CompiledProject, Operation } from '@onesight/core'
import { computed, ref } from 'vue'
import type { Fixture } from './project'

const props = defineProps<{ project: CompiledProject; component: string; fixtures: Readonly<Record<string, Fixture>> }>()
const emit = defineEmits<{ add: [ops: Operation[], fixture: string | undefined] }>()

const unions = computed(() => (props.project.components.get(props.component)?.props ?? [])
  .flatMap(({ name, type, default: value }) => (type.kind === 'union' ? [{ name, values: type.values, value }] : [])))

const NEW = ''
const chosen = ref<string>()
const prop = computed(() => (chosen.value === NEW || unions.value.some(({ name }) => name === chosen.value)
  ? chosen.value! : unions.value[0]?.name ?? NEW))
const newName = ref('variant')
const newDefault = ref('default')
const value = ref('')

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
const camel = (text: string): string => text.split(/[^A-Za-z0-9]+/).filter(Boolean).map((word, index) => (index ? capitalize(word) : word)).join('')

function choose(event: Event): void {
  chosen.value = (event.currentTarget as HTMLSelectElement).value
}

function submit(): void {
  const added = value.value.trim()
  const name = prop.value === NEW ? newName.value.trim() : prop.value
  if (added === '' || name === '') return
  // An example that shows it, so that it can be seen and styled.
  const example = [camel(added), `${name}${capitalize(camel(added))}`].find((candidate) => !Object.hasOwn(props.fixtures, candidate))
  const base = props.fixtures.default
  const ops: Operation[] = [{ op: 'addVariant', prop: name, value: added, ...(prop.value === NEW && { default: newDefault.value.trim() }) }]
  if (example && base) ops.push({ op: 'setFixture', name: example, fixture: { ...base, props: { ...base.props, [name]: added } } })
  emit('add', ops, example)
  value.value = ''
}
</script>

<template>
  <section class="group">
    <h3>Variants</h3>
    <p v-for="union in unions" :key="union.name" class="union"><span>{{ union.name }}</span> {{ union.values.join(', ') }}</p>
    <form class="variant" aria-label="Add variant" @submit.prevent="submit">
      <label v-if="unions.length > 0">Property
        <select :value="prop" @change="choose">
          <option v-for="union in unions" :key="union.name" :value="union.name">{{ union.name }}</option>
          <option :value="NEW">New property</option>
        </select>
      </label>
      <template v-if="prop === NEW">
        <label>Name <input v-model="newName" autocomplete="off" spellcheck="false"></label>
        <label>Default <input v-model="newDefault" autocomplete="off" spellcheck="false"></label>
      </template>
      <label>Value <input v-model="value" autocomplete="off" spellcheck="false" placeholder="featured"></label>
      <button type="submit" class="action">Add variant</button>
    </form>
  </section>
</template>
