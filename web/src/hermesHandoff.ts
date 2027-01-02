import type { CollaborationBase } from './collaborationBase'
import { computed, onBeforeUnmount, ref, type InjectionKey, type Ref } from 'vue'

export type HandoffOffer={ticket:string;epoch:string;scope:string;profile:string;destination:string}
export type HandoffResult={status:'accepted'|'unknown'|'rejected';id?:string}
export type HandoffSource = {
  turn:string
  item:string
  kind:'user'|'answer'
  mode:'whole'|'selection'|'edited'
}
export type HandoffRecord=Pick<HandoffOffer,'scope'|'profile'|'destination'> & HandoffResult & {
  key:string
  at:number
  source?:HandoffSource
  temporary?:boolean
}
type Bridge={
  base:CollaborationBase
  available:Readonly<Ref<boolean>>
  host:Readonly<Ref<string>>
  prepare:()=>Promise<HandoffOffer>
  send:(offer:HandoffOffer,text:string)=>Promise<HandoffResult>
  open:(row:HandoffRecord,stillOpen?:()=>boolean)=>Promise<void>
  takeOrigin:(scope:string,generation:string,id:string)=>{source?:HandoffSource;result?:string}|undefined
}
export const hermesHandoffKey:InjectionKey<Bridge>=Symbol('hermesHandoff')
const opaque=(s:unknown):s is string=>typeof s==='string'&&/^[\w-]{43}$/.test(s)
const profileName=(s:unknown):s is string=>typeof s==='string'&&/^[a-zA-Z0-9][\w-]{0,63}$/.test(s)
const connectError='请先确认同机 Hermes 桌面网关已连接并允许访问。'
const lost='目标配置或会话已变化，请在 Hermes 中核对原任务。'

type Api=(path:string,body:Record<string,unknown>)=>Promise<any>
const path='/platforms/hermes'
export async function inspectHermes(api:Api, valid:()=>boolean){
  try{
    const {epoch,desktop}=await api(path,{action:'connect',reuse:true})
    if(!epoch||!desktop||!valid())throw Error()
    const {ticket,profile,destination}=await api(path,{action:'handoffPrepare',epoch})
    if(!valid()||!profileName(profile)||!opaque(destination)||!opaque(ticket))throw Error()
    return {ticket,profile,epoch,destination}
  }catch{throw Error(connectError)}
}

export function createHermesHandoff(options:Pick<Bridge,'available'|'host'|'base'|'takeOrigin'>&{
  identity:()=>string
  scope:()=>string
  api:Api
  activate:(id:string,listing:any,source?:HandoffSource)=>void
}):Bridge{
  const {base}=options
  let serial=0
  let pending:{ticket:string;identity:string;preference:string}|undefined
  const valid=(identity:string)=>options.available.value&&identity===options.identity()
  return {
    base,available:options.available,host:options.host,takeOrigin:options.takeOrigin,
    async prepare(){
      const attempt=++serial
      pending=undefined
      const identity=options.identity()
      if(!valid(identity))throw Error(connectError)
      const preference=base.preference.value
      const selected=base.current.value
      const offer=await inspectHermes(options.api,()=>attempt===serial&&valid(identity)&&base.snapshot()===preference)
      if(selected && (selected.destination!==offer.destination||selected.profile!==offer.profile))
        throw Error('当前 Hermes 配置与默认基座不符。请在智能体管理中重新核对或清除默认基座。')
      pending={ticket:offer.ticket,identity,preference}
      return {...offer,scope:options.scope()}
    },
    async send(offer,text){
      if(!pending||pending.ticket!==offer.ticket)return {status:'unknown'}
      const {identity,preference}=pending
      pending=undefined
      if(preference!==base.snapshot()||!valid(identity)||offer.scope!==options.scope()||!text.trim()||text.length>60000||/@|^\s*[!/]/.test(text))
        return {status:'rejected'}
      try{
        const {status,id}=await options.api(path,{action:'handoffSend',epoch:offer.epoch,ticket:offer.ticket,text})
        if(!['accepted','unknown','rejected'].includes(status)||status==='accepted'&&!opaque(id))return {status:'unknown'}
        return {status,...(opaque(id)?{id}:{})}
      }catch{return {status:'unknown'}}
    },
    async open(row,stillOpen=()=>true){
      const identity=options.identity()
      const id=row.id
      if(!valid(identity)||row.scope!==options.scope()||!opaque(id)||!opaque(row.destination))throw Error(lost)
      try{
        const listing=await options.api(path,{action:'connect',target:id,reuse:true})
        if(!stillOpen()||!valid(identity)||!listing.epoch||!listing.desktop||!listing.rows.some((item:any)=>item.id===id&&!item.channel))throw Error()
        const result=await options.api(path,{action:'handoffLocate',epoch:listing.epoch,destination:row.destination,id})
        if(!stillOpen()||!valid(identity)||result.matched!==true)throw Error()
        options.activate(id,listing,row.source)
      }catch{throw Error(lost)}
    }
  }
}

