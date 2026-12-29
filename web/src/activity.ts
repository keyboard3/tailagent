import { onBeforeUnmount, onMounted, provide, shallowRef, type InjectionKey, type ShallowRef } from 'vue'
import type { Device } from './devices'
import { names, type Platform } from './platform'
import type { Thread } from './thread'
import { forgetDevice, type RequestTarget } from './recent'

type SourceRow = Thread & {
  phase?:string; tools?:number; attention?:unknown; attentionUnknown?:boolean
  attentionTarget?:unknown; attentionAccess?:unknown
}
function attentionFor(platform:Platform,value:unknown){
  if(platform==='hermes'&&value==='waitingHermes')return value
  if(platform==='codex'&&(value==='waitingAnswer'||value==='waitingApproval'||value==='waitingBoth'))return value
}
export type ActivityRow = SourceRow & {
  device:string; host:string; platform:Platform; scope:string; ended?:number
  attention?:ReturnType<typeof attentionFor>
  request?:RequestTarget
  access?:'手机可处理'|'需在电脑处理'|'仅查看'|'仅发起浏览器可批准'|'打开会话核对'
}
type Feed = {
  rows:ShallowRef<ActivityRow[]>; loading:ShallowRef<boolean>; note:ShallowRef<string>
  focus:(opened:boolean)=>void; select:(row:ActivityRow)=>void
  seen:(row:ActivityRow)=>void; refresh:()=>void
}
export const activityKey:InjectionKey<Feed>=Symbol('activity')
export const rowKey=(r:ActivityRow)=>[r.device,r.platform,r.scope,r.id].join(':')

