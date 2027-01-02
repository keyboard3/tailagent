<script setup lang="ts">
import { computed } from 'vue'
import { LoaderCircle, Pin, PinOff } from 'lucide-vue-next'
import { showPinAction, titleOf, type Thread } from './thread'

const props = defineProps<{ thread: Thread; busy: boolean; waiting: boolean }>()
defineEmits<{ toggle: [thread: Thread] }>()
const label = computed(() => props.waiting ? '正在更新置顶' : props.thread.pinned ? '取消置顶' : '置顶')
</script>

<template>
  <button v-if="showPinAction(thread)" class="icon-button pin-button" :class="{ 'is-pinned': thread.pinned, 'pin-waiting': waiting }"
    type="button" :title="label" :aria-label="label + '：' + titleOf(thread)"
    :disabled="busy" @click="$emit('toggle', thread)">
    <LoaderCircle v-if="waiting" class="spinning" :size="16" />
    <PinOff v-else-if="thread.pinned" :size="16" />
    <Pin v-else :size="16" />
  </button>
</template>

<style>
@media (width > 700px) {
  .folder-session { display: flex; align-items: center; }
  .folder-session > .phone-folder-thread { flex: 1; min-width: 0; }
  .folder-session > .pin-button { flex: 0 0 32px; height: 32px; }
}
@media (width > 700px) and (hover: hover) {
  :is(.folder-session, .phone-row):not(:hover, :focus-within) > .pin-button:not(.pin-menu, .unpin, .pin-waiting) {
    opacity: 0;
    pointer-events: none;
  }
}
</style>
