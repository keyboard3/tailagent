<script setup lang="ts">
import { computed, ref, watch, shallowRef, onBeforeUnmount } from 'vue'
import { ArrowDown, ArrowUp, ArrowLeft, GitBranch, RefreshCw, X } from 'lucide-vue-next'

import WorktreeFiles from './WorktreeFiles.vue'
import { labels, type Change } from './worktree'
const props = defineProps<{
  tree: { name: string; branch: string }
  api: (path: string) => Promise<any>
  path: string
  revision: string
}>()
const panel = ref<HTMLElement>()
const dialog = ref<HTMLDialogElement>()
const count = ref<number>()
const files = ref<Change[]>([])
const loading = ref(false)
const error = ref('')
const selected = ref<Change>()
const message = ref('')
const small = matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 520px)')
const desktop = ref(!small.matches)
const split = ref(true)
const fold = ref(false)
const viewer = shallowRef<typeof import('./GitDiffEditor.vue').default>()
const editorRef = ref<{ jump:(direction:'previous'|'next') => void }>()
const versions = shallowRef<{original:string; modified:string}>()
function resize() {
  desktop.value = !small.matches
  if (dialog.value?.open && selected.value) void openFile(selected.value)
}
small.addEventListener('change', resize)
onBeforeUnmount(() => {
  small.removeEventListener('change', resize)
  request++
  previewRequest++
})
const patch = ref('')
let request = 0
let previewRequest = 0
async function refresh() {
  const full = panel.value?.matches(':popover-open') || dialog.value?.open
  const id = ++request
  loading.value = true
  error.value = ''
  try {
    const data = await props.api(props.path + (full ? '' : '?count=1'))
    if (id !== request) return
    if (!Number.isInteger(data.count) || (full && !Array.isArray(data.files))) throw Error()
    count.value = data.count
    if (full) {
      files.value = data.files
      if (dialog.value?.open && selected.value) {
        const current = files.value.find(file => file.key === selected.value?.key)
        if (current) void openFile(current)
        else back()
      }
    }
  } catch {
    if (id !== request) return
    count.value = undefined
    error.value = '无法读取变更，请刷新重试。'
  } finally {
    if (id === request) loading.value = false
  }
}
watch(() => props.revision, refresh, { immediate: true })

async function openFile(file: Change, compact = false) {
  const id = ++previewRequest
  versions.value = undefined
  selected.value = file
  patch.value = ''
  message.value = '正在读取差异…'
  panel.value?.hidePopover()
  if (!dialog.value?.open) dialog.value?.showModal()
  try {
    const full = desktop.value && !compact
    const result = await props.api(props.path + '?file=' + encodeURIComponent(file.key) + (full ? '&full=1' : ''))
    if (id !== previewRequest) return
    if (full && typeof result.original === 'string' && typeof result.modified === 'string') {
      message.value = '正在加载代码对比…'
      try {
        viewer.value ??= (await import('./GitDiffEditor.vue')).default
      } catch {
        if (id === previewRequest) void openFile(file, true)
        return
      }
      if (id !== previewRequest) return
      versions.value = { original: result.original, modified: result.modified }
      message.value = ''
      return
    }
    patch.value = result.patch || ''
    message.value = result.notice || (patch.value ? '' : '暂无文本差异')
  } catch {
    if (id === previewRequest) message.value = '读取失败，请返回列表重试。'
  }
}
function back() {
  dialog.value?.close()
  panel.value?.showPopover()
}

// Keep source text escaped by Vue. Limit tokenization on generated/minified files.
function tokens(text: string) {
  if (text.length > 1500 || patch.value.length > 80000 || !/\.(?:[cm]?[jt]sx?|vue|py|go|java|rs|json|css|html)$/i.test(selected.value?.path || '')) return
  const pattern = /(\/\/.*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:async|await|class|const|def|else|export|false|for|from|function|if|import|let|new|null|return|throw|true|type|var|while)\b)/g
  return text.split(pattern).map((value, i) => ({
    value, kind: i % 2 === 0 ? '' : value.startsWith('//') ? 'comment' : /^['"]/.test(value) ? 'literal' : 'keyword'
  }))
}