// Only list metadata, kept in this tab. Never connect a platform or issue a grant on a timer.
export function provideActivity(windows:boolean,select:Feed['select'],allowPeers:boolean,localAlias=()=> ''){
  const rows=shallowRef<ActivityRow[]>([]),loading=shallowRef(false),note=shallowRef('')
  let timer=0,version=0,focused=false,last=0,stopped=false
  const sources=new Map<string,ActivityRow[]>()
  const publish=()=>{rows.value=Array.from(sources.values()).flat()}
  function drop(id:string){
    for(const key of sources.keys())if(key.startsWith(id+'/'))sources.delete(key)
    if(id)forgetDevice(id)
    publish()
  }
  async function get(path:string,generation?:string,root='/api/owner'){
    const headers:Record<string,string>={'X-Mobile-Request':'1'}
    if(generation)headers['X-Owner-Generation']=generation
    const res=await fetch(root+path,{headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(25000)})
    if(!res.ok)throw Error('unavailable')
    return res.json()
  }
  async function desktopList(generation:string){
    const options={cache:'no-store',redirect:'error',signal:AbortSignal.timeout(25000)} as const
    if(!windows){
      const response=await fetch('/api/threads',options)
      if(!response.ok)throw Error('list')
      return {...await response.json(),scope:generation}
    }
    const account=await fetch('/api/scope',options)
    if(!account.ok)throw Error('scope')
    const {scope}=await account.json()
    if(!/^[\w-]{43}$/.test(scope))throw Error('scope')
    const response=await fetch('/api/threads',{...options,headers:{'X-Mobile-Scope':scope}})
    if(!response.ok)throw Error('list')
    const page=await response.json()
    if(page.scope!==scope)throw Error('changed')
    return page
  }
  async function refresh(){
    if(stopped||document.hidden||loading.value)return
    clearTimeout(timer)
    const n=++version
    last=Date.now()
    loading.value=true
    const notes=new Set<string>()
    async function collect(peer?:Device){
      const device=peer?.id||'',host=peer?.alias||peer?.name||localAlias()||(windows?'Windows':'Mac')
      const base=peer?'/via/'+device:''
      try{
        const sharedRoot=peer?'/api/owner'+base+'/shared':'/api/shared'
        const s=peer?.shared?{sharedWorkspace:true}:await get(base+'/status')
        if(n!==version)return
        if(!peer?.shared&&(!s.generation||s.changing||!['phone','desktop'].includes(s.mode)||
          (peer?(!s.delegated||s.role!==peer.role):(!(s.trusted||s.local)||s.delegated))))throw Error('scope')
        const shared=peer?peer.shared===true:s.sharedWorkspace===true
        const desktop=!peer&&!shared&&s.mode==='desktop'
        const codex=shared||desktop||peer||s.mode==='phone'&&(s.workspace||s.paired)
        const external=s.platforms&&s.platformOverview&&(!peer||s.role==='control')
        if(peer&&s.role==='read')notes.add(host+' 只读 · 仅 Codex')
        if(peer&&!shared&&!s.platformOverview)notes.add(host+' 更新后可同步更多进度')
        async function list(platform:Platform){
          const key=device+'/'+platform
          if(platform==='codex'?!codex:!external){sources.delete(key);publish();return}
          try{
            const workspace=shared&&platform==='codex'?await get('/status',undefined,sharedRoot+'/workspace'):undefined
            if(workspace&&!workspace.available)throw Error('unavailable')
            for(const fast of workspace && !sources.has(key)?[true,false]:[false]){
              const data=await (platform==='codex'&&desktop?desktopList(s.generation):
                get((workspace?'':base)+(platform==='codex'?(fast?'/threads?fast=1':'/threads'):'/platforms/'+platform),workspace?.generation||s.generation,workspace?sharedRoot+'/workspace':undefined))
              if(n!==version)return
              const scope=platform==='codex'&&!desktop?(workspace?.scope||s.scope||s.generation):data.scope
              const list:SourceRow[]=platform==='codex'?data.threads:data.rows
              if(!scope||!Array.isArray(list)||peer&&!shared&&Number(peer.until)<=Date.now())throw Error('expired')
              if(data.attentionUnavailable===true||list.some(r=>!r.sharedPin&&r.attentionUnknown))
                notes.add(host+' 部分待办状态未知')
              const previous=new Map(sources.get(key)?.map(r=>[rowKey(r),r]))
              const canReview=!shared&&s.mode==='phone'&&platform==='codex'&&s.role!=='read'&&(!peer||s.role==='control')
              const next=list.filter(r=>r.id&&!r.sharedPin).map(r=>{
                const {attentionTarget,attentionAccess,reviewPending,...summary}=r
                const row:ActivityRow={...summary,platform,device,host,scope:device?device+':'+scope:scope,
                  ...(canReview&&reviewPending===true&&{reviewPending:true}),
                  attention:attentionFor(platform,r.attention),request:undefined,access:undefined}
                if(row.attention){
                  if(peer?.role==='read')row.access='仅查看'
                  else if(desktop||platform==='hermes')row.access='需在电脑处理'
                  else if(attentionAccess&&attentionAccess!=='origin')row.access='仅查看'
                  else if(typeof attentionTarget==='string'&&/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(attentionTarget)){
                    row.request={id:r.id,requestId:attentionTarget,scope:row.scope,generation:workspace?.generation||s.generation}
                    row.access=attentionAccess==='origin'?'仅发起浏览器可批准':'手机可处理'
                  }else row.access='打开会话核对'
                }
                const old=previous.get(rowKey(row))
                if(!row.running&&!row.attention&&!row.attentionUnknown&&!data.attentionUnavailable){
                  if(!row.unreadReply&&old?.running)row.ended=Date.now()
                  else if(old?.ended&&Date.now()-old.ended<600000)row.ended=old.ended
                }
                return row
              })
              sources.set(key,next)
              if(fast)publish()
            }
          }catch{
            if(n!==version)return
            sources.delete(key)
            notes.add(host+' · '+names[platform]+' 状态未知')
          }
          publish()
        }
        await Promise.all([list('codex'),list('hermes'),list('deepseek')])
      }catch{
        if(n!==version)return
        drop(device)
        notes.add(host+' 暂不可用，待办状态未知')
      }
    }
    async function peers(){
      if(!allowPeers)return
      const allowed:Device[]=[]
      try{
        const data=await get('/devices')
        if(data.autoShared===true)for(const p of data.devices as Device[]){
          if(p.shared===true&&!p.disabled&&p.online&&/^[\w-]{43}$/.test(p.id))allowed.push(p)
        }else if(data.primary&&data.directConnect)for(const p of data.devices as Device[]){
          if(!['read','control'].includes(p.role||'')||!(Number(p.until)>Date.now())||!/^[\w-]{43}$/.test(p.id))continue
          if(p.online)allowed.push(p)
          else notes.add(p.name+' 离线，待办状态未知')
        }
      }catch{notes.add('其他设备待办状态未知')}
      if(n!==version)return
      for(const id of new Set(rows.value.map(r=>r.device)))if(id&&!allowed.some(p=>p.id===id))drop(id)
      await Promise.all(allowed.map(collect))
    }
    await Promise.all([collect(),peers()])
    if(n!==version)return
    note.value=[...notes].join(' · ')
    loading.value=false
    timer=window.setTimeout(refresh,focused?5000:18000)
  }
  function reset(id?:string){
    version++;loading.value=false
    if(id)drop(id)
    clearTimeout(timer)
    timer=window.setTimeout(refresh,250)
  }
  function visible(){if(!document.hidden)reset()}
  function focus(open:boolean){
    focused=open
    if(open&&!loading.value){
      clearTimeout(timer)
      timer=window.setTimeout(refresh,Math.max(0,1200-(Date.now()-last)))
    }
  }
  onMounted(()=>{timer=window.setTimeout(refresh,800);document.addEventListener('visibilitychange',visible);window.addEventListener('platform-ready',visible)})
  onBeforeUnmount(()=>{stopped=true;version++;clearTimeout(timer);document.removeEventListener('visibilitychange',visible);window.removeEventListener('platform-ready',visible)})
  function seen(row:ActivityRow){
    if(row.ended){delete row.ended;publish()}
  }
  provide(activityKey,{rows,loading,note,focus,select,seen,refresh:visible})
  function recheck(){
    // Do not show cached titles or permissions in a notification landing view.
    sources.clear()
    publish()
    note.value=''
    reset()
    void refresh()
  }
  return {reset,rows,loading,note,recheck}
}
