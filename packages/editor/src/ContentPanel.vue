<script setup lang="ts">
import type { CompiledProject, Node, NodePath, Operation } from '@onesight/core'
import { BOOLEAN_ATTRIBUTES } from '@onesight/core'
import { computed } from 'vue'
import AddPair from './AddPair.vue'
import ValueField from './ValueField.vue'
import { textOf, textSource } from './tree'

const props = defineProps<{ node: Node; path: NodePath; project: CompiledProject | undefined }>()
const emit = defineEmits<{ change: [ops: Operation[]] }>()

const text = computed(() => textOf(props.node))
const signature = computed(() =>
  props.node.type === 'element' && props.node.name.includes('-') ? props.project?.components.get(props.node.name)?.props : undefined)

const attributes = computed(() => {
  if (props.node.type !== 'element') return []
  return props.node.attributes.map(({ name, value }) => {
    const type = signature.value?.find((prop) => prop.name === name)?.type
    const { condition } = value.kind === 'expression' ? value : { condition: undefined }
    return {
      name,
      isBare: value.kind === 'bare',
      value: condition ? `{${condition.negated ? '!' : ''}${condition.path.join('.')}}` : value.kind === 'static' ? value.value : '',
      options: type?.kind === 'union' ? type.values : undefined,
    }
  })
})
const unused = computed(() => (signature.value ?? [])
  .map(({ name }) => name).filter((name) => !attributes.value.some((attribute) => attribute.name === name)))

function setText(value: string): void {
  emit('change', [{ op: 'setText', node: props.path, text: textSource(value) }])
}

function setAttribute(name: string, value: string | true | null): void {
  emit('change', [{ op: 'setAttr', node: props.path, name, value }])
}

function addAttribute(name: string, value: string): void {
  const isBoolean = BOOLEAN_ATTRIBUTES.has(name) ||
    signature.value?.some((prop) => prop.name === name && prop.type.kind === 'boolean') === true
  setAttribute(name, value === '' && isBoolean ? true : value)
}
</script>

<template>
  <section v-if="text !== undefined" class="group">
    <h3>Text</h3>
    <ValueField label="Content" class="stacked content" :value="text" multiline @commit="setText" />
    <p class="hint">Write {name} to show a property.</p>
  </section>
  <section v-if="node.type === 'element'" class="group">
    <h3>{{ signature ? 'Properties' : 'Attributes' }}</h3>
    <div v-for="attribute in attributes" :key="attribute.name" class="removable">
      <ValueField
        :label="attribute.name" :value="attribute.value" :options="attribute.options"
        :placeholder="attribute.isBare ? 'on' : undefined" @commit="setAttribute(attribute.name, $event)"
      />
      <button type="button" :aria-label="`Remove ${attribute.name}`" @click="setAttribute(attribute.name, null)">×</button>
    </div>
    <AddPair title="Add attribute" :names="unused" @add="addAttribute" />
  </section>
</template>
