<script setup lang="ts">
import { computed } from 'vue'
import { labels, type Change } from './worktree'
const props = defineProps<{ files:Change[]; selected?:string }>()
const emit = defineEmits<{ open:[file:Change] }>()
const groups = computed(() => [true,false].map(staged => ({
  title: staged ? '已暂存' : '未暂存', files: props.files.filter(file => file.staged === staged)
})))
</script>
<template>
  <details v-for="group in groups" :key="group.title" open>
    <summary>{{ group.title }} · {{ group.files.length }}</summary>
    <p v-if="!group.files.length">无变更</p>
    <button v-for="file in group.files" :key="file.key" class="file" type="button" :aria-current="selected === file.key" :title="file.path" @click="emit('open',file)">
      <b :data-status="file.status" :title="labels[file.status]">{{ file.status }}</b>
      <span><small v-if="file.from">{{ file.from }} → </small>{{ file.path }}</span>
    </button>
  </details>
</template>
<style scoped>
summary { padding: 9px; font-size: 13px; color: var(--phone-muted); cursor: pointer; font-weight: 600; }
.file { display: flex; gap: 10px; align-items: center; width: 100%; background: none; border: 0; padding: 9px 10px; border-radius: 8px; color: inherit; text-align: left; font-size: 13px; cursor: pointer; white-space: pre-wrap; }
.file:hover { background: var(--control); }
.file b { color: #b77923; text-align: center; width: 18px; flex: none; }
.file [data-status="A"],.file [data-status="?"] { color: #159763; }
.file [data-status="D"] { color: #e45353; }
.file [data-status="R"] { color: #4485da; }

.file[aria-current=true] { background:var(--control-active); }
.file span { min-width:0; overflow-wrap:anywhere; }
small,p { color:var(--phone-muted); }
p { margin:6px 16px; font-size:13px; }
@media(max-width:760px) { .file { min-height:44px; } }
</style>
