<script setup lang="ts">
import { ChevronRight, Folder, LoaderCircle, MessageSquare, Pin } from 'lucide-vue-next'
import PinnedThreadRow from './PinnedThreadRow.vue'
import PinButton from './PinButton.vue'

type Row = {
  id: string; title: string; project: string; updatedAt?: number
  running: boolean; pinned?: boolean; unreadReply?: string
}
type Group = { key: string; label: string; suffix: string; rows: Row[]; hidden: number }
defineProps<{ groups: Group[]; collapsed: Set<string>; selected?: string; disabled: boolean; narrow: boolean }>()
defineEmits<{ select: [id: string]; toggle: [key: string]; expand: [key: string]; unpin: [id: string]; pin: [id: string] }>()

const dates = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
function localDate(seconds: number) {
  const date = new Date(seconds * 1000)
  return Number.isFinite(date.getTime()) ? dates.format(date) : ''
}
</script>

<template>
  <section v-for="group in groups" :key="group.key">
    <div v-if="group.key" class="phone-folder-bar">
      <button type="button" class="ext-project phone-folder-toggle" :aria-expanded="!collapsed.has(group.key)"
        @click="$emit('toggle', group.key)">
        <ChevronRight :size="14" aria-hidden="true" /><Folder :size="16" aria-hidden="true" />
        <strong :title="group.label">{{ group.label }}</strong>
        <small v-if="group.suffix">{{ group.suffix }}</small><small>{{ group.rows.length + group.hidden }}</small>
      </button>
    </div>
    <div :class="{ 'phone-folder-list': group.key }">
      <template v-for="row in group.rows" :key="row.id">
        <PinnedThreadRow v-if="row.pinned" :class="{ 'ext-row': !group.key }"
          :thread="{id:row.id,title:row.title,project:row.project,updatedAt:row.updatedAt??0,pinned:true,canPin:true}"
          :selected="selected===row.id" :disabled="disabled" :busy="disabled" :waiting="false"
          :running="row.running" :unread="!!row.unreadReply" @select="$emit('select',row.id)" @toggle-pin="$emit('unpin',row.id)">
          <template #icon><Pin :size="15" aria-label="已置顶" /></template>
          <template #device>
            <small v-if="!group.key && row.project" class="pin-project" :title="row.project">{{ row.project }}</small>
            <time v-if="row.updatedAt">{{ localDate(row.updatedAt) }}</time>
          </template>
        </PinnedThreadRow>
        <div v-else :class="group.key ? 'folder-session' : 'phone-row'">
          <button type="button" class="ext-row" :class="group.key ? 'phone-folder-thread' : 'phone-thread'"
            :aria-current="selected === row.id ? 'true' : undefined" :disabled="disabled" @click="$emit('select', row.id)">
            <LoaderCircle v-if="row.running" class="phone-running spinning" :size="16" aria-hidden="true" />
            <span v-else-if="row.unreadReply" class="phone-unread" role="img" aria-label="未读回复"></span>
            <MessageSquare v-else-if="!group.key" :size="16" aria-hidden="true" />
            <span class="phone-thread-copy">
              <strong :title="row.title">{{ row.title || '未命名会话' }}</strong>
              <small v-if="!group.key && (row.running || row.project)" :title="row.project">
                {{ [row.running && '执行中', row.project].filter(Boolean).join(' · ') }}
              </small>
            </span>
            <time v-if="row.updatedAt">{{ localDate(row.updatedAt) }}</time>
          </button>
          <PinButton v-if="!narrow" :thread="{id:row.id,title:row.title,project:row.project,updatedAt:row.updatedAt??0,pinned:false,canPin:true}"
            :busy="disabled" :waiting="false" @toggle="$emit('pin',row.id)" />
        </div>
      </template>
      <button v-if="group.hidden && !collapsed.has(group.key)" type="button" class="ext-more phone-more"
        @click="$emit('expand', group.key)">展开更多（{{ group.hidden }}）</button>
    </div>
  </section>
</template>

<style scoped>
.ext-row > svg { flex: none; }
.pin-project { max-width: 25%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--phone-muted); }
.ext-row:disabled { opacity: .52; }
.phone-folder-thread strong { font: inherit; color: inherit; }
.phone-folder-thread:hover:not(:disabled) { background: var(--control-hover); }
</style>
