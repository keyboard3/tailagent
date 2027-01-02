import { onBeforeUnmount, onMounted, provide, reactive, shallowRef, type InjectionKey, type ShallowRef } from 'vue'
import type { Device } from './devices'
import { names, type Platform } from './platform'
import type { SidebarProject } from './sidebarProjects'
import type { Thread, UnreadReply } from './thread'
import { forgetDevice, type RequestTarget } from './recent'
import { extendSharedPages, fetchSharedList, invalidateSharedList, resetSharedHeads, resolveUnread, type UnreadPage } from './sharedList'

type SourceRow = Thread & {
  phase?:string; tools?:number; attention?:unknown; attentionUnknown?:boolean; waitKind?:unknown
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
export type ThreadPage = UnreadPage & {canReorderPins?:boolean; activityRevision?:number; nextCursor?:string; projects?:SidebarProject[]; indexedPaging?:boolean; indexedPage?:boolean}
export type DeviceCatalog = {
  device:string; host:string; scope:string; generation:string; projects:SidebarProject[]
  pages:ThreadPage[]; more:boolean
}
export function sameHead(a:ThreadPage, b:ThreadPage) {
  return a.nextCursor===b.nextCursor && a.threads.length===b.threads.length &&
    a.threads.every((row,i)=>row.id===b.threads[i].id)
}
class TemporaryFailure extends Error {}
class UnsupportedPlatform extends Error {}
const workspaceRoot=(id:string)=>id?'/api/owner/via/'+id+'/shared/workspace':'/api/shared/workspace'
type Feed = {
  acknowledge:(scope:string,generation:string,id:string,reply:UnreadReply)=>void
  loadMore:(catalog:DeviceCatalog)=>Promise<void>
  paging:Map<string,string>
  catalogs:ShallowRef<DeviceCatalog[]>
  rememberPages:(scope:string,generation:string,pages:ThreadPage[])=>void
  rows:ShallowRef<ActivityRow[]>; loading:ShallowRef<boolean>; note:ShallowRef<string>
  focus:(opened:boolean)=>void; select:(row:ActivityRow)=>void
  seen:(row:ActivityRow)=>void; refresh:()=>void; resetWorkspace:(device:string)=>void
}
export const activityKey:InjectionKey<Feed>=Symbol('activity')
export const rowKey=(r:ActivityRow)=>[r.device,r.platform,r.scope,r.id].join(':')

// Only list metadata, kept in this tab. Never connect a platform or issue a grant on a timer.
export function provideActivity(windows:boolean,select:Feed['select'],allowPeers:boolean,localAlias=()=> ''){
  const rows=shallowRef<ActivityRow[]>([]),loading=shallowRef(false),note=shallowRef('')
  let timer=0,version=0,focused=false,last=0,stopped=false
  const sources=new Map<string,ActivityRow[]>()
  const catalogs=shallowRef<DeviceCatalog[]>([])
  const pendingPages=new Map<string,DeviceCatalog>()
  const paging=reactive(new Map<string,string>())
  const byDevice=new Map<string,DeviceCatalog>()
  const receipts=new Set<string>()
  const receiptKey=(scope:string,generation:string,id:string,r:UnreadReply)=>
    JSON.stringify([scope,generation,id,r.turnId,r.itemId])
  function filter(scope:string,generation:string,row:Thread){
    if(row.unreadReply && receipts.has(receiptKey(scope,generation,row.id,row.unreadReply)))delete row.unreadReply
  }
  function acknowledge(scope:string,generation:string,id:string,reply:UnreadReply){
    receipts.add(receiptKey(scope,generation,id,reply))
    for(const c of byDevice.values())if(c.scope===scope&&c.generation===generation){
      for(const row of [...c.pages.flatMap(p=>p.threads),...sources.get(c.device+'/codex')??[]])filter(scope,generation,row)
    }
    publish()
  }
  const publish=()=>{
    rows.value=Array.from(sources.values()).flat()
    catalogs.value=[...byDevice.values()]
  }
  function rememberPages(scope:string,generation:string,pages:ThreadPage[]){
    const catalog=catalogs.value.find(c=>c.scope===scope&&c.generation===generation)
    if(!catalog||!pages.length)return
    byDevice.set(catalog.device,{...catalog,pages,more:!!pages.at(-1)?.nextCursor,projects:pages[0].projects??catalog.projects})
    catalogs.value=[...byDevice.values()]
  }
  function clearCatalog(id:string){
    const catalog=byDevice.get(id)
    if(catalog){
      invalidateSharedList(workspaceRoot(id),catalog.scope,catalog.generation)
      pendingPages.delete(catalog.scope)
      paging.delete(catalog.scope)
    }
    byDevice.delete(id)
    sources.delete(id+'/codex')
  }
  function drop(id:string){
    clearCatalog(id)
    for(const key of sources.keys())if(key.startsWith(id+'/'))sources.delete(key)
    if(id)forgetDevice(id)
    publish()
  }
  async function get(path:string,generation?:string,root='/api/owner',scope?:string,background=false){
    const headers:Record<string,string>={'X-Mobile-Request':'1'}
    if(generation)headers['X-Owner-Generation']=generation
    const signal=AbortSignal.timeout(25000)
    const res=await (scope && generation && (path==='/threads'||path==='/threads?fast=1'||path.startsWith('/threads?cursor=')||path.startsWith('/unread?ticket='))
      ? fetchSharedList(root,scope,generation,path,signal,background)
      : fetch(root+path,{headers,cache:'no-store',redirect:'error',signal}))
      .catch(()=>{throw new TemporaryFailure()})
    if(res.status>=500||res.status===408||res.status===429)throw new TemporaryFailure()
    // Older peers reject platform names outside their route allowlist.
    if(path.startsWith('/via/')&&/\/platforms\/antigravity(?:desktop)?$/.test(path)&&(res.status===403||res.status===404))
      throw new UnsupportedPlatform()
    if(!res.ok)throw Error('unavailable')
    return res.json()
  }
  // Non-active devices have no mounted PhoneWorkspace. Read their next page
  // without changing the current thread, and reject a superseded cursor chain.
  async function loadMore(c:DeviceCatalog){
    const cursor=c.pages.at(-1)?.nextCursor
    if(!cursor||paging.get(c.scope)==='loading')return
    const valid=()=>{
      const live=byDevice.get(c.device)
      return live && live.scope===c.scope && live.generation===c.generation &&
        live.pages.length===c.pages.length && sameHead(live.pages[0],c.pages[0]) &&
        live.pages.at(-1)?.nextCursor===cursor ? live : undefined
    }
    if(!valid())return
    pendingPages.set(c.scope,c)
    paging.set(c.scope,'loading')
    try{
      if(c.pages[0]?.indexedPaging||c.pages.at(-1)?.indexedPage){
        const read=(path:string)=>get(path,c.generation,workspaceRoot(c.device),c.scope)
        const pages=await extendSharedPages(c.pages,read,()=>pendingPages.get(c.scope)===c&&!!valid())
        if(!pages)return
        rememberPages(c.scope,c.generation,pages)
        for(const page of pages)if(!c.pages.includes(page)){
          void resolveUnread(page,c.pages.flatMap(p=>p.threads),read,
            ()=>!stopped&&!!byDevice.get(c.device)?.pages.includes(page),publish,row=>filter(c.scope,c.generation,row))
        }
        return
      }
      const page:ThreadPage=await get('/threads?cursor='+encodeURIComponent(cursor),c.generation,workspaceRoot(c.device),c.scope)
      if(pendingPages.get(c.scope)!==c)return
      const live=valid()
      if(!live)return
      if(!Array.isArray(page.threads)||page.nextCursor&&live.pages.some(p=>p.nextCursor===page.nextCursor)){
        paging.set(c.scope,'分页已变化，请刷新')
        return
      }
      rememberPages(c.scope,c.generation,[...live.pages,page])
      void resolveUnread(page,[],path=>get(path,c.generation,workspaceRoot(c.device),c.scope),
        ()=>!stopped&&!!byDevice.get(c.device)?.pages.includes(page),publish,row=>filter(c.scope,c.generation,row))
    }catch(error){
      if(pendingPages.get(c.scope)!==c||!valid())return
      if(error instanceof TemporaryFailure)paging.set(c.scope,'加载失败，点击重试')
      else{
        clearCatalog(c.device)
        publish()
        reset()
      }
    }finally{
      if(pendingPages.get(c.scope)===c){
        pendingPages.delete(c.scope)
        if(paging.get(c.scope)==='loading')paging.delete(c.scope)
      }
    }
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
  async function refresh(background=false){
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
        const root=workspaceRoot(device)
        const s=peer?.shared?{sharedWorkspace:true}:await get(base+'/status')
        if(n!==version)return
        if(!peer?.shared&&(!s.generation||s.changing||!['phone','desktop'].includes(s.mode)||
          (peer?(!s.delegated||s.role!==peer.role):(!(s.trusted||s.local)||s.delegated))))throw Error('scope')
        const shared=peer?peer.shared===true:s.sharedWorkspace===true
        if(!shared&&byDevice.has(device)){clearCatalog(device);publish()}
        const desktop=!peer&&!shared&&s.mode==='desktop'
        const codex=shared||desktop||peer||s.mode==='phone'&&(s.workspace||s.paired)
        const external=s.platforms&&s.platformOverview&&(!peer||s.role==='control')
        if(peer&&s.role==='read')notes.add(host+' 只读 · 仅 Codex')
        if(peer&&!shared&&!s.platformOverview)notes.add(host+' 更新后可同步更多进度')
        async function list(platform:Platform){
          const key=device+'/'+platform
          if(platform==='codex'?!codex:!external||(platform==='antigravitydesktop'&&s.antigravityDesktop!==true)){sources.delete(key);if(platform==='codex')clearCatalog(device);publish();return}
          try{
            const workspace=shared&&platform==='codex'?await get('/status',undefined,root):undefined
            if(n!==version)return
            if(workspace){
              if(!workspace.available||!workspace.scope||!workspace.generation)throw Error('unavailable')
              const prior=byDevice.get(device)
              if(prior&&(prior.scope!==(device?device+':':'')+workspace.scope||prior.generation!==workspace.generation)){
                clearCatalog(device)
                publish()
              }
            }
            for(const fast of workspace && !sources.has(key)?[true,false]:[false]){
              const data=await (platform==='codex'&&desktop?desktopList(s.generation):
                get((workspace?'':base)+(platform==='codex'?(fast?'/threads?fast=1':'/threads'):'/platforms/'+platform),
                  workspace?.generation||s.generation,workspace?root:undefined,workspace&&((device?device+':':'')+workspace.scope),
                  background&&workspace?.host==='Windows'))
              if(n!==version)return
              const scope=platform==='codex'&&!desktop?(workspace?.scope||s.scope||s.generation):data.scope
              const list:SourceRow[]=platform==='codex'?data.threads:data.rows
              if(!scope||!Array.isArray(list)||peer&&!shared&&Number(peer.until)<=Date.now())throw Error('expired')
              if(data.attentionUnavailable===true||list.some(r=>!r.sharedPin&&r.attentionUnknown))
                notes.add(host+' 部分待办状态未知')
              const previous=new Map(sources.get(key)?.map(r=>[rowKey(r),r]))
              const listScope=device?device+':'+scope:scope
              if(workspace&&!fast){
                void resolveUnread(data,sources.get(key)??[],path=>get(path,workspace.generation,root,listScope),
                  ()=>!stopped && sources.get(key)===next,
                  ()=>{
                    const badges=new Map(list.map(r=>[r.id,r.unreadReply]))
                    for(const row of next)row.unreadReply=badges.get(row.id)
                    publish()
                  },row=>filter(listScope,workspace.generation,row))
              }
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
              if(platform==='codex'&&shared){
                const old=byDevice.get(device)
                const pages=old && old.generation===workspace.generation && sameHead(old.pages[0],data)
                  ? [data,...old.pages.slice(1)] : [data]
                byDevice.set(device,{
                  device,host,scope:device?device+':'+scope:scope,generation:workspace.generation,
                  projects:data.projects??[],pages,more:!!pages.at(-1)?.nextCursor
                })
              }
              sources.set(key,next)
              if(fast)publish()
            }
          }catch(error){
            if(n!==version)return
            if(error instanceof TemporaryFailure && shared && (platform==='codex'?byDevice.has(device):sources.has(key))){
              notes.add(host+' · '+names[platform]+' 同步失败，保留上次列表')
              return
            }
            if(platform==='codex')clearCatalog(device)
            sources.delete(key)
            if(!(error instanceof UnsupportedPlatform))notes.add(host+' · '+names[platform]+' 状态未知')
          }
          publish()
        }
        await Promise.all([list('codex'),list('hermes'),list('deepseek'),list('antigravity'),list('antigravitydesktop'),...(!peer?[list('dshphone')]:[])])
      }catch(error){
        if(n!==version)return
        if(error instanceof TemporaryFailure&&byDevice.has(device)){
          notes.add(host+' 同步失败，保留上次列表')
          return
        }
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
      }catch(error){
        notes.add('其他设备待办状态未知')
        if(error instanceof TemporaryFailure){
          if(n===version)for(const id of new Set(rows.value.map(r=>r.device)))if(id&&!byDevice.has(id))drop(id)
          return
        }
      }
      if(n!==version)return
      for(const id of new Set([...byDevice.keys(),...rows.value.map(r=>r.device)]))if(id&&!allowed.some(p=>p.id===id))drop(id)
      await Promise.all(allowed.map(collect))
    }
    await Promise.all([collect(),peers()])
    if(n!==version)return
    note.value=[...notes].join(' · ')
    loading.value=false
    timer=window.setTimeout(()=>refresh(true),focused?5000:18000)
  }
  function reset(id?:string){
    version++;loading.value=false
    if(id)drop(id)
    clearTimeout(timer)
    timer=window.setTimeout(refresh,250)
  }
  function resetWorkspace(device:string){
    clearCatalog(device)
    publish()
    reset()
  }
  function visible(){if(!document.hidden)reset()}
  function focus(open:boolean){
    focused=open
    if(open&&!loading.value){
      clearTimeout(timer)
      timer=window.setTimeout(refresh,Math.max(0,1200-(Date.now()-last)))
    }
  }
  onMounted(()=>{timer=window.setTimeout(()=>refresh(true),800);document.addEventListener('visibilitychange',visible);window.addEventListener('platform-ready',visible)})
  onBeforeUnmount(()=>{stopped=true;version++;clearTimeout(timer);document.removeEventListener('visibilitychange',visible);window.removeEventListener('platform-ready',visible)})
  function seen(row:ActivityRow){
    if(row.ended){delete row.ended;publish()}
  }
  provide(activityKey,{resetWorkspace,loadMore,paging,rows,catalogs,rememberPages,acknowledge,loading,note,focus,select,seen,refresh:visible})
  function recheck(){
    // Do not show cached titles or permissions in a notification landing view.
    resetSharedHeads()
    sources.clear()
    byDevice.clear()
    pendingPages.clear()
    paging.clear()
    publish()
    note.value=''
    reset()
    void refresh()
  }
  return {reset,rows,catalogs,loading,note,recheck}
}
