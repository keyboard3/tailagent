import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { PlatformSettings } from './platformSettings'

export type HermesSettings = {
  modelOptionsState?: string
  projectSelection?: 'confirmed' | 'requested'
}
type Session = PlatformSettings & HermesSettings & {
  id:string; channel?:string; desktop?:boolean; project:string
}

const reasons:Record<string,string> = {
  failed:'未能读取模型列表，请重新打开会话。仍无选项时，请在 Hermes 中检查供应商配置。',
  reauth_required:'供应商需要重新登录。请在电脑上的 Hermes 中重新授权，再打开会话。',
  unauthenticated:'尚未登录可用的供应商。请在电脑上的 Hermes 中完成登录，再打开会话。',
  unavailable:'Hermes 报告这些模型暂不可用，请在电脑上检查供应商配置。',
  unsupported:'当前 Hermes 网关不支持安全切换模型，请在原端切换。',
  current_unknown:'Hermes 未确认当前模型或供应商。可从候选中选择，再核对返回的设置。',
  current_unlisted:'当前模型不在 Hermes 返回的候选中，仍可选择其他模型。'
}
export function hermesModelHint(view:Session){
  if(view.channel)return '渠道会话仅供查看，请在原渠道管理模型。'
  if(view.modelOptionsState && Object.hasOwn(reasons,view.modelOptionsState))return reasons[view.modelOptionsState]
  if(!view.modelOptions?.length)return view.desktop
    ? 'Hermes 未提供可切换的模型，请在电脑上检查模型与供应商配置，再重新打开会话。'
    : '当前 ACP 连接未提供可切换的模型，请在 Hermes 原端查看或切换。'
  if(view.modelOptions.length===1&&view.modelValue===view.modelOptions[0].value)
    return 'Hermes 只提供了当前模型。要使用其他模型，请在电脑上的 Hermes 中配置。'
  return ''
}

export function useHermesSettings(enabled:boolean, current:Ref<Session|undefined>, epoch:Ref<string>){
  const hint=computed(()=>enabled&&current.value?hermesModelHint(current.value):'')
  const feedback=ref('')
  let timer:number|undefined
  function clear(){
    window.clearTimeout(timer)
    feedback.value=''
  }
  watch([epoch,()=>current.value?.id,()=>current.value?.modelValue,()=>current.value?.effortValue],clear,{flush:'sync'})
  onBeforeUnmount(clear)
  function show(message:string){
    if(!enabled)return
    clear()
    feedback.value=message
    timer=window.setTimeout(clear,5000)
  }
  function created(view:Session){
    if(view.projectSelection==='confirmed'&&view.desktop)show('工作目录已确认 · '+view.project)
    if(view.projectSelection==='requested'&&!view.desktop)show('已请求工作目录，ACP 未确认')
  }
  function applied(before:Session,after:Session){
    if(before.modelValue!==after.modelValue && after.modelValue){
      const model=after.modelOptions?.find(o=>o.value===after.modelValue)
      show('已切换模型 · '+(model?.label||after.modelValue))
    }else if(before.effortValue!==after.effortValue && after.effortValue){
      show('思考强度已更新 · '+(after.effortOptions?.find(o=>o.value===after.effortValue)?.label||after.effortValue))
    }
  }
  return {hint,feedback,created,applied,show,clear}
}
