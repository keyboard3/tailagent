<script lang="ts">
const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })
const shortTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { MessageSquare, Pin } from 'lucide-vue-next'
import PinButton from './PinButton.vue'
import { projectLabel, titleOf, type Thread } from './thread'

const props = defineProps<{ thread: Thread; active: boolean; busy: boolean; waiting: boolean; unread?: boolean }>()
defineEmits<{ open: [thread: Thread]; pin: [thread: Thread] }>()

const timeLabel = computed(() => {
  const date = new Date(props.thread.updatedAt * 1000)
  if (!Number.isFinite(date.getTime()) || props.thread.updatedAt <= 0) return ''
  return date.toDateString() === new Date().toDateString() ? shortTime.format(date) : shortDate.format(date)
})
</script>

<template>
  <div class="thread-row" :class="{ active, unread }">
    <button class="thread-button" type="button" :aria-current="active ? 'true' : undefined" @click="$emit('open', thread)">
      <span class="thread-icon"><Pin v-if="thread.pinned" :size="15" /><MessageSquare v-else :size="15" /></span>
      <span class="thread-copy">
        <strong :title="titleOf(thread)">{{ titleOf(thread) }}</strong>
        <span :title="thread.project">{{ thread.sharedPin ? '其他账号 · ' : '' }}{{ projectLabel(thread.project) }}</span>
      </span>
      <span v-if="unread" class="unread-dot" role="img" aria-label="有未读回复"></span>
      <time v-if="timeLabel">{{ timeLabel }}</time>
    </button>
    <PinButton :thread="thread" :busy="busy" :waiting="waiting" @toggle="$emit('pin', $event)" />
  </div>
</template>
