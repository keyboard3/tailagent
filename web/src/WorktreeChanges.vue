<script setup lang="ts">
import { computed, ref, watch, shallowRef, onBeforeUnmount } from 'vue'
import { ArrowDown, ArrowUp, ArrowLeft, GitBranch, Maximize2, Minimize2, PanelLeft, RefreshCw, X } from 'lucide-vue-next'

import WorktreeFiles from './WorktreeFiles.vue'
import { labels, type Change } from './worktree'
const props = defineProps<{
  tree: { name: string; branch: string }
  api: (path: string) => Promise<any>
  path: string
  revision: string
}>()
const panel = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
function positionPanel() {
  const header = trigger.value?.closest('header')
  if (panel.value && header) panel.value.style.top = header.getBoundingClientRect().bottom + 'px'
}
const dialog = ref<HTMLDialogElement>()
const count = ref<number>()
const files = ref<Change[]>([])
const loading = ref(false)
const error = ref('')
const selected = ref<Change>()
const message = ref('')
const small = matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 520px)')
const desktop = ref(!small.matches)
const emit = defineEmits<{ dock:[width:number] }>()
const viewport = ref(window.innerWidth)
const wide = computed(() => viewport.value >= 1920)
const fullscreen = ref(false)
const docked = computed(() => wide.value && !fullscreen.value)
const widthKey = 'tailagent.gitPanelRatio'
const ratio = ref(0.5)
try {
  const saved = Number(localStorage.getItem(widthKey))
  if (saved > 0 && saved < 1) ratio.value = saved
} catch { /* Storage may be disabled. */ }
const minWidth = 640
const maxWidth = computed(() => viewport.value - 800)
const clamp = (width:number) => Math.min(maxWidth.value, Math.max(minWidth, Math.round(width)))
const width = computed(() => docked.value ? clamp(viewport.value * ratio.value) : viewport.value)
const showFiles = ref(width.value >= 1100)
const split = ref(width.value >= 800)
watch(() => width.value >= 1100, enabled => { showFiles.value = enabled })
watch(() => width.value >= 800, enabled => { split.value = enabled })
watch(() => selected.value && docked.value ? width.value : 0, value => emit('dock', value))

// A modal makes the chat inert. Switch the same dialog to non-modal while docked.
function present() {
  const el = dialog.value
  if (!el || !selected.value) return
  if (el.open && el.matches(':modal') === !docked.value) return
  if (el.open) el.close()
  if (docked.value) el.show()
  else el.showModal()
}
watch(docked, () => { if (dialog.value?.open) present() })
function closed() {
  if (dialog.value?.open) return
  previewRequest++
  selected.value = undefined
  versions.value = undefined
  patch.value = ''
  fullscreen.value = false
}

function saveWidth() {
  try { localStorage.setItem(widthKey, String(ratio.value)) } catch { /* Optional preference. */ }
}
function resetWidth() {
  ratio.value = 0.5
  saveWidth()
}
function startDrag(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
}
function drag(event: PointerEvent) {
  if ((event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId))
    ratio.value = clamp(viewport.value - event.clientX) / viewport.value
}
function resizeByKey(event: KeyboardEvent) {
  const delta = event.key === 'ArrowLeft' ? 32 : event.key === 'ArrowRight' ? -32 : 0
  if (!delta) return
  event.preventDefault()
  ratio.value = clamp(width.value + delta) / viewport.value
  saveWidth()
}
function resizeViewport() { viewport.value = window.innerWidth }
window.addEventListener('resize', resizeViewport)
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
  window.removeEventListener('resize', resizeViewport)
  emit('dock', 0)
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
        if (current) await readPreview(current)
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

function toggleTree(event: MouseEvent) {
  if (docked.value && dialog.value?.open) {
    event.preventDefault()
    showFiles.value = !showFiles.value
  }
}

function openFile(file: Change, compact = false) {
  versions.value = undefined
  selected.value = file
  if (width.value <= 900 && !compact) showFiles.value = false
  patch.value = ''
  message.value = '正在读取差异…'
  panel.value?.hidePopover()
  present()
  void readPreview(file, compact)
}

