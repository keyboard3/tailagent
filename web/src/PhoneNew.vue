<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUp, Check, ChevronDown, Folder, LoaderCircle, RefreshCw, Search, X } from 'lucide-vue-next'
import PhonePicker from './PhonePicker.vue'

type Project = { key: string; name: string; parent: string; source: string }
type Model = { id: string; displayName: string; efforts: string[] }
const props = defineProps<{
  api: (path: string, body?: Record<string, unknown>) => Promise<any>
  sources: string[]; models: Model[]; busy: boolean; previous: string
  restore: (key: string) => string
  store: (key: string, value: string) => void
  newId: () => string
}>()
const emit = defineEmits<{ open: [thread: string]; lock: [busy: boolean] }>()
const text = ref(props.restore('new-text'))
const pending = ref(props.restore('new-pending'))
const project = ref(props.sources.length && !pending.value ? '' : props.restore('new-project'))
const model = ref(props.restore('new-model'))
const effort = ref(props.restore('new-effort'))
const choices = ref<Project[]>([])
const sheet = ref<HTMLDialogElement>()
const search = ref('')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const locked = computed(() => props.busy || saving.value || !!pending.value)
const current = computed(() => choices.value.find(p => p.key === project.value))
const filtered = computed(() => choices.value.filter(p => (p.name + ' ' + p.parent).toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())))
let gone = false
let timer = 0, attempts = 0
watch(text, value => props.store('new-text', value), { flush: 'sync' })
watch(project, value => props.store('new-project', value), { flush: 'sync' })
watch(model, value => props.store('new-model', value), { flush: 'sync' })
watch(effort, value => props.store('new-effort', value), { flush: 'sync' })
function chooseModel(value: string) {
  const item = props.models.find(m => m.id === value)
  if (!item) return
  model.value = item.id
  if (!item.efforts.includes(effort.value)) effort.value = item.efforts.includes('medium') ? 'medium' : item.efforts[0]
}
async function load() {
  loading.value = true
  error.value = ''
  try {
    const result = await props.api('/projects')
    if (gone) return
    choices.value = result.projects
    if (props.sources.length && !pending.value) {
      props.store('new-project', '')
      const matches = choices.value.filter(p => props.sources.includes(p.source))
      project.value = matches.length === 1 ? matches[0].key : ''
      if (!project.value) {
        choices.value = matches.length ? matches : choices.value
        error.value = matches.length ? '这个项目有多个工作目录，请选择一个。' : '项目目录已变化，请重新选择。'
        if (!sheet.value?.open) sheet.value?.showModal()
      }
    } else if (!current.value && !pending.value) {
      project.value = choices.value.find(p => p.source === props.previous)?.key ??
        (choices.value.length === 1 ? choices.value[0].key : '')
    }
  } catch { error.value = '无法读取项目，请刷新重试。' }
  finally { loading.value = false }
}
function handle(result: any) {
  if (gone) return
  if (result?.state === 'accepted' && result.threadId) {
    text.value = ''
    props.store('new-pending', '')
    pending.value = ''
    emit('lock', false)
    emit('open', result.threadId)
  } else if (result?.state === 'rejected') {
    props.store('new-pending', '')
    pending.value = ''
    error.value = result.message || '首条消息未发送，草稿已保留。'
  } else if (attempts++ < 5) {
    timer = window.setTimeout(check, 1600)
  }
}
async function check() {
  window.clearTimeout(timer)
  if (!pending.value || gone || saving.value) return
  try { handle(await props.api('/creations/' + encodeURIComponent(pending.value))) }
  catch { handle(null) }
}
async function submit() {
  if (locked.value || !text.value.trim() || !current.value) return
  const key = props.newId()
  pending.value = key
  props.store('new-pending', key)
  error.value = ''
  attempts = 0
  saving.value = true
  emit('lock', true)
  try {
    const result = await props.api('/threads', { clientId: key, projectKey: project.value, text: text.value,
      ...(model.value ? { model: model.value, effort: effort.value } : {}) })
    handle(result)
  } catch { handle(null) }
  finally { saving.value = false; emit('lock', false) }
}
onMounted(() => { void load(); if (pending.value) void check() })
onBeforeUnmount(() => { gone = true; window.clearTimeout(timer) })
</script>

