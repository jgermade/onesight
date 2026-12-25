<script setup lang="ts">
import type { Node, NodePath, Operation, StyleRule } from '@onesight/core'
import { styleRules } from '@onesight/core'
import { computed, ref, watch } from 'vue'
import AddPair from './AddPair.vue'
import BoxDrawing from './BoxDrawing.vue'
import ChoiceField from './ChoiceField.vue'
import ValueField from './ValueField.vue'
import type { Rendered } from './rendered'
import type { StyleField, StyleGroup } from './styles'
import type { Target } from './rules'
import { keyOf, ownSelector, ruleGiving } from './rules'
import type { Offered, ValueKind } from './design'
import { offeredFor } from './design'
import { STYLE_GROUPS } from './styles'
import { classesOf } from './tree'

const props = defineProps<{
  node: Node & { type: 'element' }
  /** The element in the canvas. */
  element: Element
  root: Node | undefined
  path: NodePath
  html: string
  css: string
  tokens: string
  rendered: Rendered
  /** The rule chosen for the element, here or in the canvas. */
  rule: string | undefined
  /** Query for the changes, if they are not for every width. */
  media: string | undefined
}>()
const emit = defineEmits<{ change: [ops: Operation[]]; rule: [key: string]; alone: [] }>()

/** `:hover` and the like cannot match now, but their rules are for this element. */
function matches(selector: string): boolean {
  try {
    return props.element.matches(selector.replace(/:{1,2}(?:hover|focus-visible|focus-within|focus|active|before|after|placeholder)\b/g, '') || '*')
  } catch {
    return false
  }
}

const rules = computed(() => styleRules(props.css).filter(({ selector }) => matches(selector)))

/** The plain look, not the one of a variant or a state. */
const plain = computed(() => rules.value.findLast(({ selector, media }) => media === undefined && !/[[:]/.test(selector)))
const narrow = computed<Target | undefined>(() => (props.media === undefined ? undefined : { selector: plain.value?.selector ?? suggestion.value, media: props.media }))
const suggestion = computed(() => ownSelector(props.node, props.root))
const targets = computed<Target[]>(() => {
  const quotes = (selector: string): string => selector.replaceAll('"', "'")
  const known = new Set(rules.value.filter(({ media }) => media === undefined).map(({ selector }) => quotes(selector)))
  // Its plain look, and the one of each variant that the example shows.
  const variants = props.node.attributes.flatMap(({ name, value }) => {
    const shown = name.startsWith('data-') && value.kind === 'expression' ? props.element.getAttribute(name) : null
    return shown === null || !/^[\w-]+$/.test(shown) ? [] : [`${suggestion.value}[${name}='${shown}']`]
  })
  const added = narrow.value && !rules.value.some((rule) => keyOf(rule) === keyOf(narrow.value!)) ? [narrow.value] : []
  return [...rules.value, ...added, ...[suggestion.value, ...classesOf(props.node).slice(1).map((name) => `.${name}`), ...variants].filter((selector) => !known.has(selector)).map((selector) => ({ selector }))]
})

const chosen = ref(props.rule)
watch(() => props.rule, (key) => { if (key !== undefined) chosen.value = key })
const target = computed<Target>(() => {
  const found = targets.value.find((candidate) => keyOf(candidate) === chosen.value)
  return found ?? narrow.value ?? plain.value ?? { selector: suggestion.value }
})
const rule = computed(() => rules.value.find((candidate) => keyOf(candidate) === keyOf(target.value)))
const affected = computed(() => props.rendered.matching(target.value.selector))

const computedStyle = computed(() => props.element.ownerDocument.defaultView!.getComputedStyle(props.element))
const offered = computed(() => {
  void props.css
  return (kind: ValueKind | undefined): readonly Offered[] => (kind ? offeredFor(kind, props.tokens, computedStyle.value) : [])
})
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

const isPlain = computed(() => !props.node.attributes.some(({ name }) => name === 'class'))
/** Whether another class would tell it apart from the other nodes with this rule. */
const isShared = computed(() => affected.value.length > 1 && classesOf(props.node).length > 0)

const problem = ref<string>()
// Not when the CSS arrives: it can be the one of an earlier change.
watch(() => keyOf(target.value), () => { problem.value = undefined })

const valueOf = ({ property }: StyleField): string => rule.value?.declarations.get(property) ?? ''

function tellWrong(property: string, text: string): void {
  problem.value = `"${text}" is not a value for ${property}.`
}
function setStyle(property: string, value: string): void {
  problem.value = undefined
  const text = value.trim()
  if (text === '' && !rule.value?.declarations.has(property)) return
  if (text !== '' && !property.startsWith('--') && !CSS.supports(property, text.replace(/\s*!important$/, ''))) {
    tellWrong(property, text)
    return
  }
  save({ [property]: text === '' ? null : text })
}
/** For the drawing: where the value is now, unless the user chose a rule. Another one could win. */
function ruleFor(kind: 'margin' | 'padding') {
  if (chosen.value !== undefined) return { target: target.value, declarations: rule.value?.declarations ?? new Map<string, string>() }
  return ruleGiving({ ...props, rule: undefined }, (declarations) => [...declarations.keys()].some((name) => name === kind || name.startsWith(`${kind}-`)))
}
function saveIn({ selector, media }: Target, declarations: Record<string, string | null>): void {
  problem.value = undefined
  emit('change', [{ op: 'setStyle', selector, ...(media !== undefined && { media }), declarations }])
}
function save(changes: Record<string, string | null>): void {
  problem.value = undefined
  // The rule goes away with its last declaration: keep pointing at it.
  chosen.value = keyOf(target.value)
  const { selector, media } = target.value
  emit('change', [{ op: 'setStyle', selector, ...(media !== undefined && { media }), declarations: changes }])
}

function choose(event: Event): void {
  chosen.value = (event.currentTarget as HTMLSelectElement).value
  emit('rule', chosen.value)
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
    <p v-if="affected.length > 1" class="hint">Changes {{ affected.length }} nodes.</p>
    <button v-if="isPlain || isShared" type="button" class="action" @click="emit('alone')">Add a class to style it alone</button>
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
  </section>
  <section v-for="group in groups" :key="`${group.name} ${keyOf(target)}`" class="group" :aria-label="group.name">
    <h4>{{ group.name }}</h4>
    <BoxDrawing v-if="group.name === 'Size and spacing'" :element="element" :css="css" :rule-for="ruleFor" :offered="offered('space')" @change="saveIn" @wrong="tellWrong" />
    <template v-for="field in group.fields" :key="field.property">
      <ChoiceField
        v-if="field.keywords" :property="field.property" :label="field.label" :value="valueOf(field)" :options="field.keywords" :shown="computedStyle"
        @commit="setStyle(field.property, $event)"
      />
      <ValueField
        v-else :label="field.label" :value="valueOf(field)"
        :placeholder="computedStyle.getPropertyValue(field.property)" :swatch="field.tokens === 'color' ? computedStyle.getPropertyValue(field.property) : undefined"
        :kind="field.tokens" :offered="offered(field.tokens)" @commit="setStyle(field.property, $event)"
      />
    </template>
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
