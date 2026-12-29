<script setup lang="ts">
defineProps<{ title: string; disabled?: boolean }>()
defineEmits<{ open: [] }>()
</script>

<template>
  <div class="current-thread">
    <button type="button" :title="title" :disabled="disabled" aria-current="page" @click="$emit('open')">
      <span>当前会话</span>
      <strong>{{ title }}</strong>
    </button>
    <slot />
  </div>
</template>

<style scoped>
.current-thread {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  padding-inline: 0 3px;
  border-radius: 10px;
  background: var(--raised);
  border: 1px solid var(--line);
}
.current-thread > button {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
  min-height: 46px;
  padding: 6px 10px;
  text-align: start;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: var(--ink);
  font-size: 13px;
}
.current-thread > button:hover:not(:disabled) { background: var(--control-hover); }
span { color: var(--green); font-size: 11px; }
strong { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; font-weight: 500; }
</style>
