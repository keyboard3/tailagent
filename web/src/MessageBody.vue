<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowReactive, watch } from 'vue'
import SentPicture from './SentPicture.vue'
import type { Item } from './thread'
import type { Suggestion } from './suggestion'
import { parseMessage, renderMessage, type DiagramResult } from './markdown'
import { renderDiagram } from './diagram-renderer'
import DiagramPreview from './DiagramPreview.vue'
import { shallowRef, watchPostEffect } from 'vue'
import DiffView from './DiffView.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  text: string
  compact?: boolean
  pictures?: Item['assistantPreviews']
  threadId?: string
  shared?: boolean
  generation?: string
  actions?: Suggestion[]
}>()
const emit = defineEmits<{ agree: [text: string] }>()
const all = computed(() => props.actions?.find(action => !action.anchor))
const thumbnails = ref<HTMLUListElement>()
const maxDiagrams = 6
const parsed = computed(() => parseMessage(props.text, props.compact))
const results = shallowReactive(new Map<string, DiagramResult>())
const pending = new Map<string, symbol>()
const html = computed(() => renderMessage(parsed.value.tokens, results, props.actions))
const body = shallowRef<HTMLElement>()
const viewer = shallowRef<InstanceType<typeof DiagramPreview>>()
const blocks = shallowRef<{ target: HTMLElement; source: string }[]>([])
// Markdown owns the surrounding lists and quotes. Mount only into generated fence slots.
watchPostEffect(() => {
  if (!html.value.includes('data-diff-block=') || !body.value) {
    blocks.value = []
    return
  }
  blocks.value = Array.from(body.value.querySelectorAll<HTMLElement>('[data-diff-block]'), target => ({
    target, source: parsed.value.tokens[Number(target.dataset.diffBlock)].content
  }))
})

watch(() => parsed.value.diagrams, diagrams => {
  const current = new Set(diagrams.map(diagram => diagram.key))
  for (const key of pending.keys()) {
    if (!current.has(key)) pending.delete(key)
  }
  for (const key of results.keys()) {
    if (!current.has(key)) results.delete(key)
  }

  diagrams.forEach(({ key, source }, index) => {
    if (pending.has(key) || results.has(key)) return
    if (index >= maxDiagrams) {
      results.set(key, { error: '这条消息的 Mermaid 图已达到显示上限。' })
      return
    }
    const task = Symbol()
    pending.set(key, task)
    const isCurrent = () => pending.get(key) === task
    void renderDiagram(source, isCurrent).then(result => {
      if (!isCurrent()) return
      results.set(key, result)
      pending.delete(key)
    })
  })
}, { immediate: true })

onScopeDispose(() => pending.clear())

function comparablePath(path: string) {
  return /^[a-z]:[\\/]/i.test(path) ? path.replaceAll('\\', '/') : path
}

const copyTimers = new Map<HTMLButtonElement, number>()
onScopeDispose(() => copyTimers.forEach(timer => window.clearTimeout(timer)))

async function copyCode(button: HTMLButtonElement) {
  const code = button.closest('.code-block')?.querySelector('pre > code')
  const label = button.querySelector('span')
  if (!code || !label) return
  window.clearTimeout(copyTimers.get(button))
  try {
    await navigator.clipboard.writeText(code.textContent ?? '')
    label.textContent = '已复制'
  } catch {
    if (!button.isConnected) return
    window.getSelection()?.selectAllChildren(code)
    label.textContent = '已选中，请手动复制'
  }
  if (!button.isConnected) return
  copyTimers.set(button, window.setTimeout(() => {
    label.textContent = '复制代码'
    copyTimers.delete(button)
  }, 2200))
}

async function handleMarkdownClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return
  const diagram = event.target.closest('.mermaid-preview')?.querySelector('svg')
  if (diagram) {
    event.stopPropagation()
    void viewer.value?.open(diagram, event)
    return
  }
  const reply = event.target.closest<HTMLButtonElement>('button.quick-agree[data-action]')
  if (reply) {
    event.stopPropagation()
    const action = props.actions?.[Number(reply.dataset.action)]
    if (action?.anchor) emit('agree', action.text)
    return
  }
  const copy = event.target.closest<HTMLButtonElement>('button.copy-code')
  if (copy) {
    event.stopPropagation()
    return copyCode(copy)
  }
  const button = event.target.closest<HTMLButtonElement>('.markdown-local-toggle, .markdown-local-copy')
  const path = button?.closest('.markdown-local-link')?.querySelector<HTMLElement>('.markdown-local-path')
  if (!button || !path) return
  const code = path.querySelector('code')
  if (button.classList.contains('markdown-local-toggle')) {
    if (code?.textContent && thumbnails.value) {
      const target = comparablePath(code.textContent)
      for (const thumb of thumbnails.value.querySelectorAll<HTMLButtonElement>('.sent-thumbnail[data-source]')) {
        if (comparablePath(thumb.dataset.source!) === target) {
          thumb.click()
          return
        }
      }
    }
    path.hidden = !path.hidden
    button.setAttribute('aria-expanded', String(!path.hidden))
    return
  }
  if (!code?.textContent) return
  try {
    await navigator.clipboard.writeText(code.textContent)
    button.textContent = '已复制'
  } catch {
    const range = document.createRange()
    range.selectNodeContents(code)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    button.textContent = '已选中路径'
  }
}
</script>

