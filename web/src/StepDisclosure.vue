<script setup lang="ts">
import { ref, useId, watch, type Component } from 'vue'
import { ChevronDown } from 'lucide-vue-next'

type StepRow = { icon: Component; label: string; state?: string; status?: string; agent?: boolean }
const props = defineProps<{ steps: StepRow[]; summary: StepRow; active: boolean }>()
const listId = useId()
const expanded = ref(false)
watch(() => props.active, active => { if (!active) expanded.value = false })
</script>
<template>
  <div class="shared-steps">
    <button class="step-toggle" :class="summary.state" type="button" :aria-expanded="expanded" :aria-controls="listId" @click="expanded = !expanded">
      <component :is="summary.icon" :size="15" aria-hidden="true" />
      <span class="step-label" dir="auto">
        <span :key="steps.length + ':' + summary.state + ':' + summary.label" class="step-text">{{ summary.label }}</span>
      </span>
      <span v-if="summary.status" class="step-state">{{ summary.status }}</span>
      <ChevronDown :size="14" class="chevron" aria-hidden="true" />
    </button>
    <ul v-show="expanded" :id="listId" class="step-list" aria-label="工具操作记录">
      <template v-if="expanded">
        <li v-for="(step, index) in steps" :key="index" class="shared-step" :class="step.state">
          <component :is="step.icon" :class="{ agent: step.agent }" :size="15" aria-hidden="true" />
          <span dir="auto">{{ step.label }}</span>
          <span v-if="step.status" class="step-state">{{ step.status }}</span>
        </li>
      </template>
    </ul>
  </div>
</template>
<style scoped>
.shared-steps { margin-block: 6px; }
.shared-step, .step-toggle { display: flex; gap: 8px; color: var(--phone-muted); font-size: 14px; line-height: 1.5; }
.shared-step svg, .step-toggle svg { flex: none; stroke-width: 1.65; }
.shared-step .agent { color: #edb328; stroke-width: 3; }
.step-toggle { align-items: center; max-width: 100%; min-height: 32px; text-align: start; background: none; padding: 0; border: 0; cursor: pointer; }
.step-label { min-width: 0; overflow: hidden; }
.step-text { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step-toggle:hover, .running { color: var(--ink); }
.step-toggle[aria-expanded="false"] .chevron { transform: rotate(-90deg); }
.step-state { flex: none; font-size: .85em; white-space: nowrap; }
.step-list { list-style: none; border-inline-start: 1px solid var(--edge); padding-inline-start: 12px; margin: 3px 0 9px 7px; }
.shared-step { white-space: pre-wrap; align-items: baseline; overflow-wrap: anywhere; }
.shared-step > svg { align-self: flex-start; margin-top: 3px; }
.shared-step + .shared-step { margin-top: 8px; }
.failed { color: var(--phone-alert); }
@media (width <= 700px) {
  .step-toggle { min-height: 44px; }
  .shared-step, .step-toggle { gap: 6px; }
}
@media (prefers-reduced-motion: no-preference) {
  .step-toggle.running > svg:first-child { animation: step-pulse 1.6s ease-in-out infinite; }
  .step-text { animation: step-enter 180ms ease-out; }
}
@keyframes step-enter { from { transform: translateY(75%); opacity: .3; } }
@keyframes step-pulse { 50% { opacity:.38 } }
</style>
