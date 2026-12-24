<script setup lang="ts">
import type { Node, Operation, StyleRule } from '@onesight/core'
import { styleRules } from '@onesight/core'
import { computed, ref, watch } from 'vue'
import AddPair from './AddPair.vue'
import ValueField from './ValueField.vue'
import type { Rendered } from './rendered'
import type { StyleField, StyleGroup } from './styles'
import { STYLE_GROUPS, tokensOf } from './styles'
import { classesOf } from './tree'

const props = defineProps<{
  node: Node & { type: 'element' }
  /** The element in the canvas. */
  element: Element
  root: Node | undefined
  css: string
  tokens: string
  rendered: Rendered
}>()
const emit = defineEmits<{ change: [ops: Operation[]] }>()

type Target = Pick<StyleRule, 'selector' | 'media'>
const keyOf = ({ selector, media }: Target): string => (media === undefined ? selector : `${selector}  @media ${media}`)

/** `:hover` and the like cannot match now, but their rules are for this element. */
function matches(selector: string): boolean {
  try {
    return props.element.matches(selector.replace(/:{1,2}(?:hover|focus-visible|focus-within|focus|active|before|after|placeholder)\b/g, '') || '*')
  } catch {
    return false
  }
}

const rules = computed(() => styleRules(props.css).filter(({ selector }) => matches(selector)))

/** Selector for a first rule of its own. */
const suggestion = computed(() => {
  const own = classesOf(props.node)[0]
  if (own) return `.${own}`
  const root = classesOf(props.root)[0]
  return props.node === props.root || !root ? props.node.name : `.${root} ${props.node.name}`
})
const targets = computed<Target[]>(() => {
  const exists = rules.value.some(({ selector, media }) => selector === suggestion.value && media === undefined)
  return exists ? rules.value : [...rules.value, { selector: suggestion.value }]
})

const chosen = ref<string>()
const target = computed<Target>(() => {
  const found = targets.value.find((candidate) => keyOf(candidate) === chosen.value)
  // By default the plain look, not the one of a variant or a state.
  const plain = rules.value.findLast(({ selector, media }) => media === undefined && !/[[:]/.test(selector))
  return found ?? plain ?? { selector: suggestion.value }
})
const rule = computed(() => rules.value.find((candidate) => keyOf(candidate) === keyOf(target.value)))
const affected = computed(() => props.rendered.matching(target.value.selector))

const computedStyle = computed(() => props.element.ownerDocument.defaultView!.getComputedStyle(props.element))
const tokens = computed(() => tokensOf(props.tokens))
const groups = computed(() => {
  const parent = props.element.parentElement
  const outer = parent ? props.element.ownerDocument.defaultView!.getComputedStyle(parent).display : ''
  const display = rule.value?.declarations.get('display') ?? computedStyle.value.display
  const applies = ({ when }: StyleGroup): boolean => {
    if (when === 'flex' || when === 'grid') return display.includes(when)
    return when === undefined || outer.includes(when === 'inFlex' ? 'flex' : 'grid')
  }
  return STYLE_GROUPS.filter(applies)
})
const others = computed(() => {
  const shown = new Set(groups.value.flatMap(({ fields }) => fields.map(({ property }) => property)))
  return [...(rule.value?.declarations ?? [])].filter(([property]) => !shown.has(property))
})

const problem = ref<string>()
watch(() => [props.css, target.value], () => { problem.value = undefined })

const valueOf = ({ property }: StyleField): string => rule.value?.declarations.get(property) ?? ''

function setStyle(property: string, value: string): void {
  problem.value = undefined
  const text = value.trim()
  if (text === '' && !rule.value?.declarations.has(property)) return
  if (text !== '' && !property.startsWith('--') && !CSS.supports(property, text.replace(/\s*!important$/, ''))) {
    problem.value = `"${text}" is not a value for ${property}.`
    return
  }
  // The rule goes away with its last declaration: keep pointing at it.
  chosen.value = keyOf(target.value)
  const { selector, media } = target.value
  emit('change', [{ op: 'setStyle', selector, ...(media !== undefined && { media }), declarations: { [property]: text === '' ? null : text } }])
}

function choose(event: Event): void {
  chosen.value = (event.currentTarget as HTMLSelectElement).value
}
</script>

<template>
  <section class="group">
    <h3>Styles</h3>
    <div class="value stacked">
      <label for="rule">Rule</label>
      <select id="rule" :value="keyOf(target)" @change="choose">
        <option v-for="option in targets" :key="keyOf(option)" :value="keyOf(option)">
          {{ keyOf(option) }}{{ rules.includes(option as StyleRule) ? '' : ' (new)' }}
        </option>
      </select>
    </div>
    <p v-if="affected.length > 1" class="hint">Changes {{ affected.length }} nodes. Give this one a class to style it alone.</p>
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
  </section>
  <section v-for="group in groups" :key="`${group.name} ${keyOf(target)}`" class="group" :aria-label="group.name">
    <h4>{{ group.name }}</h4>
    <ValueField
      v-for="field in group.fields" :key="field.property" :label="field.label" :value="valueOf(field)"
      :placeholder="computedStyle.getPropertyValue(field.property)" :closed="field.keywords !== undefined"
      :options="field.keywords ?? (field.tokens && tokens[field.tokens])" @commit="setStyle(field.property, $event)"
    />
  </section>
  <section :key="keyOf(target)" class="group" aria-label="Other styles">
    <h4>Other</h4>
    <div v-for="[property, value] in others" :key="property" class="removable">
      <ValueField :label="property" :value="value" @commit="setStyle(property, $event)" />
      <button type="button" :aria-label="`Remove ${property}`" @click="setStyle(property, '')">×</button>
    </div>
    <AddPair title="Add style" @add="setStyle" />
  </section>
</template>
