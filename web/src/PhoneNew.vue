<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUp, Check, ChevronDown, Folder, LoaderCircle, RefreshCw, Search, ShieldCheck, ListChecks, X } from 'lucide-vue-next'
import PhonePicker from './PhonePicker.vue'
import { composerKeys } from './composer'
import OwnerAttachments from './OwnerAttachments.vue'
import type { OwnerAttachmentDraft } from './useOwnerAttachments'
import { ArrowLeft, FolderPlus, FolderOpen, MessageCircle, ChevronRight } from 'lucide-vue-next'

type Project = { groupKey?: string; key: string; name: string; parent: string; source: string; temporary?: boolean }
type FolderChoice = { key:string; name:string; root:boolean }
type Model = { id: string; displayName: string; efforts: string[] }
const props = defineProps<{
  notice?: string
  api: (path: string, body?: Record<string, unknown>) => Promise<any>
  groupKey?: string
  sources: string[]; models: Model[]; busy: boolean; previous: string
  restore: (key: string) => string
  store: (key: string, value: string) => void
  newId: () => string
  direct: boolean
  shared?: boolean
  canChooseAccess?: boolean
  modelsLoading: boolean
  attachments: OwnerAttachmentDraft
}>()
const emit = defineEmits<{ open: [thread: string, message: string] }>()
const text = ref(props.restore('new-text'))
const pending = ref(props.restore('new-pending'))
const useDefaultPermissions = ref(false)
const access = ref(props.shared ? 'danger-full-access' : '')
const approval=ref('')
const confirmFull = ref(!!props.shared)
const fullAccess = computed(() => props.direct && props.canChooseAccess && !!current.value && !useDefaultPermissions.value)
const reviewSupported = ref(false)
const needsReview = ref(false)
const sendKeys = composerKeys()
const pendingFiles = ref(props.restore('new-pending-files'))
const project = ref((props.groupKey || props.sources.length) && !pending.value ? '' : props.restore('new-project'))
const model = ref(props.restore('new-model'))
const effort = ref(props.restore('new-effort'))
const choices = ref<Project[]>([])
const temporary = ref<Project>()
const manage = ref(false)
const mode = ref<'add'|'create'>()
const folders = ref<FolderChoice[]>([])
const trail = ref<FolderChoice[]>([])
const here = computed(() => trail.value.at(-1))
const folderName = ref('')
const projectError = ref('')
const working = ref(false)
const limited = ref(false)
function choose(p:Project) {
  project.value = p.key
  error.value = ''
  sheet.value?.close()
}
function reset() {
  mode.value = undefined
  projectError.value = search.value = folderName.value = ''
  trail.value = []
  folders.value = []
}
async function browse(action:'add'|'create', path:FolderChoice[] = []) {
  if (working.value) return
  working.value = true
  projectError.value = ''
  try {
    const result = await props.api('/projects',{action:'browse',key:path.at(-1)?.key})
    mode.value = action
    trail.value = path
    folders.value = result.folders
    limited.value = !!result.limited
    search.value = ''
  } catch(e) { projectError.value = e instanceof Error ? e.message : '无法读取目录' }
  finally { working.value = false }
}
async function register() {
  if (working.value || !mode.value || !here.value) return
  working.value = true
  projectError.value = ''
  try {
    const {project:p} = await props.api('/projects',{action:mode.value,key:here.value.key,...(mode.value==='create'?{name:folderName.value.trim()}:{})})
    choices.value = [p,...choices.value.filter(row => row.key !== p.key)]
    choose(p)
  } catch(e) { projectError.value = e instanceof Error ? e.message : '未能添加项目，请刷新列表' }
  finally { working.value = false }
}
const options=ref<HTMLDialogElement>()
const sheet = ref<HTMLDialogElement>()
const search = ref('')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const locked = computed(() => props.busy || saving.value || !!pending.value)
const hasContent = computed(() => !!text.value.trim() || props.attachments.state.items.length > 0)
const preview = computed(() => [text.value, pendingFiles.value].filter(Boolean).join('\n'))
const current = computed(() => temporary.value?.key === project.value ? temporary.value : choices.value.find(p => p.key === project.value))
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
  if (!item.efforts.includes(effort.value)) effort.value = item.efforts.includes('low') ? 'low' : item.efforts[0]
}
watch([() => props.models, () => props.modelsLoading, pending], ([catalog, loadingModels, key]) => {
  if (key || loadingModels) return
  if(props.shared&&!model.value)return
  const saved = catalog.find(m => m.id === model.value && m.efforts.length)
  if (saved) return chooseModel(saved.id)
  if(props.shared){
    model.value=effort.value=''
    return
  }
  const preferred = catalog.find(m => m.id === 'gpt-6.3-astra' && m.efforts.includes('low'))
    ?? catalog.find(m => m.id === 'gpt-6.3' && m.efforts.includes('low'))
  model.value = preferred?.id ?? ''
  effort.value = preferred ? 'low' : ''
}, { immediate: true })
async function load() {
  loading.value = true
  error.value = ''
  try {
    const result = await props.api('/projects')
    if (gone) return
    choices.value = result.projects
    reviewSupported.value = result.reviewSupported === true
    manage.value = !!result.manage
    temporary.value = result.temporary
    if ((props.groupKey || props.sources.length) && !pending.value) {
      props.store('new-project', '')
      const direct = props.groupKey ? choices.value.filter(p => p.groupKey === props.groupKey) : []
      const matches = direct.length ? direct : choices.value.filter(p => props.sources.includes(p.source))
      project.value = matches.length === 1 ? matches[0].key : ''
      if (!project.value) {
        choices.value = matches.length ? matches : choices.value
        error.value = matches.length ? '这个项目有多个工作目录，请选择一个。' : '项目目录不可用或已变化，请重新选择。'
        if (!sheet.value?.open) sheet.value?.showModal()
      }
    } else if (!current.value && !pending.value) {
      project.value = choices.value.find(p => p.source && p.source === props.previous)?.key ??
        (choices.value.length === 1 ? choices.value[0].key : temporary.value?.key ?? '')
    }
  } catch { error.value = '无法读取项目，请刷新重试。' }
  finally { loading.value = false }
}
function handle(result: any) {
  if (gone) return
  if (result?.state === 'accepted' && result.threadId) {
    const message = preview.value
    text.value = ''
    props.attachments.clear()
    props.store('new-pending-files', '')
    props.store('new-pending', '')
    pending.value = ''
    emit('open', result.threadId, message)
  } else if (result?.state === 'rejected') {
    props.store('new-pending-files', '')
    props.store('new-pending', '')
    pending.value = ''
    error.value = pendingFiles.value && !props.attachments.state.items.length
      ? '首条消息未发送。请重新选择附件：' + pendingFiles.value
      : result.message || '首条消息未发送，草稿已保留。'
  } else if (attempts++ < 5) {
    timer = window.setTimeout(check, 1600)
  }
}
function recoverDraft() {
  if (!props.shared || saving.value || !pending.value) return
  if (!window.confirm('原请求仍可能送达。请先在电脑上核对会话列表。恢复草稿不会自动发送，重新发送可能产生重复会话。')) return
  window.clearTimeout(timer)
  handle({state:'rejected',message:'已恢复草稿。请先核对原请求的结果。'})
}
async function check() {
  window.clearTimeout(timer)
  if (!pending.value || gone || saving.value) return
  const key = pending.value
  try {
    const result = await props.api('/creations/' + encodeURIComponent(key))
    if (pending.value === key) handle(result)
  } catch {
    if (pending.value === key) handle(null)
  }
}
async function submit() {
  if (access.value==='danger-full-access'&&!confirmFull.value)return
  if (locked.value || props.modelsLoading || !hasContent.value || props.attachments.state.preparing || !current.value) return
  const key = props.newId()
  pending.value = key
  pendingFiles.value = props.attachments.state.items.map(item => item.file.name).join('\n')
  props.store('new-pending-files', pendingFiles.value)
  props.store('new-pending', key)
  error.value = ''
  attempts = 0
  saving.value = true
  try {
    const result = await props.api('/threads', { clientId: key, projectKey: project.value, text: text.value,
      ...(access.value ? {access:access.value,confirmFull:confirmFull.value} : {}),
      ...(approval.value ? {approval:approval.value} : {}),
      ...(!props.shared && reviewSupported.value && needsReview.value ? { review: true } : {}),
      ...(props.direct && props.canChooseAccess && fullAccess.value ? { accessMode: 'full' } : {}),
      ...(props.attachments.state.items.length ? { files: props.attachments.state.items.map(item => item.file) } : {}),
      ...(model.value ? { model: model.value, effort: effort.value } : {}) })
    handle(result)
  } catch { handle(null) }
  finally { saving.value = false }
}
onMounted(() => { void load(); if (pending.value) void check() })
onBeforeUnmount(() => { gone = true; window.clearTimeout(timer) })
defineExpose({canReload:()=>!useDefaultPermissions.value&&!working.value&&!loading.value&&!locked.value&&!sheet.value?.open&&
  props.restore('new-text')===text.value&&props.restore('new-project')===project.value&&
  props.restore('new-model')===model.value&&props.restore('new-effort')===effort.value})
