<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import WaitingNotice from './WaitingNotice.vue'
import type { Notice } from './notificationLink'
const list = ref<HTMLElement>()
let located = false
type Question = { id:string;question:string;isOther:boolean;options?:{label:string;description:string}[] }
type Pending = { key:string;title:string;detail?:string;questions?:Question[];kind?:string;canAccept?:boolean;desktopOnly?:boolean;elicitation?:boolean;cancelOnly?:boolean }
const props=defineProps<{waitingStatus?:string;notice?: Notice & {fallback:()=>void};thread:string;turn:string;keys:string[];request:<T>(url:string,options?:RequestInit)=>Promise<T>}>()
const emit=defineEmits<{refresh:[]}>()
const requests=ref<Pending[]>([]),answers=ref<Record<string,string>>(Object.create(null))
const busy=ref(false),problem=ref('')
function post<T>(data:object){
  return props.request<T>('/api/shared/'+props.thread,{method:'POST',headers:{'Content-Type':'application/json','X-Mobile-Request':'1'},
    body:JSON.stringify({turnId:props.turn,...data}),signal:AbortSignal.timeout(15000)})
}
async function load(){
  problem.value=''
  try{requests.value=(await post<{requests:Pending[]}>({action:'pending'})).requests}
  catch(e){problem.value=e instanceof Error?e.message:'暂时无法读取审批。'}
  const target = props.notice
  if (!located && target && 'digest' in target && !target.digest) {
    located = true
    await nextTick()
    if (!list.value) return
    const index = requests.value.findIndex(r => !!r.questions?.length === (target.kind === 'waitingAnswer'))
    const card = list.value.querySelectorAll('article')[index]
    if (!card) return target.fallback()
    card.focus({preventScroll:true})
    card.scrollIntoView({block:'nearest'})
  }
}
watch(()=>props.keys.join(','),load,{immediate:true})
async function answer(item:Pending,accept?:boolean,cancel=false){
  if(busy.value || !props.keys.includes(item.key))return
  busy.value=true;problem.value=''
  try{
    const values=Object.fromEntries((item.questions??[]).map(q=>[q.id,answers.value[item.key+q.id]]))
    const mcpAction=item.elicitation ? cancel ? 'cancel' : accept ? 'accept' : 'decline' : undefined
    await post({action:'answer',key:item.key,accept,answers:values,mcpAction})
    requests.value=requests.value.filter(r=>r.key!==item.key)
  }catch(e){problem.value=e instanceof Error?e.message:'请在桌面核对审批状态。'}
  finally{busy.value=false;emit('refresh')}
}
</script>
<template>
  <section ref="list" class="shared-requests" aria-live="polite">
    <WaitingNotice :status="waitingStatus" :busy="busy" :approval="requests.some(r=>!r.questions && r.kind!=='question')"
      :question="requests.some(r=>r.questions?.length || r.kind==='question')" @refresh="load();emit('refresh')" />
    <article tabindex="-1" v-for="r in requests" :key="r.key">
      <strong>{{r.title}}</strong>
      <pre v-if="r.detail">{{r.detail}}</pre>
      <template v-if="r.questions">
        <label v-for="q in r.questions" :key="q.id">{{q.question}}
          <select v-if="q.options?.length" v-model="answers[r.key+q.id]">
            <option v-for="o in q.options" :key="o.label" :value="o.label">{{o.label}} {{o.description}}</option>
          </select>
          <input v-if="!q.options?.length || q.isOther" v-model="answers[r.key+q.id]" placeholder="输入回答">
        </label>
        <button :disabled="busy" type="button" @click="answer(r)">提交回答</button>
      </template>
      <div v-else-if="!r.desktopOnly">
        <button v-if="r.elicitation" :disabled="busy" type="button" @click="answer(r,false,true)">取消</button>
        <button v-if="!r.elicitation || !r.cancelOnly" :disabled="busy" type="button" @click="answer(r,false)">{{ r.cancelOnly ? '取消执行' : '拒绝' }}</button>
        <button v-if="r.canAccept" :disabled="busy" type="button" @click="answer(r,true)">允许本次</button>
      </div>
    </article>
    <span v-if="problem" role="alert">{{problem}} <button type="button" @click="load">重新核对</button></span>
  </section>
</template>
<style scoped>
.shared-requests{max-height:32dvh;overflow:auto;font-size:14px;overflow-wrap:anywhere}
article{padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--control);margin:6px 0}
pre{white-space:pre-wrap;font-size:13px;user-select:text;direction:ltr;unicode-bidi:plaintext}
label,input,select{display:block;width:100%;margin:8px 0}
button,input,select{padding:8px 12px;border-radius:9px;background:var(--surface);border:1px solid var(--line);color:inherit;margin-right:8px}
button:last-child{color:var(--green);font-weight:600}
</style>
