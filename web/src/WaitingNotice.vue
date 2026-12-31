<script setup lang="ts">
import { computed } from 'vue'
const props = defineProps<{ status?: string; approval?: boolean; question?: boolean; busy?: boolean }>()
defineEmits<{ refresh: [] }>()
const label = computed(() => {
  const approval = !props.approval && (props.status === 'waitingApproval' || props.status === 'waitingBoth')
  const question = !props.question && (props.status === 'waitingAnswer' || props.status === 'waitingBoth')
  return approval && question ? '审批和回答' : approval ? '审批' : question ? '回答' : ''
})
</script>
<template>
  <div v-if="label" class="waiting-notice" role="status">
    <div><strong>等待{{ label }}</strong><br>这里未收到完整请求，请在电脑上的 Codex 中查看并处理。</div>
    <button type="button" :disabled="busy" @click="$emit('refresh')">刷新状态</button>
  </div>
</template>
<style scoped>
.waiting-notice { display:flex; align-items:center; gap:12px; justify-content:space-between; padding:9px 12px; border-radius:12px; font-size:14px; line-height:1.45; color:light-dark(#804100,#ffcf91); background:light-dark(#fff4e2,#392c20) }
button { flex:none; color:inherit; background:transparent; padding:8px; border:1px solid currentColor; border-radius:10px; cursor:pointer }
button:disabled { opacity:.6 }
</style>