// Background refresh must not unmount the editor or close the file list.
async function readPreview(file: Change, compact = false) {
  const id = ++previewRequest
  try {
    const full = desktop.value && !compact
    const result = await props.api(props.path + '?file=' + encodeURIComponent(file.key) + (full ? '&full=1' : ''))
    if (id !== previewRequest) return
    if (full && typeof result.original === 'string' && typeof result.modified === 'string') {
      if (versions.value && versions.value.original === result.original && versions.value.modified === result.modified) return
      if (!viewer.value) message.value = '正在加载代码对比…'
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
    versions.value = undefined
    patch.value = result.patch || ''
    message.value = result.notice || (patch.value ? '' : '暂无文本差异')
  } catch {
    if (id !== previewRequest) return
    versions.value = undefined
    message.value = '读取失败，请返回列表重试。'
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
  <button ref="trigger" type="button" class="tree-trigger" popovertarget="thread-worktree" @click="toggleTree"
    :aria-expanded="docked && selected ? showFiles : undefined" :title="tree.name + ' · ' + tree.branch"
    :aria-label="'工作树 ' + tree.name + '，分支 ' + tree.branch" :aria-description="count == null ? undefined : count + ' 个变更文件'">
    <GitBranch :size="15" aria-hidden="true"/>
    <span class="tree-label"><span>{{ tree.name }}</span><span class="tree-branch">{{ tree.branch }}</span></span>
    <b v-if="count" class="change-count">{{ count }}</b>
  </button>
  <div id="thread-worktree" ref="panel" popover="auto" @beforetoggle="positionPanel" @toggle="panel?.matches(':popover-open') && refresh()">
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
  <dialog ref="dialog" class="diff" :class="{desktop, docked, 'with-files': desktop && showFiles}"
    :style="{width: width + 'px'}" aria-label="文件差异" @close="closed" @keydown.esc="docked && dialog?.close()">
    <div v-if="docked && selected" class="resize-handle" role="separator" aria-orientation="vertical"
      aria-label="调整差异面板宽度" tabindex="0" :aria-valuemin="minWidth" :aria-valuemax="maxWidth" :aria-valuenow="width"
      title="左右拖动调整宽度，双击恢复一半" @pointerdown="startDrag" @pointermove="drag"
      @lostpointercapture="saveWidth" @dblclick="resetWidth" @keydown="resizeByKey" @keydown.enter="resetWidth"></div>
    <aside v-if="desktop && selected && showFiles" class="files-pane">
      <div class="files-title"><strong>文件变更 · {{ count }}</strong>
        <button class="phone-icon" type="button" aria-label="刷新文件变更" :disabled="loading" @click="refresh"><RefreshCw :size="16"/></button>
      </div>
      <p v-if="error">{{ error }}</p>
      <WorktreeFiles :files="files" :selected="selected.key" @open="openFile"/>
    </aside>
    <div v-if="selected" class="diff-body">
      <div class="diff-bar">
        <button type="button" class="phone-icon" aria-label="返回变更列表" @click="back"><ArrowLeft :size="18"/></button>
        <button v-if="desktop" type="button" class="phone-icon" aria-label="文件列表" :aria-pressed="showFiles"
          title="切换文件列表" @click="showFiles = !showFiles"><PanelLeft :size="17"/></button>
        <div :title="selected.path"><small>{{ selected.staged ? '已暂存' : '未暂存' }} · {{ labels[selected.status] }}</small>{{ selected.path }}</div>
        <template v-if="versions">
          <button class="tool" type="button" @click="split = !split">{{ split ? '内联对比' : '左右对比' }}</button>
          <button class="tool" type="button" @click="fold = !fold">{{ fold ? '展开全部' : '折叠未改动行' }}</button>
          <button class="phone-icon" type="button" aria-label="上一处变更" @click="editorRef?.jump('previous')"><ArrowUp :size="16"/></button>
          <button class="phone-icon" type="button" aria-label="下一处变更" @click="editorRef?.jump('next')"><ArrowDown :size="16"/></button>
        </template>
        <button v-if="wide" type="button" class="phone-icon" :aria-label="docked ? '全屏查看' : '恢复分屏'"
          :title="docked ? '全屏查看' : '恢复分屏'" @click="fullscreen = !fullscreen">
          <Maximize2 v-if="docked" :size="16"/><Minimize2 v-else :size="16"/>
        </button>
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
#thread-worktree { position: fixed; inset: calc(54px + env(safe-area-inset-top)) calc(12px + var(--diff-width, 0px)) auto auto; margin: 0; width: min(390px, 100vw - 24px); max-height: 76dvh; border-radius: 16px; overflow-wrap: anywhere; }
.tree-info,.diff-bar { display: flex; align-items: center; gap: 14px; padding: 14px 16px; border-bottom: 1px solid var(--line); }
.tree-info > div,.diff-bar > div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
small { display: block; color: var(--phone-muted); font-size: 12px; }
.file-list { padding: 6px 8px 10px; }
p { margin: 12px 16px; color: var(--phone-muted); }
.diff { position: fixed; inset: 0 0 0 auto; margin: 0; max-width: 100vw; height: 100dvh; max-height: 100dvh; box-sizing: border-box; }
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
  .code { font-size: 12px; }
}
.desktop[open] { display:grid; grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr); }
.desktop.with-files[open] { grid-template-columns:clamp(190px, 23%, 320px) minmax(0,1fr); }
.diff.docked { overflow:visible; box-shadow:none; border:0; border-left:1px solid var(--line); z-index:5; }
.resize-handle { position:absolute; z-index:10; inset:0 auto 0 -6px; width:11px; cursor:col-resize; touch-action:none; user-select:none; }
.resize-handle::before { content:""; position:absolute; left:4px; top:calc(50% - 20px); height:40px; width:3px; border-radius:2px; background:var(--phone-muted); opacity:.5; }
.resize-handle::after { content:""; display:block; width:3px; margin:auto; height:100%; }
.resize-handle:is(:hover,:active,:focus-visible)::after { background:var(--green); }
.diff-bar button { flex:none; }
.diff-bar button[aria-pressed=true] { background:var(--control); }
.diff-body { min-width:0; }
.desktop { container-type:inline-size; }
@container (max-width:900px) {
  .desktop.with-files[open] .files-pane { position:absolute; z-index:4; inset:60px auto 0 0; width:min(300px, 65%); box-shadow:6px 6px 20px #0002; }
  .desktop.with-files[open] .diff-body { grid-column:1 / -1; }
  .desktop .diff-bar { gap:1px; }
  .desktop .diff-bar button { padding:4px; }
}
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
