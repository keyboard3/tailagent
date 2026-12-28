<script setup lang="ts">
import {onMounted, ref} from 'vue'

defineProps<{embedded?: boolean}>()

type Status = {state:'unavailable', message:string} | {
  state:'connected', message:string, desktopVersion:string, version:string, transport:string, source:string
}
const status = ref<Status>()
const busy = ref(false)

async function check() {
  busy.value = true
  status.value = undefined
  try {
    const response = await fetch('/api/connection', {cache:'no-store'})
    if (!response.ok) throw new Error()
    status.value = await response.json()
  } catch {
    status.value = {state:'unavailable', message:'无法连接本机 Relay，请检查服务是否仍在运行。'}
  } finally {
    busy.value = false
  }
}
onMounted(check)
</script>

<template>
  <div class="connection" :class="{ embedded }">
    <header v-if="!embedded"><img src="/mark.svg" alt="" width="36" height="36"> TailAgent</header>
    <section aria-live="polite">
      <h1>{{ busy ? '正在检查 Windows 连接…' : status?.state === 'connected' ? '连接检查通过' : '暂时无法连接' }}</h1>
      <p>{{ status?.message || '正在核对官方 Desktop 和本地服务。' }}</p>
      <dl v-if="status?.state === 'connected'">
        <dt>安装来源</dt><dd>{{ status.source }}</dd>
        <dt>Desktop</dt><dd>{{ status.desktopVersion }}</dd>
        <dt>App Server</dt><dd>{{ status.version }} · {{ status.transport }}</dd>
      </dl>
    </section>
    <p v-if="!embedded">当前仅提供本机连接诊断，暂不开放会话浏览和消息发送。</p>
    <button :disabled="busy" @click="check">重新检查</button>
  </div>
</template>

<style scoped>
.connection { max-width: 480px; margin: auto; padding: 12vh 24px 32px; }
.embedded { padding: 0; }
.embedded h1 { margin-top: 12px; font-size: 17px; }
header { display: flex; gap: 12px; align-items: center; font-size: 20px; font-weight: 650; }
h1 { margin: 36px 0 12px; font-size: 24px; }
p { color: var(--muted); line-height: 1.65; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 14px; font-size: 14px; padding: 18px 0; border-block: 1px solid var(--line); }
dd { text-align: right; margin: 0; overflow-wrap: anywhere; }
button { margin-top: 8px; padding: 12px 20px; border: none; border-radius: 10px; background: var(--accent); color: var(--on-accent); }
button:disabled { opacity: .55; }
</style>