</script>

<template>
  <div class="new-work">
    <div v-if="pending" class="new-sending phone-transcript">
      <article class="phone-message phone-message--user phone-local" aria-label="你的消息">
        <div v-if="preview" class="phone-user-bubble phone-echo">{{ preview }}</div>
        <span class="phone-byline" role="status">{{ saving ? '正在发送…' : '尚未确认送达' }}</span>
      </article>
    </div>
    <div v-else class="new-intro">
      <img src="/mark.svg" width="42" height="42" alt="" />
      <h2>新建会话</h2>
      <p v-if="notice" role="status">{{ notice }}</p>
      <button type="button" class="new-project" aria-label="选择项目" :disabled="loading || locked || (!choices.length && !manage && !temporary)"
        @click="reset(); sheet?.showModal()">
        <Folder :size="16" /><span>{{ loading ? '正在读取项目…' : current?.name || '选择项目' }}</span><ChevronDown :size="15" />
      </button>
      <p v-if="current?.temporary">不关联项目，聊天记录仍会保留。</p>
      <p v-else-if="!loading && !choices.length && !manage">当前执行端尚无可用项目，请在电脑上添加项目或更新执行端。</p>
      <p v-else-if="current">{{ current.parent }} / {{ current.name }}</p>
      <p v-else-if="!loading">请选择工作目录</p>
      <button v-if="!loading && !choices.length" class="phone-secondary" type="button" @click="load"><RefreshCw :size="15" />刷新项目</button>
    </div>
    <div class="phone-composer-region">
      <div class="phone-composer-wrap">
        <div v-if="!saving && (pending || error)" class="phone-notice" role="status">
          <p>{{ pending ? '首条消息结果待确认。' : error }}</p>
          <button v-if="pending && !saving" type="button" class="phone-secondary" @click="check">核对结果</button>
          <button v-if="shared && pending && !saving" type="button" class="phone-secondary" @click="recoverDraft">已手动核对，恢复草稿</button>
        </div>
        <form class="phone-composer" @submit.prevent="submit">
          <label v-if="!shared&&reviewSupported" class="phone-review-option">
            <input v-model="needsReview" type="checkbox" :disabled="locked" />完成后验收
          </label>
          <OwnerAttachments :direct="direct" :draft="attachments" thread-id="" :disabled="locked">
            <textarea v-if="pending" rows="3" readonly aria-label="新会话草稿" placeholder="给 Codex 发消息…"></textarea>
            <textarea v-else v-model="text" v-on="sendKeys" rows="3" maxlength="100000" aria-label="新会话草稿"
              :placeholder="current ? '给 Codex 发消息…' : '先写下想法，再选择项目…'"></textarea>
          </OwnerAttachments>
          <div class="phone-tools">
            <button type="button" class="new-options" :disabled="locked" aria-label="会话设置" @click="options?.showModal()">
              <span>{{ model || '默认模型' }}{{ effort ? ' · '+effort : '' }}</span>
              <span v-if="shared">{{ access==='danger-full-access'?'完全访问':access==='read-only'?'只读':access?'工作区写入':'默认权限' }}</span>
              <ChevronDown :size="15"/>
            </button>
            <button class="phone-send" type="submit" aria-label="创建并发送"
              :disabled="(access==='danger-full-access'&&!confirmFull) || locked || modelsLoading || !current || !hasContent || attachments.state.preparing">
              <LoaderCircle v-if="saving" class="phone-spin" :size="20" /><ArrowUp v-else :size="20" />
            </button>
          </div>
        </form>
      </div>
    </div>
    <dialog ref="options" class="project-sheet options" aria-label="会话设置" @click.self="options?.close()">
      <div>
        <header><strong>会话设置</strong><button type="button" class="phone-icon" aria-label="关闭会话设置" @click="options?.close()"><X :size="19"/></button></header>
        <div class="session-settings">
          <PhonePicker settings-rows :models="models" :model="model" :effort="effort" :disabled="locked"
            :show-access="direct && canChooseAccess && !!current" :full-access="fullAccess"
            @model="chooseModel" @effort="effort = $event" @access="useDefaultPermissions = !$event" />
          <template v-if="shared">
            <label class="setting-row"><ShieldCheck :size="16" />执行权限<select aria-label="执行权限" v-model="access" :disabled="locked" @change="confirmFull=false">
              <option value="">桌面默认</option><option value="read-only">只读</option>
              <option value="workspace-write">工作区写入</option><option value="danger-full-access">完全访问</option>
            </select><ChevronDown :size="13" /></label>
            <label class="setting-row"><ListChecks :size="16" />审批策略<select aria-label="审批策略" v-model="approval" :disabled="locked">
              <option value="">桌面默认</option><option value="on-request">按需审批</option>
              <option value="untrusted">非受信命令需审批</option><option value="never">不请求审批</option>
            </select><ChevronDown :size="13" /></label>
            <label v-if="access==='danger-full-access'" class="access-confirm"><input v-model="confirmFull" :disabled="locked" type="checkbox">允许此会话完全访问电脑文件和网络</label>
          </template>
        </div>
        <p v-if="modelsLoading" role="status">正在读取可用模型…</p>
        <p v-if="fullAccess" class="access-risk" role="status">本次会话可访问电脑上的文件和网络，执行命令无需逐次确认。仅对可信任务开启。</p>
        <button type="button" class="confirm" @click="options?.close()">完成</button>
      </div>
    </dialog>
    <dialog ref="sheet" class="project-sheet" aria-label="选择工作项目" @cancel="working && $event.preventDefault()" @click.self="!working && sheet?.close()">
      <div>
        <header>
          <button v-if="mode" class="phone-icon" aria-label="上一级" :disabled="working" @click="trail.length ? browse(mode,trail.slice(0,-1)) : reset()"><ArrowLeft :size="18"/></button>
          <strong>{{ mode==='add'?'添加已有项目':mode==='create'?'创建新项目':'选择项目' }}</strong>
          <LoaderCircle v-if="working" class="phone-spin" :size="16"/>
          <button class="phone-icon" aria-label="关闭项目面板" :disabled="working" @click="sheet?.close()"><X :size="19" /></button>
        </header>
        <p v-if="projectError" role="alert">{{ projectError }}</p>
        <template v-if="mode">
          <p class="crumb">{{ trail.map(x=>x.name).join(' / ') || '选择电脑上的目录' }}</p>
          <form v-if="here" @submit.prevent="register">
            <label v-if="mode==='create'" class="phone-search"><FolderPlus :size="16"/><input v-model="folderName" aria-label="项目名称" maxlength="120" placeholder="输入新项目名称" /></label>
            <button v-if="mode==='create'||!here.root" class="confirm" :disabled="working||(mode==='create'&&!folderName.trim())">{{ mode==='create'?'在这里创建并选用':'将此文件夹添加为项目' }}</button>
          </form>
          <div class="project-list">
            <button v-for="dir in folders" :key="dir.key" :disabled="working" @click="browse(mode,[...trail,dir])"><Folder :size="18"/><span>{{dir.name}}</span><ChevronRight :size="16"/></button>
            <p v-if="!folders.length">{{ here?'没有更多子目录':'没有可浏览的开发目录，请在电脑上配置 TAILAGENT_PROJECT_ROOTS。' }}</p>
            <p v-if="limited">只显示前 500 个目录。</p>
          </div>
        </template>
        <template v-else>
        <div v-if="manage" class="project-list actions">
          <button :disabled="working" @click="browse('add')"><FolderOpen :size="18"/>添加已有项目</button>
          <button :disabled="working" @click="browse('create')"><FolderPlus :size="18"/>创建新项目</button>
          <button v-if="temporary" :disabled="working" @click="choose(temporary)"><MessageCircle :size="18"/><span>临时会话<small>不关联项目，保留聊天记录</small></span></button>
        </div>
        <p v-if="choices.length" class="crumb">最近使用和已添加的项目</p>
        <label v-if="choices.length > 5" class="phone-search"><Search :size="16" /><input v-model="search" type="search" placeholder="搜索项目" /></label>
        <div class="project-list">
          <button v-for="p in filtered" :key="p.key" type="button" :aria-pressed="p.key === project"
            :disabled="working" @click="choose(p)">
            <Folder :size="18"/><span>{{ p.name }}<small>{{ p.parent }} / {{ p.name }}</small></span><Check v-if="p.key === project" :size="18" />
          </button>
          <p v-if="!filtered.length && search">没有匹配的项目</p>
        </div>
        </template>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.new-work { grid-row: 1 / -1; display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.new-sending { flex: 1; overflow: auto; }
.new-intro { flex: 1; min-height: 0; padding: 20px; overflow: auto; display: flex; align-items: center; justify-content: safe center; flex-direction: column; }
.session-settings { flex: none; width: min(100%, 328px); margin-top: 8px; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; overflow: hidden; }
.new-work .phone-tools { justify-content: space-between; }
.new-options { display:flex; align-items:center; gap:6px; min-width:0; min-height:40px; background:none; border:0; color:var(--muted); font-size:13px; padding:0 4px; }
.new-options span:first-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.new-options span+span,.new-options svg { flex:none; }
.options>div { overflow:auto; }
.options .session-settings { width:100%; box-sizing:border-box; }
.options .confirm { flex:none; }
.options p.access-risk { max-width:340px; color:var(--danger,#b54e20); line-height:1.55; }
.new-intro h2 { font-size: 21px; margin: 10px 0 16px; letter-spacing: -.4px; }
.new-intro > p { margin: 6px 0 10px; }
.setting-row, .access-confirm { display: flex; align-items: center; gap: 8px; min-height: 46px; padding: 0 14px; font-size: 13px; color: var(--muted); border-top: 1px solid var(--line); }
.setting-row { position: relative; white-space: nowrap; }
.setting-row select { appearance: none; flex: 1; min-width: 0; min-height: 44px; padding: 0 21px 0 0; border: 0; background: transparent; color: var(--green); font: inherit; font-weight: 550; text-align: right; text-align-last: right; text-overflow: ellipsis; }
.setting-row select option { color: var(--ink); background: var(--base); }
.setting-row svg:last-child { position: absolute; right: 14px; pointer-events: none; }
.access-confirm { font-size: 12px; line-height: 1.5; color: var(--ink); }
.access-confirm input { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--green); }
.new-intro p,.project-list p { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; text-align: center; }
.new-project { display: flex; gap: 9px; align-items: center; background: var(--surface); border: 1px solid var(--line); color: var(--green); padding: 12px 15px; border-radius: 16px; max-width: 100%; font-size: 14px; }
.new-project span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-sheet { width: min(100%, 460px); max-width: 100%; max-height: 78dvh; margin: auto auto 0; padding: 0; background: var(--base); color: var(--ink); border: 0; border-radius: 24px 24px 0 0; box-shadow: var(--lift); }
.project-sheet::backdrop { background: #07161560; }
.project-sheet>div { padding: 10px 16px max(16px, env(safe-area-inset-bottom)); }
.project-sheet header, .project-list button { display: flex; align-items: center; gap: 12px; }
.project-sheet header { justify-content: space-between; padding-left: 8px; }
.project-list { margin-top: 10px; overflow: auto; max-height: 52dvh; }
.project-sheet>div { display:flex; flex-direction:column; max-height:77dvh; box-sizing:border-box; }
.project-sheet header,.actions,.project-sheet form,.project-sheet label { flex-shrink:0 }
.actions { background:var(--raised);border-radius:16px;max-height:none }
.actions svg,.project-sheet header strong {color:var(--green)}
.project-sheet header strong {flex:1}
.crumb,.project-sheet [role=alert] {margin:14px 10px 3px;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.project-sheet [role=alert]{color:var(--danger,#bb4747)}
.confirm {border:0;padding:12px;margin-top:10px;color:var(--green);background:var(--control-active);width:100%;border-radius:14px;font-size:14px;font-weight:550}
.project-sheet button:disabled {opacity:.55}
.project-list button { width: 100%; padding: 13px; background: transparent; border: 0; font-size: 15px; text-align: left; border-radius: 14px; color: inherit; }
.project-list span { flex: 1; overflow-wrap: anywhere; }
.project-list small { display: block; font-size: 12px; color: var(--muted); margin-top: 4px; }
.project-list button[aria-pressed=true] { color: var(--green); background: var(--control-active); }
@media(min-width:701px){.project-sheet{margin:auto;border-radius:22px;}}
</style>