<template>
  <div class="new-work">
    <article v-if="pending && text" class="phone-message phone-message--user new-sending">
      <p class="phone-byline">你 · {{ saving ? '创建并发送中' : '待核对' }}</p>
      <div class="phone-user-bubble phone-echo">{{ text }}</div>
    </article>
    <div v-else class="new-intro">
      <img src="/mark.svg" width="42" height="42" alt="" />
      <h2>想做点什么？</h2>
      <button type="button" class="new-project" aria-label="选择项目" :disabled="loading || locked || !choices.length"
        @click="search = ''; sheet?.showModal()">
        <Folder :size="16" /><span>{{ loading ? '正在读取项目…' : current?.name || '选择项目' }}</span><ChevronDown :size="15" />
      </button>
      <p v-if="!loading && !choices.length">暂未找到当前账号使用过的项目。请先在电脑上打开项目并发送一条消息。</p>
      <p v-else-if="current">{{ current.parent }} / {{ current.name }}</p>
      <p v-else>先选择一个工作目录</p>
      <button v-if="!loading && !choices.length" class="phone-secondary" type="button" @click="load"><RefreshCw :size="15" />刷新项目</button>
    </div>
    <div class="phone-composer-region">
      <div class="phone-composer-wrap">
        <div v-if="!saving && (pending || error)" class="phone-notice" role="status">
          <p>{{ pending ? '正在核对首条消息，请勿重复发送。' : error }}</p>
          <button v-if="pending && !saving" type="button" class="phone-secondary" @click="check">核对结果</button>
        </div>
        <form class="phone-composer" @submit.prevent="submit">
          <textarea v-if="!pending" v-model="text" rows="3" maxlength="100000" aria-label="新会话草稿"
            :placeholder="current ? '给 Codex 发消息…' : '先写下想法，再选择项目…'"></textarea>
          <div class="phone-tools">
            <PhonePicker :models="models" :model="model" :effort="effort" :disabled="locked" @model="chooseModel" @effort="effort = $event" />
            <button class="phone-send" type="submit" aria-label="创建并发送" :disabled="locked || !current || !text.trim()">
              <LoaderCircle v-if="saving" class="phone-spin" :size="20" /><ArrowUp v-else :size="20" />
            </button>
          </div>
        </form>
      </div>
    </div>
    <dialog ref="sheet" class="project-sheet" aria-label="选择工作项目" @click.self="sheet?.close()">
      <div>
        <header><strong>选择项目</strong><button class="phone-icon" aria-label="关闭项目面板" @click="sheet?.close()"><X :size="19" /></button></header>
        <label v-if="choices.length > 5" class="phone-search"><Search :size="16" /><input v-model="search" type="search" placeholder="搜索项目" /></label>
        <div class="project-list">
          <button v-for="p in filtered" :key="p.key" type="button" :aria-pressed="p.key === project"
            @click="project = p.key; error = ''; sheet?.close()">
            <Folder :size="18"/><span>{{ p.name }}<small>{{ p.parent }} / {{ p.name }}</small></span><Check v-if="p.key === project" :size="18" />
          </button>
          <p v-if="!filtered.length">没有匹配的项目</p>
        </div>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.new-work { grid-row: 1 / -1; display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.new-sending { flex: 1; overflow: auto; padding: 22px 18px; }
.new-intro { flex: 1; min-height: 0; padding: 20px; overflow: auto; display: flex; align-items: center; justify-content: safe center; flex-direction: column; }
.new-intro h2 { font-size: 23px; margin: 17px 0 22px; letter-spacing: -.6px; }
.new-intro p,.project-list p { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; text-align: center; }
.new-project { display: flex; gap: 9px; align-items: center; background: var(--surface); border: 1px solid var(--line); color: var(--green); padding: 12px 15px; border-radius: 16px; max-width: 100%; font-size: 14px; }
.new-project span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-sheet { width: min(100%, 460px); max-width: 100%; max-height: 78dvh; margin: auto auto 0; padding: 0; background: var(--base); color: var(--ink); border: 0; border-radius: 24px 24px 0 0; box-shadow: var(--lift); }
.project-sheet::backdrop { background: #07161560; }
.project-sheet>div { padding: 10px 16px max(16px, env(safe-area-inset-bottom)); }
.project-sheet header, .project-list button { display: flex; align-items: center; gap: 12px; }
.project-sheet header { justify-content: space-between; padding-left: 8px; }
.project-list { margin-top: 10px; overflow: auto; max-height: 52dvh; }
.project-list button { width: 100%; padding: 13px; background: transparent; border: 0; font-size: 15px; text-align: left; border-radius: 14px; color: inherit; }
.project-list span { flex: 1; overflow-wrap: anywhere; }
.project-list small { display: block; font-size: 12px; color: var(--muted); margin-top: 4px; }
.project-list button[aria-pressed=true] { color: var(--green); background: var(--control-active); }
@media(min-width:701px){.project-sheet{margin:auto;border-radius:22px;}}
</style>
