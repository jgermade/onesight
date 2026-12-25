<script setup lang="ts">
import type { NodePath } from '@onesight/core'
import { onUnmounted, ref, shallowRef, watch } from 'vue'
import AppIcon from './AppIcon.vue'

interface Finding {
  readonly rule: string
  readonly outcome: 'violation' | 'incomplete'
  readonly impact?: string
  readonly help: string
  readonly wcag: readonly string[]
  readonly node: NodePath
  /** Component that writes the element. */
  readonly writer?: string
  readonly message?: string
  readonly fixtures: readonly string[]
}

/** What an automatic check of accessibility finds, with every example. It checks again after each change. */
const props = defineProps<{ component: string; revision: string | undefined; width: number; language: string | undefined; selected: NodePath | undefined; labelOf: (path: NodePath) => string }>()
const emit = defineEmits<{ select: [path: NodePath]; enter: [component: string]; close: [] }>()

const findings = shallowRef<readonly Finding[]>()
const problem = ref<string>()
const isBusy = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let latest = 0

async function check(): Promise<void> {
  const request = ++latest
  const { component, width, language = null } = props
  try {
    const response = await fetch('/api/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ component, width: Math.max(100, Math.round(width)), language }),
    })
    const answer = (await response.json()) as readonly Finding[] | { error: string }
    if (request !== latest) return
    problem.value = 'error' in answer ? answer.error : undefined
    findings.value = 'error' in answer ? undefined : answer
  } catch {
    if (request === latest) problem.value = 'It was not checked: there is no connection.'
  }
  if (request === latest) isBusy.value = false
}
watch(() => [props.component, props.revision, props.width, props.language], ([component], old) => {
  if (old?.[0] !== component) findings.value = undefined
  isBusy.value = true
  latest++
  clearTimeout(timer)
  // Several changes in a row are checked once.
  timer = setTimeout(check, old ? 600 : 0)
}, { immediate: true })
onUnmounted(() => {
  latest++
  clearTimeout(timer)
})

function go({ node, writer }: Finding): void {
  if (writer !== undefined && writer !== props.component) emit('enter', writer)
  else emit('select', node)
}
const count = (outcome: Finding['outcome']): number => findings.value?.filter((finding) => finding.outcome === outcome).length ?? 0
</script>

<template>
  <section class="check-panel" aria-label="Accessibility">
    <header>
      <h2>Accessibility</h2>
      <span role="status">{{ isBusy ? 'Checking…' : findings ? `${count('violation')} to fix, ${count('incomplete')} to review` : '' }}</span>
      <button type="button" aria-label="Close the accessibility check" @click="emit('close')">×</button>
    </header>
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
    <p v-else-if="findings?.length === 0" class="note"><AppIcon name="check" />Nothing found. A person still has to try it: a check finds only part of the problems.</p>
    <ul v-else-if="findings">
      <li v-for="(finding, index) in findings" :key="index">
        <button type="button" :class="finding.outcome" :aria-current="selected?.join('.') === finding.node.join('.') && (finding.writer ?? component) === component" :title="finding.message" @click="go(finding)">
          <b>{{ finding.outcome === 'violation' ? finding.impact ?? 'problem' : 'review' }}</b>
          <span>{{ finding.help }}<small v-if="finding.writer && finding.writer !== component"> In {{ finding.writer }}.</small><small v-else> {{ labelOf(finding.node) }}</small></span>
          <small>{{ finding.wcag.length > 0 ? `WCAG ${finding.wcag.join(', ')} · ` : '' }}{{ finding.fixtures.join(', ') }}</small>
        </button>
      </li>
    </ul>
  </section>
</template>