const lines = computed(() => {
  let before = 0, after = 0, inHunk = false
  return patch.value.replace(/\n$/, '').split('\n').map(text => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[2])
      inHunk = true
    }
    if (!inHunk || hunk || !/^[ +-]/.test(text)) return { kind:'meta', text, left:'', right:'', sign:'' }
    const sign = text[0]
    return { kind: sign === '+' ? 'add' : sign === '-' ? 'del' : 'same', sign, text:text.slice(1), tokens:tokens(text.slice(1)),
      left: sign === '+' ? '' : before++, right: sign === '-' ? '' : after++ }
  })
})
</script>

<template>
  <button type="button" class="tree-trigger" popovertarget="thread-worktree"
    :aria-label="'工作树 ' + tree.name + '，分支 ' + tree.branch" :aria-description="count == null ? undefined : count + ' 个变更文件'">
    <GitBranch :size="15"/><span>{{ tree.name }} · {{ tree.branch }}</span>
    <b v-if="count" class="change-count">{{ count }}</b>
  </button>
  <div id="thread-worktree" ref="panel" popover="auto" @toggle="panel?.matches(':popover-open') && refresh()">
    <div class="tree-info">
      <div><small>工作树</small>{{ tree.name }}</div>
      <div><small>分支</small>{{ tree.branch }}</div>
      <button type="button" class="phone-icon" aria-label="刷新文件变更" :disabled="loading" @click="refresh"><RefreshCw :size="15"/></button>
    </div>
    <div class="file-list">
      <p v-if="error || loading" role="status">{{ error || '正在读取变更…' }}</p>
      <p v-else-if="!count">工作树没有变更</p>
      <WorktreeFiles v-else :files="files" @open="openFile"/>
    </div>
  </div>
  <dialog ref="dialog" class="diff" :class="{desktop}" aria-label="文件差异" @close="previewRequest++; selected = undefined; versions = undefined; patch = ''" @click.self="dialog?.close()">
    <aside v-if="desktop && selected" class="files-pane">
      <div class="files-title"><strong>文件变更 · {{ count }}</strong>
        <button class="phone-icon" type="button" aria-label="刷新文件变更" :disabled="loading" @click="refresh"><RefreshCw :size="16"/></button>
      </div>
      <p v-if="error">{{ error }}</p>
      <WorktreeFiles :files="files" :selected="selected.key" @open="openFile"/>
    </aside>
    <div v-if="selected" class="diff-body">
      <div class="diff-bar">
        <button type="button" class="phone-icon" aria-label="返回变更列表" @click="back"><ArrowLeft :size="18"/></button>
        <div><small>{{ selected.staged ? '已暂存' : '未暂存' }} · {{ labels[selected.status] }}</small>{{ selected.path }}</div>
        <template v-if="versions">
          <button class="tool" type="button" @click="split = !split">{{ split ? '内联对比' : '左右对比' }}</button>
          <button class="tool" type="button" @click="fold = !fold">{{ fold ? '展开全部' : '折叠未改动行' }}</button>
          <button class="phone-icon" type="button" aria-label="上一处变更" @click="editorRef?.jump('previous')"><ArrowUp :size="16"/></button>
          <button class="phone-icon" type="button" aria-label="下一处变更" @click="editorRef?.jump('next')"><ArrowDown :size="16"/></button>
        </template>
        <button type="button" class="phone-icon" aria-label="关闭文件差异" @click="dialog?.close()"><X :size="18"/></button>
      </div>
      <p v-if="message" role="status">{{ message }}</p>
      <template v-else-if="versions">
        <div class="sides" v-if="split"><span>{{ selected.staged ? 'HEAD' : '暂存区' }}</span><span>{{ selected.staged ? '暂存区' : '工作区' }}</span></div>
        <component :is="viewer" ref="editorRef" :key="selected.key" :path="selected.path" v-bind="versions"
          :split="split" :fold="fold" @failed="openFile(selected, true)"/>
      </template>
      <div v-else class="diff-scroll" tabindex="0">
        <div class="code">
          <div v-for="(line,i) in lines" :key="i" :class="line.kind"><template v-if="line.kind !== 'meta'"><i>{{ line.left }}</i><i>{{ line.right }}</i><b>{{ line.sign }}</b></template><template v-if="line.tokens"><span v-for="(token,j) in line.tokens" :key="j" :class="token.kind">{{ token.value }}</span></template><template v-else>{{ line.text }}</template></div>
        </div>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.change-count { padding: 2px 6px; border-radius: 7px; background: var(--control); font: 600 12px/1.3 system-ui; }
