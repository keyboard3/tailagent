<script setup lang="ts">
import { ref } from 'vue'
import { Ellipsis } from 'lucide-vue-next'

type Preview = { name: string; roots: string[]; confirmation: string }
const props = defineProps<{
  api: (path: string, body?: Record<string, unknown>) => Promise<any>
  project: { key: string; name: string }
}>()
const emit = defineEmits<{ removed: [] }>()
const dialog = ref<HTMLDialogElement>()
const menuOpen = ref(false)
const preview = ref<Preview>()
const error = ref('')
const phase = ref<'loading' | 'confirm' | 'error'>('loading')
const busy = ref(false)
const attempted = ref(false)

function reset() {
  preview.value = undefined
  error.value = ''
  phase.value = 'loading'
  busy.value = false
  attempted.value = false
}

async function begin() {
  if (busy.value) return
  menuOpen.value = false
  reset()
  phase.value = 'loading'
  dialog.value?.showModal()
  busy.value = true
  try {
    const result = await props.api('/projects/remove', { key: props.project.key }) as Preview
    if (!result || typeof result.name !== 'string' || !Array.isArray(result.roots) ||
      !result.roots.every((root: unknown) => typeof root === 'string') ||
      typeof result.confirmation !== 'string' || !result.confirmation) throw Error('移除预览信息无效。')
    preview.value = result
    phase.value = 'confirm'
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : '无法预览项目移除。'
    phase.value = 'error'
  } finally {
    busy.value = false
  }
}

async function confirm() {
  if (!preview.value || busy.value || attempted.value) return
  busy.value = true
  attempted.value = true
  try {
    const result = await props.api('/projects/remove', {
      key: props.project.key,
      confirmation: preview.value.confirmation,
    })
    if (result?.removed !== true) throw Error('项目移除未确认。')
    dialog.value?.close()
    emit('removed')
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : '项目移除未确认。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="project-remove" @click.stop>
    <button type="button" class="phone-icon project-remove-trigger" :aria-label="'项目菜单：' + project.name"
      :aria-expanded="menuOpen" @click="menuOpen = !menuOpen"><Ellipsis :size="17" /></button>
    <div v-if="menuOpen" class="project-remove-menu" role="menu">
      <button type="button" role="menuitem" @click="begin">移除项目</button>
    </div>
    <dialog ref="dialog" class="project-remove-dialog" aria-label="移除项目确认"
      @cancel.prevent="busy || dialog?.close()" @close="reset" @click.self="!busy && dialog?.close()">
      <h3>移除项目</h3>
      <p v-if="phase === 'loading'" role="status">正在读取移除预览…</p>
      <template v-else-if="phase === 'confirm' && preview">
        <p>确定移除 <strong>{{ preview.name }}</strong>？</p>
        <p class="project-remove-path-label">项目目录</p>
        <ul v-if="preview.roots.length" class="project-remove-paths">
          <li v-for="root in preview.roots" :key="root">{{ root }}</li>
        </ul>
        <p v-else class="project-remove-paths">未记录目录</p>
        <p class="project-remove-warning">项目目录和文件、历史会话都会保留。此操作不可撤销。</p>
        <p v-if="error" class="project-remove-error" role="alert">{{ error }}</p>
      </template>
      <p v-else class="project-remove-error" role="alert">{{ error }}</p>
      <footer>
        <button type="button" :disabled="busy" @click="dialog?.close()">取消</button>
        <button v-if="phase === 'confirm'" type="button" class="project-remove-confirm"
          :disabled="busy || attempted" @click="confirm">{{ busy ? '正在移除…' : '确认移除' }}</button>
      </footer>
    </dialog>
  </div>
</template>

<style scoped>
.project-remove { position:relative; flex:none; }
.project-remove-trigger { width:32px; height:32px; }
.project-remove-menu { position:absolute; z-index:5; right:0; top:calc(100% - 2px); min-width:128px; padding:4px;
  border:1px solid var(--line); border-radius:10px; background:var(--raised, var(--base)); box-shadow:0 6px 20px #0002; }
.project-remove-menu button { width:100%; min-height:38px; padding:0 10px; border:0; border-radius:7px; background:transparent;
  color:var(--ink); text-align:left; }
.project-remove-menu button:hover { background:var(--control-hover); }
.project-remove-dialog { box-sizing:border-box; width:min(440px,90vw); max-height:85dvh; padding:18px; overflow:auto;
  border:1px solid var(--line); border-radius:16px; background:var(--panel,var(--base)); color:var(--ink); }
.project-remove-dialog::backdrop { background:#0005; }
.project-remove-dialog h3 { margin:0 0 12px; font-size:16px; }
.project-remove-dialog p { font-size:14px; line-height:1.5; overflow-wrap:anywhere; }
.project-remove-path-label { margin-bottom:4px; color:var(--muted); }
.project-remove-paths { margin:0; padding-left:20px; font:12px/1.5 ui-monospace,monospace; overflow-wrap:anywhere; }
.project-remove-warning { margin-top:14px; }
.project-remove-error { color:var(--danger,var(--ink)); }
.project-remove-dialog footer { display:flex; justify-content:flex-end; gap:8px; margin-top:16px; }
.project-remove-dialog footer button { min-height:40px; padding:0 14px; border:0; border-radius:9px; background:var(--control); color:var(--ink); }
.project-remove-dialog footer .project-remove-confirm { background:var(--accent); color:var(--on-accent); }
.project-remove-dialog footer button:disabled { opacity:.55; }
</style>
