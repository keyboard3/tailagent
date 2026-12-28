<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { Copy } from 'lucide-vue-next'
import { titleOf, type Thread, type Turn } from './thread'

const props = defineProps<{
  thread: Thread
  turns: Turn[]
  direct: boolean
  api: (path: string) => Promise<any>
}>()
const dialog = ref<HTMLDialogElement>()
const field = ref<HTMLTextAreaElement>()
const markdown = ref('')
const status = ref('')
const loading = ref(false)
const complete = ref(false)
let request = 0
function format(turns: Turn[]) {
  const blocks = ['# ' + titleOf(props.thread).replace(/[\r\n]+/g,' ')]
  for (const turn of turns) {
    for (const item of turn.items) {
      if (item.kind !== 'user' && item.kind !== 'answer') continue
      const parts = [
        item.text,
        ...(item.questions ?? []).map(q=>[q.title,...q.options.map(option=>'- '+option)].join('\n')),
        ...(item.replies ?? []).map(r=>r.question+'\n\n'+r.answer),
        ...(item.files ?? []).map(file=>'附件 · '+file),
        ...(item.images ?? []).map(image=>'图片 · '+(image.alt || '未命名'))
      ].filter(Boolean)
      if (parts.length) blocks.push(item.kind === 'user' ? '## 用户' : '## 助手', parts.join('\n\n'))
    }
  }
  return blocks.length > 1 ? blocks.join('\n\n')+'\n' : ''
}
async function open() {
  const token = ++request
  dialog.value?.showModal()
  status.value = ''
  complete.value = false
  markdown.value = format(props.turns)
  if (!props.direct) return
  loading.value = true
  try {
    const result = await props.api('/threads/'+encodeURIComponent(props.thread.id)+'/transcript')
    if (token !== request || !dialog.value?.open) return
    if (result?.complete !== true || !Array.isArray(result.turns)) throw Error()
    markdown.value = format(result.turns)
    complete.value = true
  } catch {
    if (token === request) status.value = '完整记录读取失败，可重新打开重试。'
  } finally { if (token === request) loading.value = false }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(markdown.value)
    status.value = '已复制 Markdown。'
  } catch {
    await nextTick()
    field.value?.focus()
    field.value?.select()
    status.value = '已选中文本，请使用系统复制。'
  }
}
</script>
<template>
  <button class="phone-icon copy-conversation" type="button" aria-label="复制会话为 Markdown" title="复制会话为 Markdown" @click="open"><Copy :size="16"/></button>
  <dialog ref="dialog" aria-label="复制会话为 Markdown" @keydown.stop @close="request++">
    <strong>复制会话为 Markdown</strong>
    <p role="status">{{ loading ? '正在读取完整会话…' : complete ? '全部已保存的对话文字，附件仅列名称。' : '仅当前已加载的对话文字，可能不含早期消息。' }} {{ status }}</p>
    <textarea v-if="!loading" ref="field" readonly aria-label="Markdown 预览" :value="markdown" placeholder="暂无可复制的消息"></textarea>
    <footer><button type="button" @click="dialog?.close()">关闭</button>
      <button type="button" :disabled="loading || !markdown" @click="copy">{{ complete ? '复制 Markdown' : '复制已加载内容' }}</button>
    </footer>
  </dialog>
</template>
<style scoped>
.copy-conversation { flex: none; width: 32px; }
dialog { width:min(540px,92vw); padding:18px; border:1px solid var(--line); border-radius:16px; background:var(--panel,Canvas); color:var(--ink); }
dialog::backdrop { background:#0005 }
p { font-size:14px; white-space:normal; color:var(--muted); }
textarea { width:100%; height:40dvh; padding:12px; border:1px solid var(--line); border-radius:8px; color:inherit; background:transparent; font:14px/1.5 monospace; }
footer { display:flex; justify-content:flex-end; gap:10px; margin-top:12px }
footer button { padding:10px 14px; border:0; border-radius:9px; background:transparent; color:inherit }
footer button:last-child { background:var(--accent); color:var(--on-accent) }
</style>
