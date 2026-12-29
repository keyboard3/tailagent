<script lang="ts">
import { editor, languages } from 'monaco-editor/editor/editor.api.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import '@monaco-codicon.css'
import 'monaco-editor/editor/browser/widget/diffEditor/diffEditor.contribution.js'
import 'monaco-editor/editor/browser/coreCommands.js'
import 'monaco-editor/editor/contrib/find/browser/findController.js'
import 'monaco-editor/basic-languages/monaco.contribution.js'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
// JSON coloring only. No language server, schema downloads or remote resources.
languages.register({ id:'json', extensions:['.json','.jsonc'] })
languages.setMonarchTokensProvider('json', {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'key'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/\/\/.*/, 'comment']
    ]
  }
})
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
const props = defineProps<{ path:string; original:string; modified:string; split:boolean; fold:boolean }>()
const emit = defineEmits<{ failed:[] }>()
const container = ref<HTMLElement>()
let view: editor.IStandaloneDiffEditor | undefined
let original: editor.ITextModel | undefined
let modified: editor.ITextModel | undefined
const theme = () => document.documentElement.dataset.theme === 'dark' ? 'vs-dark' : 'vs'
const observer = new MutationObserver(() => editor.setTheme(theme()))
onMounted(() => {
  try {
    const path = props.path.toLowerCase()
    const lang = path.endsWith('.vue') ? 'html' : languages.getLanguages().find(l =>
      l.extensions?.some(ext => path.endsWith(ext)) || l.filenames?.some(name => path.split('/').pop() === name.toLowerCase()))?.id
    view = editor.createDiffEditor(container.value!, {
      theme:theme(), readOnly:true, originalEditable:false, domReadOnly:true,
      renderMarginRevertIcon:false, renderGutterMenu:false, contextmenu:false, links:false,
      automaticLayout:true, minimap:{ enabled:false }, scrollBeyondLastLine:false,
      renderSideBySide:props.split, useInlineViewWhenSpaceIsLimited:false,
      hideUnchangedRegions:{ enabled:props.fold }, ignoreTrimWhitespace:false,
      fontSize:13, lineHeight:21, lineNumbersMinChars:3, padding:{ top:10 },
      originalAriaLabel:'修改前', modifiedAriaLabel:'修改后'
    })
    original = editor.createModel(props.original, lang)
    modified = editor.createModel(props.modified, lang)
    view.setModel({ original, modified })
    view.revealFirstDiff()
    observer.observe(document.documentElement, { attributes:true, attributeFilter:['data-theme'] })
  } catch { emit('failed') }
})
watch([() => props.original, () => props.modified], ([before, after], [oldBefore, oldAfter]) => {
  if (!view || !original || !modified) return
  const state = view.saveViewState()
  if (before !== oldBefore) original.setValue(before)
  if (after !== oldAfter) modified.setValue(after)
  if (state) view.restoreViewState(state)
})
watch(() => [props.split, props.fold], () => {
  view?.updateOptions({ renderSideBySide:props.split, hideUnchangedRegions:{ enabled:props.fold } })
})
defineExpose({ jump:(direction:'next'|'previous') => view?.goToDiff(direction) })
onBeforeUnmount(() => {
  observer.disconnect()
  view?.dispose()
  original?.dispose()
  modified?.dispose()
})
</script>

<template><div ref="container" class="git-editor"></div></template>
<style scoped>
.git-editor { flex: 1; min-width: 0; min-height: 0; overflow: hidden; text-align: left; }
</style>
