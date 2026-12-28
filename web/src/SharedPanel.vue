<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowUp, Check, X } from 'lucide-vue-next'
import type { Thread } from './thread'
type Model = { id:string; displayName:string; efforts:string[] }
type Current = { model:string; effort:string; access:string; approval:string; version:string }
type Project = { key:string; name:string; parent:string; temporary?:boolean }
const props = defineProps<{ request:<T>(url:string, options?:RequestInit)=>Promise<T>; explain:(v:string)=>string }>()
const emit = defineEmits<{ created:[t:Thread]; changed:[id:string] }>()
const panel = ref<HTMLDialogElement>()
const target = ref(''), turnId = ref(''), loading = ref(false), busy = ref(false), error = ref('')
const models = ref<Model[]>([]), projects = ref<Project[]>([]), current = ref<Current>()
const model = ref(''), effort = ref(''), access = ref(''), approval = ref(''), confirmed = ref(false)
const projectKey = ref(''), text = ref('')
const efforts = computed(() => models.value.find(m => m.id === model.value)?.efforts ?? [])
const modelChanged = computed(() => model.value && (model.value !== current.value?.model || effort.value !== current.value?.effort))
const ready = computed(() => !loading.value && !busy.value && (!model.value || efforts.value.includes(effort.value)) &&
  (access.value !== 'danger-full-access' || confirmed.value) &&
  (target.value ? current.value && (modelChanged.value || access.value || approval.value) : projectKey.value && text.value.trim()))
