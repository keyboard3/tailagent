<script setup lang="ts">
import { computed } from 'vue'
import { LoaderCircle, Pin, PinOff } from 'lucide-vue-next'
import { showPinAction, titleOf, type Thread } from './thread'

const props = defineProps<{ thread: Thread; busy: boolean; waiting: boolean }>()
defineEmits<{ toggle: [thread: Thread] }>()
const label = computed(() => props.waiting ? '正在更新置顶' : props.thread.pinned ? '取消置顶' : '置顶')
</script>

<template>
  <button v-if="showPinAction(thread)" class="icon-button pin-button" :class="{ 'is-pinned': thread.pinned }"
    type="button" :title="label" :aria-label="label + '：' + titleOf(thread)"
    :disabled="busy" @click="$emit('toggle', thread)">
    <LoaderCircle v-if="waiting" class="spinning" :size="16" />
    <PinOff v-else-if="thread.pinned" :size="16" />
    <Pin v-else :size="16" />
  </button>
</template>
