<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Check, ChevronRight, Copy, Maximize2, X } from 'lucide-vue-next'
import { parseDiff, type DiffFile } from './diff'

const props = defineProps<{ source: string; files?: DiffFile[]; collapsed?: boolean }>()
const entries = computed(() => (props.files ?? parseDiff(props.source)).map(file => {
  let added = 0, deleted = 0, digits = 2
  for (const row of file.rows) {
    if (row.kind === 'add') added++
    if (row.kind === 'del') deleted++
    digits = Math.max(digits, String(row.old ?? '').length, String(row.next ?? '').length)
  }
  return { ...file, added, deleted, digits }
}))
const dialog = ref<HTMLDialogElement>()
const fullscreen = ref(false)
const toggled = ref(new Set<number>())
const manual = ref<HTMLTextAreaElement>()
const copied = ref(false)
const showSource = ref(false)
watch(() => [props.source, props.collapsed], () => {
  toggled.value.clear()
  copied.value = showSource.value = false
})
function expanded(i: number) {
  return toggled.value.has(i) === !!props.collapsed
}
function toggle(i: number) {
  if (!toggled.value.delete(i)) toggled.value.add(i)
}
async function open() {
  fullscreen.value = true
  await nextTick()
  dialog.value?.showModal()
}
async function copy() {
  try {
    await navigator.clipboard.writeText(props.source)
    copied.value = true
    showSource.value = false
  } catch {
    showSource.value = true
    await nextTick()
    manual.value?.focus()
    manual.value?.select()
  }
}
</script>

<template>
  <dialog ref="dialog" class="diff-dialog" aria-label="代码差异" @close="fullscreen = false"></dialog>
  <Teleport v-if="dialog" :to="dialog" :disabled="!fullscreen">
    <div class="diff-view" dir="ltr">
      <div class="diff-tools">
        <span>{{ entries.length ? `文件变更 · ${entries.length}` : 'diff' }}</span>
        <button type="button" @click="copy">
          <Check v-if="copied" :size="14"/><Copy v-else :size="14"/>
          <span aria-live="polite">{{ copied ? '已复制' : '复制原文' }}</span>
        </button>
        <button v-if="fullscreen" type="button" aria-label="关闭全屏" @click="dialog?.close()"><X :size="17"/></button>
        <button v-else type="button" aria-label="全屏查看差异" @click="open"><Maximize2 :size="15"/></button>
      </div>
      <textarea v-if="showSource" ref="manual" aria-label="请手动复制原文" readonly :value="source"/>
      <div v-if="!entries.length" class="diff-scroll diff-raw" tabindex="0">{{ source }}</div>
      <div v-for="(file, i) in entries" :key="i" class="diff-file">
        <button type="button" :aria-expanded="expanded(i)" @click="toggle(i)">
          <ChevronRight :size="15"/>
          <bdi>{{ file.path }}</bdi>
          <span v-if="file.truncated">部分预览</span>
          <span class="diff-plus">+{{ file.added }}</span>
          <span class="diff-minus">−{{ file.deleted }}</span>
        </button>
        <div v-if="expanded(i)" class="diff-scroll patch" tabindex="0" :style="{ '--digits': file.digits + 'ch' }">
          <div class="diff-lines">
            <div v-for="(row, n) in file.rows" :key="n" class="diff-line" :data-kind="row.kind">
              <span aria-hidden="true">{{ row.old }}</span>
              <span aria-hidden="true">{{ row.next }}</span>
              <code :class="{ plus: row.kind === 'add', minus: row.kind === 'del' }">{{ row.text }}</code>
            </div>
          </div>
          <div v-if="file.truncated || !file.rows.length" class="diff-note">
            {{ file.truncated ? '仅显示部分改动。' : '没有可预览的文本差异。' }}
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.diff-dialog {
  width: 100%; height: 100dvh; max-width: none; max-height: none; padding: 0; margin: 0;
  border: 0; background: var(--base); overscroll-behavior: contain;
}
.diff-view {
  --plus: #13734b; --minus: #b52c3c;
  min-width: 0; max-width: 100%; margin: 10px 0; overflow: hidden;
  border: 1px solid var(--line); border-radius: 12px; background: var(--base);
  color: var(--ink); font: 13px/1.5 system-ui, sans-serif; white-space: normal; text-align: left;
}
[data-theme="dark"] .diff-view { --plus: #75dbab; --minus: #ffa5a8 }
.diff-dialog .diff-view { margin: 0; border: none; border-radius: 0; overflow: visible }
.diff-tools, .diff-view button {
  display: flex; align-items: center; gap: 7px; color: var(--muted); font-size: 12px;
}
.diff-tools { background: var(--surface); padding: 3px 7px 3px 13px }
.diff-dialog .diff-tools { position: sticky; top: 0; z-index: 1; padding-top: max(4px, env(safe-area-inset-top)) }
.diff-tools > span { margin-right: auto }
.diff-view button {
  cursor: pointer; min-height: 34px; padding: 4px 8px; border: none; border-radius: 7px;
  background: transparent; font-family: inherit; font-variant-numeric: tabular-nums;
}
.diff-view button:hover { background: var(--control-hover); color: var(--ink) }
.diff-view button:focus-visible, .diff-scroll:focus-visible { outline-offset: -2px }
.diff-view textarea { width: 100%; box-sizing: border-box; background: var(--base); color: var(--ink) }
.diff-file > button {
  width: 100%; min-height: 40px; border-top: 1px solid var(--line); border-radius: 0; padding: 8px 12px;
}
.diff-file svg { flex: none }
.diff-file [aria-expanded="true"] svg { transform: rotate(90deg) }
.diff-file bdi { flex: 1; min-width: 0; text-align: left; overflow-wrap: anywhere; font-weight: 550; color: var(--ink) }
.diff-plus { color: var(--plus) }
.diff-minus { color: var(--minus) }
.diff-scroll {
  overflow: auto; max-height: 50dvh; border-top: 1px solid var(--line);
  font: 12px/1.7 ui-monospace, Consolas, monospace; white-space: pre; tab-size: 4;
}
.diff-dialog .diff-scroll { max-height: none }
.diff-raw, .diff-note { padding: 8px 12px }
.diff-lines { width: max-content; min-width: 100% }
.diff-line { display: grid; grid-template-columns: repeat(2, calc(var(--digits) + 1.5ch)) auto; padding-right: 12px }
.diff-line span[aria-hidden] { text-align: right; user-select: none; color: var(--muted) }
.diff-view .diff-lines .diff-line > code {
  background: transparent; color: inherit; font: inherit; padding: 0 0 0 2ch; border-radius: 0;
}
.diff-line[data-kind="add"] { background: color-mix(in srgb, var(--plus) 13%, transparent) }
.diff-line[data-kind="del"] { background: color-mix(in srgb, var(--minus) 12%, transparent) }
.diff-line[data-kind="hunk"] { background: color-mix(in srgb, var(--link) 8%, transparent); color: var(--link) }
.diff-line[data-kind="meta"], .diff-note { color: var(--muted) }
</style>