watch(access, () => confirmed.value = false)
function post<T>(path:string, body:object) {
  return props.request<T>('/api/shared/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Mobile-Request':'1'},
    signal:AbortSignal.timeout(40000),body:JSON.stringify(body)})
}
function selectModel(){
  effort.value = efforts.value.includes(current.value?.effort || '') ? current.value!.effort :
    efforts.value.includes('medium') ? 'medium' : efforts.value[0] || ''
}
async function open(id='', turn=''){
  if (loading.value || busy.value) return
  target.value=id; turnId.value=turn
  loading.value=true; error.value=''; current.value=undefined
  model.value=effort.value=access.value=approval.value=projectKey.value=''
  projects.value=[]; models.value=[]; confirmed.value=false
  panel.value?.showModal()
  try {
    const data=await post<{projects?:Project[];models:Model[];current?:Current}>(id || 'options',id ? {action:'settings',turnId:turn} : {})
    models.value=data.models; current.value=data.current
    projects.value=data.projects ?? []
    projectKey.value=projects.value[0]?.key || ''
    if (data.current && data.models.some(m=>m.id===data.current?.model && m.efforts.includes(data.current.effort))) {
      model.value=data.current.model; effort.value=data.current.effort
    }
  } catch(e){error.value=e instanceof Error ? e.message : '读取失败，请重试。'}
  finally { loading.value=false }
}
async function submit(){
  if (!ready.value) return
  busy.value=true;error.value=''
  const options = {
    ...(modelChanged.value ? {model:model.value,effort:effort.value} : {}),
    ...(access.value ? {access:access.value,confirmFull:confirmed.value} : {}),
    ...(approval.value ? {approval:approval.value} : {})
  }
  try {
    if(target.value){
      if(!Object.keys(options).length){panel.value?.close();return}
      await post(target.value,{...options,action:'update',turnId:turnId.value,version:current.value?.version})
      emit('changed',target.value)
    } else {
      const result=await post<{thread:Thread}>('create',{...options,text:text.value,projectKey:projectKey.value,clientId:crypto.randomUUID()})
      text.value='';emit('created',result.thread)
    }
    panel.value?.close()
  } catch(e){error.value=(e instanceof Error ? e.message : '未确认结果。')+' 请先核对会话再重试。'}
  finally {busy.value=false}
}
const accessNames:Record<string,string>={'read-only':'只读','workspace-write':'工作区写入','danger-full-access':'完全访问',custom:'自定义'}
const policyNames:Record<string,string>={'untrusted':'非受信命令需审批','on-request':'按需审批',never:'不请求审批',custom:'自定义'}
defineExpose({open})
</script>
<template>
  <dialog ref="panel" class="shared-panel" @cancel="busy && $event.preventDefault()" aria-labelledby="shared-title">
    <form @submit.prevent="submit">
      <header><h2 id="shared-title">{{ target ? '共享会话设置' : '新建共享会话' }}</h2>
        <button type="button" aria-label="关闭" class="icon-button" :disabled="busy" @click="panel?.close()"><X :size="18"/></button>
      </header>
      <p v-if="loading">正在读取桌面设置…</p>
      <template v-else-if="current || projects.length">
        <label v-if="!target">项目
          <select v-model="projectKey">
            <option v-for="project in projects" :key="project.key" :value="project.key">{{ project.name }}{{ project.parent ? ' · '+project.parent : '' }}</option>
          </select>
        </label>
        <div class="shared-grid">
          <label>模型<select v-model="model" @change="selectModel">
            <option value="">{{ current ? '沿用当前模型 · '+current.model : '桌面默认' }}</option>
            <option v-for="m in models" :key="m.id" :value="m.id">{{ m.displayName }}</option>
          </select></label>
          <label>思考强度<select v-model="effort" :disabled="!model">
            <option v-if="!model" value="">{{ current?.effort ? explain(current.effort) : '默认' }}</option>
            <option v-for="e in efforts" :key="e" :value="e">{{ explain(e) }}</option>
          </select></label>
        </div>
        <div class="shared-grid">
          <label>执行权限<select v-model="access">
            <option value="">{{ current ? '沿用 · '+accessNames[current.access] : '桌面默认' }}</option>
            <option value="read-only">只读</option><option value="workspace-write">工作区写入</option><option value="danger-full-access">完全访问</option>
          </select></label>
          <label>审批策略<select v-model="approval">
            <option value="">{{ current ? '沿用 · '+policyNames[current.approval] : '桌面默认' }}</option>
            <option value="on-request">按需审批</option><option value="untrusted">非受信命令需审批</option><option value="never">不请求审批</option>
          </select></label>
        </div>
        <label v-if="access==='danger-full-access'" class="warning"><input v-model="confirmed" type="checkbox">我确认允许该会话完全访问电脑文件和网络。</label>
        <p v-else-if="access">此预设限制网络访问。操作系统授权仍需单独确认。</p>
        <p v-if="target">修改会同步到桌面，从下一轮开始使用。未更改的设置保持原样。</p>
        <label v-else>首条消息<textarea v-model="text" rows="4" maxlength="16000" placeholder="想让 Codex 做什么？"></textarea></label>
      </template>
      <p v-if="error" role="alert">{{error}}</p>
      <button type="submit" class="primary" :disabled="!ready"><Check v-if="target" :size="17"/><ArrowUp v-else :size="17"/>{{ busy ? '正在确认…' : target ? '保存设置' : '创建并发送' }}</button>
    </form>
  </dialog>
</template>
<style scoped>
.shared-panel{width:min(460px,94vw);max-height:88dvh;padding:0;border:1px solid var(--line);border-radius:18px;background:var(--surface);color:var(--ink);box-shadow:0 16px 60px #0002}
.shared-panel::backdrop{background:#0005}
form{display:grid;gap:16px;padding:20px}
header,.primary{display:flex;align-items:center;justify-content:space-between}
h2,p{margin:0}h2{font-size:18px}p,label{color:var(--muted);font-size:13px;line-height:1.55}
.shared-grid{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:10px}
label{display:grid;gap:6px;min-width:0}
select,textarea{font:inherit;font-size:15px;min-width:0;width:100%;color:var(--ink);padding:10px;background:var(--control);border:1px solid var(--line);border-radius:10px}
.primary{justify-content:center;gap:6px;background:var(--ink);color:var(--surface);border:0;border-radius:12px;min-height:44px}
.warning,[role=alert]{color:var(--danger,#be5029)}.warning{display:flex;align-items:center}
@media(max-width:410px){.shared-grid{grid-template-columns:1fr}form{gap:12px;padding:16px}}
</style>
