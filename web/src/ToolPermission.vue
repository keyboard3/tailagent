<script setup lang="ts">
defineProps<{request:{title:string;allowLabel:string};agent:string;remote?:boolean;disabled:boolean}>()
defineEmits<{decide:[allow:boolean]}>()
</script>
<template>
  <section class="tool-permission" aria-label="工具审批" aria-live="polite">
    <strong>允许 {{ agent }} 执行此操作？</strong>
    <div class="tool-title" dir="auto">{{ request.title }}</div>
    <p v-if="remote">请到直连的主控端审批。</p>
    <div v-else class="permission-actions">
      <button type="button" :disabled="disabled" @click="$emit('decide',false)">拒绝</button>
      <button type="button" :disabled="disabled" @click="$emit('decide',true)">{{ request.allowLabel }}</button>
    </div>
  </section>
</template>
<style scoped>
.tool-permission { margin: 0 0 8px; padding: 12px; background: var(--surface, Canvas); border: 1px solid var(--green); border-radius: 16px; font-size:14px; }
.tool-title { margin:8px 0; white-space:pre-wrap; overflow-wrap:anywhere; max-height:18dvh; overflow:auto; }
.permission-actions { display:flex; justify-content:flex-end; gap:10px; }
.permission-actions button { border:1px solid var(--green); color:var(--green); background:transparent; border-radius:12px; min-height:42px; padding:0 16px; font-weight:600; }
.permission-actions button:last-child { background:var(--green); color:var(--surface, Canvas); }
.permission-actions button:disabled { opacity:.55; }
</style>
