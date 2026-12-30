<script setup lang="ts">
import { ref } from 'vue'
import { ArrowUpRight, Check, Copy, LoaderCircle, MessageSquare, X } from 'lucide-vue-next'

const panel = ref<HTMLDialogElement>()
const url = ref('')
const notice = ref('')
const copyStatus = ref('')
let revision = 0

function lookup(href: string) {
  const request = ++revision
  url.value = href
  notice.value = ''
  copyStatus.value = ''
  panel.value?.showModal()
  return (message = '') => {
    if (!panel.value?.open || request !== revision) return false
    if (message) notice.value = message
    else panel.value.close()
    return true
  }
}
defineExpose({ lookup })

async function copyLink() {
  const request = revision
  try {
    await navigator.clipboard.writeText(url.value)
    if (request === revision) copyStatus.value = '已复制'
  } catch {
    if (request === revision) copyStatus.value = '复制失败，请长按网页版链接复制。'
  }
}
</script>

<template>
  <dialog ref="panel" class="conversation-link" aria-labelledby="conversation-link-heading" aria-describedby="conversation-link-info">
    <header>
      <MessageSquare v-if="notice" :size="21" aria-hidden="true" />
      <LoaderCircle v-else class="phone-spin" :size="21" aria-hidden="true" />
      <h2 id="conversation-link-heading">{{ notice ? '会话链接' : '正在查找会话' }}</h2>
      <button type="button" class="dismiss" aria-label="留在当前会话" title="关闭" @click="panel?.close()"><X :size="19" /></button>
    </header>
    <p id="conversation-link-info" role="status">{{ notice || '正在核对当前设备上的 Codex 会话…' }}</p>
    <footer v-if="notice && url">
      <a :href="url" rel="noopener noreferrer" target="_blank">打开 ChatGPT 网页版 <ArrowUpRight :size="17" /></a>
      <button type="button" class="copy" @click="copyLink">
        <Check v-if="copyStatus === '已复制'" :size="16" /><Copy v-else :size="16" />
        {{ copyStatus === '已复制' ? copyStatus : '复制链接' }}
      </button>
    </footer>
    <p v-if="copyStatus" role="status" :class="{ 'sr-only': copyStatus === '已复制' }">{{ copyStatus }}</p>
  </dialog>
</template>

<style scoped>
.conversation-link {
  box-sizing: border-box;
  width: min(400px, 92vw);
  max-height: 90dvh;
  margin: auto;
  padding: 22px 24px 24px;
  background: var(--raised);
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: 22px;
  box-shadow: 0 14px 56px #0002;
}
.conversation-link::backdrop { background: #0005; }
header, footer, button, a { display: flex; align-items: center; gap: 10px; }
h2 { margin: 0; font-size: 17px; font-weight: 600; }
p { margin: 12px 0 0; color: var(--muted); font-size: 14px; line-height: 1.65; }
button, a {
  justify-content: center;
  border: 0;
  border-radius: 99px;
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  gap: 6px;
  color: inherit;
  background: transparent;
  cursor: pointer;
}
.dismiss { width: 36px; height: 36px; margin: -4px -6px -4px auto; color: var(--muted); }
.dismiss:hover, .copy:hover { background: var(--control-hover); }
footer { margin-top: 22px; flex-wrap: wrap; }
footer > * { min-height: 44px; padding: 0 16px; }
a { flex: 1 0 auto; color: var(--on-accent); background: var(--accent); text-decoration: none; }
a:hover { opacity: .9; }
.copy { background: var(--control); }
@media (max-width: 640px) {
  .conversation-link {
    width: 100%; max-width: 100%; margin: auto 0 0;
    padding: 20px 20px calc(18px + env(safe-area-inset-bottom));
    border-radius: 24px 24px 0 0;
  }
  footer { flex-direction: column; align-items: stretch; }
}
</style>
