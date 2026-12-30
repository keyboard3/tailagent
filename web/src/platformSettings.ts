import { computed, ref, shallowReactive, watch, type Ref } from 'vue'

type Option = { value:string; label:string; group?:string }
export type Setting = 'model'|'effort'
export type PlatformSettings = {
  canLoadSettings?:boolean
  modelValue?:string; modelOptions?:Option[]
  effortValue?:string; effortOptions?:Option[]
}
type Selection = Partial<Record<Setting,string>>
type View = PlatformSettings & {id:string; revision:number; running:boolean; stop?:string}

export function usePreviewSettings<T extends View>(current:Ref<T|undefined>, epoch:Ref<string>,
  ready:()=>boolean, load:(view:T)=>Promise<T|undefined>, track:(task:Promise<T|undefined>)=>void){
  const failed=ref(false)
  const loading=ref(false)
  const preview=computed(()=>current.value?.canLoadSettings ? current.value.id : undefined)
  watch([epoch,preview],()=>{ failed.value=false },{flush:'sync'})
  function start(){
    const view=current.value
    if(!view?.canLoadSettings||view.running||view.stop==='unknown'||!ready()||loading.value)return
    failed.value=false
    loading.value=true
    const connection=epoch.value
    track(load(view).catch(()=>{
      if(connection===epoch.value&&current.value===view)failed.value=true
      return undefined
    }).finally(()=>{ loading.value=false }))
  }
  watch([preview,epoch,ready,()=>current.value?.running,loading],()=>{
    if(!failed.value)start()
  },{flush:'post'})
  return {failed,loading,retry:start}
}

export function usePlatformSettings<T extends View>(current:Ref<T|undefined>, epoch:Ref<string>,
  request:(id:string,body:Record<string,unknown>)=>Promise<any>, accept:(view:T)=>void,
  disposed:()=>boolean){
  const queued=shallowReactive(new Map<string,Selection>())
  watch(epoch,()=>queued.clear(),{flush:'sync'})
  const pending=computed(()=>current.value && queued.get(current.value.id))
  const caption=computed(()=>{
    const view=current.value
    if(!view||!pending.value)return ''
    return (['model','effort'] as const).flatMap(key=>{
      const value=pending.value?.[key]
      if(!value)return []
      const option=view[`${key}Options`]?.find(item=>item.value===value)
      return [option?.label??'选项已失效']
    }).join(' · ')
  })
  function choose(view:T,key:Setting,value:string){
    if(view.stop==='unknown'||!view[`${key}Options`]?.some(o=>o.value===value))return false
    if(!view.running&&!pending.value)return value!==view[`${key}Value`]
    const next={...pending.value}
    if(key==='model'&&value!==(next.model??view.modelValue))delete next.effort
    if(value===view[`${key}Value`]&&!(key==='effort'&&next.model))delete next[key]
    else next[key]=value
    if(next.model||next.effort)queued.set(view.id,next)
    else queued.delete(view.id)
    return false
  }
  async function apply(view:T,selection:Selection){
    const connection=epoch.value
    const active=()=>!disposed()&&current.value?.id===view.id&&epoch.value===connection
    for(const action of ['model','effort'] as const){
      const value=selection[action]
      if(!value||value===view[`${action}Value`])continue
      if(!active()||view.running||view.stop==='unknown'||!view[`${action}Options`]?.some(o=>o.value===value))
        throw Error('当前模型或思考强度选项已变化，请重新选择。')
      const body={epoch:connection,action,value,revision:view.revision}
      let result=await request(view.id,body)
      if(!active())return
      if(result?.confirmationRequired){
        if(!window.confirm(result.confirmationRequired))return
        result=await request(view.id,{...body,confirm:true})
        if(!active())return
      }
      if(result?.state==='rejected')throw Error(result.message||'平台未接受设置。')
      if(result?.id!==view.id||!Array.isArray(result.messages)||result.state==='unknown'||
         !Number.isSafeInteger(result.revision))throw Error('未收到完整的会话设置。')
      accept(result)
      view=result
      if(view.running||view.stop==='unknown'||view[`${action}Value`]!==value||
        (selection.model&&view.modelValue!==selection.model))throw Error('平台返回的设置与选择不一致，请核对后重试。')
    }
    if(!active())return
    queued.delete(view.id)
    return view
  }
  return {pending,caption,choose,apply,cancel:(id:string)=>queued.delete(id)}
}