// A late response can arrive after a thread remount in this tab.
const revision=ref(0)
// Keep temporary receipts separate so they can never leak into a later save.
const temporary=new Map<string,HandoffRecord[]>()

function parseSource(value:any):HandoffSource|undefined {
  if(typeof value?.turn!=='string'||!value.turn||typeof value.item!=='string'||!value.item||
     !['user','answer'].includes(value.kind)||!['whole','selection','edited'].includes(value.mode))return
  const {turn,item,kind,mode}=value
  return {turn,item,kind,mode}
}

function persisted(storage:string):HandoffRecord[]{
  const rows=JSON.parse(localStorage.getItem(storage)??'[]')
  if(!Array.isArray(rows))throw Error('Invalid history')
  return rows.filter(row=>row&&opaque(row.destination)&&opaque(row.scope)&&
    profileName(row.profile)&&Number.isSafeInteger(row.at)&&typeof row.key==='string'&&
    (!row.id||opaque(row.id))&&['accepted','unknown','rejected'].includes(row.status))
    .slice(0,40).map(({scope,profile,destination,key,at,status,id,source})=>
      ({scope,profile,destination,key,at,status,id,source:parseSource(source)}))
}

function write(storage:string,row:HandoffRecord,final=false){
  try{
    // Preserve insertion order even if the wall clock changes during an RPC.
    const rows=persisted(storage)
    const index=rows.findIndex(old=>old.key===row.key)
    if(index<0)rows.unshift(row)
    else rows[index]=row
    localStorage.setItem(storage,JSON.stringify(rows.slice(0,40)))
    // A successful reservation must not prompt a second dispatch if a
    // subsequent read fails. Only verify the final receipt, by its own key.
    return !final||persisted(storage).some(old=>old.key===row.key&&old.status===row.status&&old.id===row.id)
  }catch{return false}
}

function remember(storage:string,row:HandoffRecord){
  const other=(temporary.get(storage)??[]).filter(old=>old.key!==row.key)
  temporary.delete(storage)
  temporary.set(storage,[{...row,temporary:true},...other].slice(0,40))
  if(temporary.size>40)temporary.delete(temporary.keys().next().value!)
}

export function useHandoffHistory(scope:Readonly<Ref<string>>,thread:Readonly<Ref<string>>){
  const storageKey=computed(()=>'tailagent:hermes-links:'+encodeURIComponent(scope.value)+':'+encodeURIComponent(thread.value))
  function changed(event:StorageEvent){
    if(!event.key||event.key===storageKey.value)revision.value++
  }
  window.addEventListener('storage',changed)
  onBeforeUnmount(()=>window.removeEventListener('storage',changed))
  const records=computed<HandoffRecord[]>(()=>{
    void revision.value
    if(!thread.value)return []
    const storage=storageKey.value
    const transient=temporary.get(storage)??[]
    try{
      const rows=persisted(storage)
      if(!transient.length)return rows
      // Replace a reserved receipt in place when only the final write failed.
      for(const row of [...transient].reverse()){
        const index=rows.findIndex(old=>old.key===row.key)
        if(index<0)rows.unshift(row)
        else rows[index]=row
      }
      return rows
    }catch{return transient}
  })

  // Reserve a pending receipt before sending. Finalize against the original
  // storage key even when the user switches threads during the request.
  function capture(offer:HandoffOffer,source:HandoffSource,allowTemporary:boolean){
    const storage=storageKey.value
    const {scope,profile,destination}=offer
    const row:HandoffRecord={scope,profile,destination,key:crypto.randomUUID(),at:Date.now(),source,status:'unknown'}
    if(allowTemporary)remember(storage,row)
    else if(!write(storage,row))return
    revision.value++
    return (result:HandoffResult)=>{
      const receipt={...row,status:result.status,...(opaque(result.id)?{id:result.id}:{})}
      if(allowTemporary||!write(storage,receipt,true))remember(storage,receipt)
      revision.value++
    }
  }
  return {records,capture}
}
