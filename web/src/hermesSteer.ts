import {computed, ref, watch, type Ref} from 'vue'
import {localGet, localSet} from './platform'

type Session = {
  id:string; desktop?:boolean; running:boolean; channel?:string
  stop?:string; phase:string; runId?:string; steerId?:string
}
type Options = {
  current:Ref<Session|undefined>; epoch:Ref<string>; draft:Ref<string>; acting:Ref<boolean>
  prefix:string; base:string; direct:()=>boolean; blocked:()=>boolean; hasFiles:()=>boolean
  reading:()=>Promise<unknown>|undefined; gone:()=>boolean; refresh:()=>void
  api:(path:string,body:Record<string,unknown>)=>Promise<any>
}

export function useHermesSteer(o:Options){
  const notice=ref('')
  const submitting=ref(false)
  const consumed=ref('')
  const key=computed(()=>o.direct()&&o.current.value ? o.prefix+'steer-check:'+o.current.value.id : '')
  const uncertain=ref('')
  const warning=computed(()=>!!uncertain.value&&!submitting.value)
  watch([key,o.epoch],()=>{
    notice.value=''
    consumed.value=''
    uncertain.value=key.value?localGet(key.value):''
  },{immediate:true,flush:'sync'})
  watch(()=>o.current.value?.runId,run=>{if(run)notice.value=''})
  watch(o.draft,()=>{notice.value=''},{flush:'sync'})
  const target=computed(()=>{
    const v=o.current.value
    if(!key.value||!o.epoch.value||!v?.desktop||!v.running||!v.runId||!v.steerId||
       v.channel||v.stop==='unknown'||v.phase==='正在停止')return
    return {id:v.id,epoch:o.epoch.value,runId:v.runId,steerId:v.steerId}
  })
  const hint=computed(()=>{
    if(!target.value)return ''
    if(o.hasFiles())return '补充仅支持文字，请先移除附件。'
    if(o.draft.value.length>16384)return '补充内容最多 16384 个字符。'
    return ''
  })
  function ready(){
    return !!target.value && !o.gone() && !o.blocked() && !hint.value && !uncertain.value &&
      consumed.value!==target.value.steerId && !!o.draft.value.trim() && navigator.onLine!==false
  }
  const disabled=computed(()=>o.acting.value||!ready())
  function acknowledge(){
    if(!key.value||submitting.value)return
    if(localGet(key.value)===uncertain.value)localSet(key.value,'')
    uncertain.value=''
  }
  async function submit(){
    const request=target.value
    if(!request||disabled.value)return
    const text=o.draft.value
    const storage=key.value
    const here=()=>!o.gone()&&storage===key.value&&o.epoch.value===request.epoch
    const stillReady=()=>{
      if(here()&&target.value?.runId===request.runId&&target.value.steerId===request.steerId&&
         o.draft.value===text&&!document.hidden&&ready())return true
      if(here())notice.value='任务状态已变化，补充未发送。草稿已保留。'
      return false
    }
    o.acting.value=true
    submitting.value=true
    notice.value=''
    try{
      await o.reading()?.catch(()=>{})
      if(!stillReady())return
      if(!window.confirm('补充当前任务？\nHermes 可能改变执行方向、暂停自动目标并取消待执行的目标唤醒，也可能在后续轮次处理。本次不应用下轮预选。语音聊天开启时，单独的停止词可能结束语音聊天。\n\n'+text))return
      if(!stillReady())return
      // Persist only a warning marker. A reload cannot establish delivery.
      uncertain.value=localGet(storage)
      if(uncertain.value)return
      uncertain.value=request.runId
      localSet(storage,request.runId)
      consumed.value=request.steerId
      let status:unknown
      try{
        const result=await o.api(o.base+'/'+request.id,{
          action:'steer',epoch:request.epoch,runId:request.runId,steerId:request.steerId,text
        })
        status=result?.steerStatus
      }catch{ /* A transport failure does not prove that delivery failed. */ }
      if(!here())return
      if(status!=='accepted'&&status!=='busy'&&status!=='stale'&&status!=='rejected'&&status!=='voice_stopped')return
      if(localGet(storage)===request.runId)localSet(storage,'')
      uncertain.value=''
      if(status==='accepted'){
        // A different tab may already have saved another draft for this session.
        if(o.draft.value===text)o.draft.value=''
        const draftKey=o.prefix+'draft:'+request.id
        if(localGet(draftKey)===text)localSet(draftKey,'')
        notice.value='Hermes 已接收补充，可能在后续轮次处理。'
      }else{
        consumed.value=''
        const reason={
          busy:'连接正忙，补充未发送。',
          stale:'任务状态已变化，补充未发送。',
          rejected:'Hermes 未接收补充。',
          voice_stopped:'Hermes 已结束语音聊天，未向任务发送补充。'
        }
        notice.value=reason[status]+'草稿已保留。'
      }
    }finally{
      submitting.value=false
      o.acting.value=false
      if(!o.gone())o.refresh()
    }
  }
  return {target,hint,notice,warning,disabled,submitting,submit,acknowledge}
}