<template>
  <DiagramPreview v-if="parsed.diagrams.length" ref="viewer" />
  <div ref="body" v-bind="$attrs" class="markdown" v-html="html" @click="handleMarkdownClick"></div>
  <Teleport v-for="(block, index) in blocks" :key="index" :to="block.target">
    <DiffView :source="block.source" />
  </Teleport>
  <button v-if="all" class="quick-agree agree-all" type="button" @click.stop="emit('agree', all.text)">{{ all.label }}</button>
  <ul v-if="pictures?.length && threadId && generation" ref="thumbnails"
    class="sent-files sent-files--pictures assistant-pictures" aria-label="助手图片">
    <SentPicture v-for="picture in pictures" :key="threadId + ':' + generation + ':' + picture.token"
      :thread-id="threadId" :shared="shared" :generation="generation" :token="picture.token"
      :name="picture.name" :source="picture.source" />
  </ul>
</template>

<style scoped>
.markdown :deep(.quick-agree), .agree-all {
  display: inline-flex; align-items: center; justify-content: center; vertical-align: middle;
  white-space: nowrap; margin-inline: 5px; padding: 0 11px; min-height: 29px;
  font-family: inherit; font-size: 13px; font-weight: 550; line-height: 1.3;
  border: 1px solid var(--edge); border-radius: 999px; color: var(--ink); background: var(--surface);
  cursor: pointer; touch-action: manipulation; user-select: none;
}
.markdown :deep(.quick-agree:hover) { background: var(--control-active); }
.agree-all { margin: 8px 0 2px; min-height: 34px; color: var(--on-accent); background: var(--accent); border-color: transparent; }
@media (pointer: coarse) { .markdown :deep(.quick-agree), .agree-all { min-height: 36px; padding-inline: 14px; } }
.markdown :deep(.code-block) {
  min-width: 0; margin: .7em 0; border-radius: 13px; background: var(--surface);
  border: 1px solid var(--line); overflow: hidden;
}
.markdown :deep(.code-toolbar) {
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  padding: 2px 6px 2px 14px; font-size: 12px; color: var(--muted); user-select: none;
}
.markdown :deep(.code-toolbar > span) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.markdown :deep(.copy-code) {
  display: inline-flex; align-items: center; gap: 5px; flex: none; padding: 0 8px;
  min-height: 34px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit;
}
.markdown :deep(.copy-code:hover), .markdown :deep(.copy-code:focus-visible) {
  color: var(--ink); background: var(--control-hover);
}
.markdown :deep(.code-block > pre) {
  margin: 0; padding: 6px 14px 14px; border-radius: 0; background: transparent; color: var(--ink);
}
@media (pointer: coarse) { .markdown :deep(.copy-code) { min-height: 42px; } }
.sent-files.sent-files--pictures.assistant-pictures { justify-content: flex-start; }
.assistant-pictures :deep(.sent-picture) { flex: 0 1 100%; width: 100%; height: auto; min-height: 44px; }
.assistant-pictures :deep(.sent-thumbnail), .assistant-pictures :deep(.sent-thumbnail img) {
  width: 100%; height: auto;
}
.markdown :deep(.markdown-local-toggle),
.markdown :deep(.markdown-local-copy) {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--link);
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.markdown :deep(.markdown-local-path) {
  margin-inline-start: .35em;
  overflow-wrap: anywhere;
}

.markdown :deep(.markdown-local-copy) {
  margin-inline-start: .3em;
}

.markdown :deep(.mermaid-diagram) {
  min-width: 0;
  margin: .7em 0;
}

.markdown :deep(.mermaid-preview) {
  font-size: calc(1em - 2px);
  box-sizing: border-box;
  display: block;
  width: 100%;
  cursor: zoom-in;
  font-family: inherit;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fff;
}

.markdown :deep(.mermaid-preview > svg) {
  display: block;
  width: 100%;
  height: auto;
}

.markdown :deep(.mermaid-preview svg),
.markdown :deep(.mermaid-preview svg [font-size]) {
  font-size: inherit;
}

.markdown :deep(.mermaid-source > summary) {
  width: fit-content;
  margin-block: .3em;
  color: var(--muted);
  font-size: .9em;
  cursor: pointer;
}

.markdown :deep(.mermaid-source > summary::marker) {
  font-size: .8em;
}

.markdown :deep(.mermaid-error),
.markdown :deep(.mermaid-loading) {
  color: var(--muted);
}
</style>
