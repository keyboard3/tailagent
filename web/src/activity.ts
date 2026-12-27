import { onBeforeUnmount, onMounted, provide, shallowRef, type InjectionKey, type ShallowRef } from 'vue'
import type { Device } from './devices'
import type { Platform } from './platform'
import type { Thread } from './thread'
import { forgetDevice } from './recent'

export type ActivityRow = Thread & {
  device:string; host:string; platform:Platform; scope:string; phase?:string; tools?:number; ended?:number
}
type Feed = {
  rows:ShallowRef<ActivityRow[]>; loading:ShallowRef<boolean>; note:ShallowRef<string>
  focus:(opened:boolean)=>void; select:(row:ActivityRow)=>void
  seen:(row:ActivityRow)=>void
}
export const activityKey:InjectionKey<Feed>=Symbol('activity')
export const rowKey=(r:ActivityRow)=>[r.device,r.platform,r.scope,r.id].join(':')

// Only list metadata, kept in this tab. Never connect a platform or issue a grant on a timer.
export function provideActivity(windows:boolean,select:Feed['select'],allowPeers:boolean){
  const rows=shallowRef<ActivityRow[]>([]),loading=shallowRef(false),note=shallowRef('')
  let timer=0,version=0,focused=false,last=0,stopped=false
  const sources=new Map<string,ActivityRow[]>()
  const publish=()=>{rows.value=Array.from(sources.values()).flat()}
  function drop(id:string){
    for(const key of sources.keys())if(key.startsWith(id+'/'))sources.delete(key)
    if(id)forgetDevice(id)
    publish()
  }
  async function get(path:string,generation?:string){
    const headers:Record<string,string>={'X-Mobile-Request':'1'}
    if(generation)headers['X-Owner-Generation']=generation
    const res=await fetch('/api/owner'+path,{headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
    if(!res.ok)throw Error('unavailable')
    return res.json()
  }
  async function desktopList(){
    const options={cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)} as const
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
      const device=peer?.id||'',host=peer?.name||(windows?'Windows':'Mac')
      const base=peer?'/via/'+device:''
      try{
        const s=await get(base+'/status')
        if(n!==version)return
        if(!s.generation||s.changing||!['phone','desktop'].includes(s.mode)||
          (peer?(!s.delegated||s.role!==peer.role):(!(s.trusted||s.local)||s.delegated)))throw Error('scope')
        const desktop=windows&&!peer&&s.mode==='desktop'
        const codex=desktop||peer||s.mode==='phone'&&(s.workspace||s.paired)
        const external=s.platforms&&s.platformOverview&&(!peer||s.role==='control')
        if(peer&&s.role==='read')notes.add(host+' 只读 · 仅 Codex')
        if(peer&&!s.platformOverview)notes.add(host+' 更新后可同步更多进度')
        async function list(platform:Platform){
          const key=device+'/'+platform
          if(platform==='codex'?!codex:!external){sources.delete(key);publish();return}
          try{
            const data=await (platform==='codex'&&desktop?desktopList():
              get(base+(platform==='codex'?'/threads':'/platforms/'+platform),s.generation))
            if(n!==version)return
            const scope=platform==='codex'&&!desktop?(s.scope||s.generation):data.scope
            const list:Thread[]=platform==='codex'?data.threads:data.rows
            if(!scope||!Array.isArray(list)||peer&&Number(peer.until)<=Date.now())throw Error('expired')
            const previous=new Map(sources.get(key)?.map(r=>[rowKey(r),r]))
            const next=list.filter(r=>r.id&&!r.sharedPin).map(r=>{
              const row:ActivityRow={...r,platform,device,host,scope:device?device+':'+scope:scope}
              const old=previous.get(rowKey(row))
              if(!row.running&&!row.unreadReply&&old?.running)row.ended=Date.now()
              else if(!row.running&&old?.ended&&Date.now()-old.ended<600000)row.ended=old.ended
              return row
            })
            sources.set(key,next)
          }catch{
            if(n!==version)return
            sources.delete(key)
            notes.add(host+' 部分进度暂不可用')
          }
          publish()
        }
        await Promise.all([list('codex'),list('hermes'),list('deepseek')])
      }catch{
        if(n!==version)return
        drop(device)
        notes.add(host+' 暂不可用')
      }
    }
    async function peers(){
      if(!windows||!allowPeers)return
      let allowed:Device[]=[]
      try{
        const data=await get('/devices')
        if(data.directConnect)allowed=data.devices.filter((p:Device)=>p.os==='Mac'&&p.online&&
          (p.role==='read'||p.role==='control')&&Number(p.until)>Date.now()&&/^[\w-]{43}$/.test(p.id))
      }catch{notes.add('暂时无法核对其他设备')}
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
  provide(activityKey,{rows,loading,note,focus,select,seen})
  return reset
}
