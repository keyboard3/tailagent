<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUp, Box, LoaderCircle, Square } from 'lucide-vue-next'
import ContextUsage from './ContextUsage.vue'
import PhonePicker from './PhonePicker.vue'

export type PlatformModelOption = { value: string; label: string; group?: string }

const props = defineProps<{
  info?: { contextUsed?: number; contextSize?: number }
  model: string; running: boolean; canStop: boolean; stopping: boolean
  stopDisabled: boolean; pendingStop: boolean; sending: boolean; sendDisabled: boolean
  modelOptions?: PlatformModelOption[]; modelValue?: string; modelDisabled?: boolean
  effortOptions?: PlatformModelOption[]; effortValue?: string; canLoadSettings?: boolean; loadingSettings?: boolean
}>()
defineEmits<{ stop: []; model: [value: string]; effort: [value: string]; loadSettings: [] }>()

const models = computed(() => props.modelOptions?.map(option => ({
  id: option.value, displayName: option.label, group: option.group, efforts: []
})) ?? [])
const showModel = computed(() => models.value.length > (props.modelValue ? 1 : 0))
const effortLabels: Record<string,string> = {
  off:'关闭思考', none:'无思考', minimal:'最低思考', low:'低思考', medium:'中思考', high:'高思考',
  xhigh:'极高思考', max:'最高思考', ultra:'超高思考', persistent:'持续思考'
}
const localizedEfforts = computed(() => props.effortOptions?.map(option => ({
  ...option, label: option.value==='xhigh'&&option.label==='Extra' ? effortLabels.xhigh :
    effortLabels[option.label.toLowerCase()] ?? option.label
})))
const showEffort = computed(() => !!props.effortOptions?.length)
</script>

<template>
  <div class="platform-tools">
    <slot />
    <div class="platform-model-picker">
      <slot name="send-model" :disabled="!!modelDisabled || running">
        <span v-if="loadingSettings" class="model-summary" role="status"><LoaderCircle class="spinning" :size="15" aria-hidden="true" />加载模型中…</span>
        <button v-else-if="canLoadSettings" type="button" class="model-summary" :disabled="modelDisabled || running"
          title="重新加载模型选项" @click="$emit('loadSettings')"><Box :size="15" aria-hidden="true" />重新加载</button>
        <span v-else-if="!showModel" class="model-summary"><Box :size="15" aria-hidden="true" /><span :title="model">{{ model }}</span></span>
        <PhonePicker v-if="showModel || showEffort" :models="models" :model="modelValue || model" :hide-model="!showModel"
          :effort="effortValue ?? ''" :effort-options="localizedEfforts" :model-only="!showEffort" :disabled="!!modelDisabled"
          @model="$emit('model', $event)" @effort="$emit('effort', $event)" />
      </slot>
    </div>
    <ContextUsage :used="info?.contextUsed" :size="info?.contextSize" />
    <button v-if="running && canStop" class="phone-stop phone-icon" type="button" :disabled="stopDisabled"
      :aria-label="pendingStop ? '正在停止' : '停止当前轮次'" @click="$emit('stop')">
      <LoaderCircle v-if="pendingStop" class="spinning" :size="16" /><Square v-else :size="15" />
    </button>
    <span v-else-if="running" class="watching">{{ stopping ? '正在停止' : '仅跟踪' }}</span>
    <button v-else class="phone-send" type="submit" @mousedown.prevent :disabled="sendDisabled" aria-label="发送">
      <LoaderCircle v-if="sending" class="spinning" :size="17" /><ArrowUp v-else :size="17" />
    </button>
  </div>
</template>

<style scoped>
.platform-tools { display: flex; align-items: center; gap: 4px; min-width: 0; }
.platform-model-picker { display: flex; align-items: center; flex: 1; min-width: 0; }
.platform-model-picker :deep(.model-trigger) { max-width: 100%; }
.platform-model-picker :deep(.effort-trigger) { flex: none; max-width: min(52%, 9rem); }
.model-summary { display: flex; align-items: center; gap: 4px; min-width: 0; flex: 1; min-height: 32px; padding-inline: 6px; }
.model-summary span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
button.model-summary {
  flex: none;
  margin-inline-start: auto;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  background: var(--control);
  font-weight: 400;
  white-space: nowrap;
}
button.model-summary:enabled:hover { background: var(--control-hover); }
button.model-summary:enabled:active { background: var(--control-active); }
.watching { white-space: nowrap; color: var(--muted); font-size: 12px; padding: 10px 8px; }
.phone-send:disabled { background: var(--control); color: var(--muted); opacity: 1; }
@media (width > 700px) {
  span.model-summary { max-width: min(14vw, 170px); }
}
</style>