#thread-worktree,.diff { color: var(--ink); background: var(--base); font: 14px/1.5 system-ui; border: 1px solid var(--line); padding: 0; box-shadow: 0 8px 36px #0002; }
#thread-worktree { position: fixed; inset: calc(54px + env(safe-area-inset-top)) 12px auto auto; margin: 0; width: min(390px, 100vw - 24px); max-height: 76dvh; border-radius: 16px; overflow-wrap: anywhere; }
.tree-info,.diff-bar { display: flex; align-items: center; gap: 14px; padding: 14px 16px; border-bottom: 1px solid var(--line); }
.tree-info > div,.diff-bar > div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
small { display: block; color: var(--phone-muted); font-size: 12px; }
.file-list { padding: 6px 8px 10px; }
p { margin: 12px 16px; color: var(--phone-muted); }
.diff { position: fixed; inset: 0 0 0 auto; margin: 0; width: min(860px, 85vw); max-width: 100%; height: 100dvh; max-height: 100dvh; box-sizing: border-box; }
.diff::backdrop { background: #0004; }
.diff-body { height: 100%; display: flex; flex-direction: column; }
.diff-bar { padding-top: max(12px, env(safe-area-inset-top)); }
.diff-scroll { overflow: auto; padding-bottom: env(safe-area-inset-bottom); }
.code { width: max-content; min-width: 100%; font: 13px/1.7 ui-monospace, monospace; white-space: pre; tab-size: 4; }
.code i,.code b { display: inline-block; text-align: right; width: 5ch; padding-right: 1ch; font-style: normal; opacity: .6; user-select: none; }
.code b { width: 2ch; opacity: 1; }
.add { background: #21b46720; }
.del { background: #f3444420; }
.add b { color: #16965b; }
.del b { color: #e45353; }
.keyword { color: color-mix(in srgb, var(--ink) 35%, #a455fc); }
.literal { color: color-mix(in srgb, var(--ink) 35%, #208ed7); }
.comment { color: var(--phone-muted); }
.meta { color: var(--phone-muted); background: var(--surface); padding-inline: 12px; }
@media (max-width: 760px) {
  .diff { width: 100vw; }

  .code { font-size: 12px; }
  .tree-trigger { max-width: none; padding-inline: 3px; }
}
.desktop[open] { width:100vw; display:grid; grid-template-columns:clamp(204px, 22vw, 320px) minmax(0,1fr); grid-template-rows:minmax(0,1fr); }
.files-pane { border-right:1px solid var(--line); background:var(--surface); padding:0 8px; overflow:auto; }
.files-title { display:flex; align-items:center; justify-content:space-between; padding:8px; border-bottom:1px solid var(--line); }
.desktop .diff-bar { gap:5px; padding:8px; }
.desktop .diff-bar > div { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.tool { font-size:12px; background:none; border:none; border-radius:7px; color:inherit; padding:7px; cursor:pointer; }
.tool:hover { background:var(--control); }
.sides { display:flex; background:var(--surface); border-bottom:1px solid var(--line); font-size:12px; color:var(--phone-muted); }
.sides span { flex:1; padding:5px 16px; }
.sides span + span { border-left:1px solid var(--line); }
</style>
