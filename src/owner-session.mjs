import {setThreadName,threadName} from './thread-name.mjs'
import {randomUUID,createHash,randomBytes,createHmac} from 'node:crypto'
import {createCollaboration,macTools} from './collaboration.mjs'
import {macResult,verificationPrompt} from './mac-report.mjs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {mkdir,readFile,writeFile,unlink} from 'node:fs/promises'
import {localPath} from './install-root.mjs'
import {identity,candidates} from './windows-browser.mjs'
import {readWindowsIndex,readHistoryIndex} from './windows-index.mjs'
import {readWindowsHeader,readHistoryHeader,readWindowsEvent,readContextUsage} from './windows-rollout.mjs'
import {createContextUsage} from './context-usage.mjs'
import {publicTurn,threadSummary} from './gateway.mjs'
import {activeStatus} from './tasks.mjs'
import {createBrowserTools} from './browser-tools.mjs'
import {orderedRows,setOwnerPin} from './owner-pins.mjs'
import {completedActivity,desktopActivity} from './owner-activity.mjs'
import {createOwnerLive} from './owner-live.mjs'
import {OwnerTurns} from './owner-replies.mjs'
import {ownerReviews} from './owner-reviews.mjs'
import {reviewEvidence} from './review-evidence.mjs'
import {ownerCreation} from './owner-create.mjs'
import {createThreadDesktop} from './owner-thread-desktop.mjs'
import {changePreview} from './change-preview.mjs'
import {ownerAccount} from './owner-account.mjs'
import {createUploadStore} from './uploads.mjs'
import {readLocalImage,readUploadedDiff} from './local-image.mjs'
import {imageType} from './images.mjs'
import {ownerItems,prepareInput,validateOwnerFiles} from './owner-attachments.mjs'
import {settingView,validateOptions} from './shared-controls.mjs'
import {codexPreview} from './file-preview.mjs'

export const uuid=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
export function problem(message,status=409){return Object.assign(new Error(message),{publicMessage:message,statusCode:status})}
const requireOk=(condition,msg)=>{if(!condition) throw problem(msg)}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const same=(a,b)=>a.userId===b.userId && a.accountId===b.accountId && a.sessionId===b.sessionId
const done=new Set(['completed','interrupted','failed'])
export const changesPermissions=data=>['access','approval','confirmFull'].some(key=>Object.hasOwn(data,key))
export function accountKey(account) {
  return createHash('sha256').update(JSON.stringify([account.userId,account.accountId,account.sessionId])).digest('base64url')
}

export async function ownedRows(client,account,id,home=homedir(),currentAccountOnly=true) {
  const index=currentAccountOnly?await readWindowsIndex(home,account,id):await readHistoryIndex(home,id)
  if(id&&!index.has(id)) throw problem('此会话不属于当前账号或已归档。',404)
  const rows=await candidates(client,index,id,currentAccountOnly)
  const accepted=[]
  let recent=0,pins=0
  for(const row of orderedRows(rows,{limit:false})){
    if(id&&id!==row.id)continue
    const pinned=threadSummary(row).pinned
    if(pinned&&pins>=100)continue
    if(!pinned&&recent>=100)break
    const args={home,path:index.get(row.id).path,id:row.id}
    const header=await (currentAccountOnly?readWindowsHeader:readHistoryHeader)(args)
    if(!header)continue
    const sameCreator=header.userId===account.userId&&header.accountId===account.accountId
    if(!currentAccountOnly||sameCreator){
      accepted.push(id&&!sameCreator?{...row,desktopIneligible:true}:row)
      if(pinned)pins++;else recent++
    }
  }
  return accepted
}

export function createOwnerSession({client,account,host,desktopGateway,desktopInstance,currentAccountOnly=true,lookup=(c,a,id)=>ownedRows(c,a,id,homedir(),currentAccountOnly),verify=identity,projectOptions,uploadStore=createUploadStore(),
  readEvent=readWindowsEvent,remember,inspectCollaborationRevision,
  directory=localPath('owner-submissions'),legacy=localPath('submissions')}){
  const active=new OwnerTurns(), requests=new Map(), loaded=new Set(), ambiguous=new Set()
  const fullAccess=new Set()
  const permissions=new Map(), verificationThreads=new Set()
  const reviews=ownerReviews(directory,accountKey(account))
  const {ended}=active
  const newerTurns=new Map()
  const live=createOwnerLive()
  const usage=createContextUsage()
  const team=createCollaboration({active,requests,refresh:id=>live.refresh(id),authorize,inspect:inspectCollaborationRevision})
  let choices
  const rpc=(method,params)=>client.request(method,params)
  function recordPermissions(id,result){
    const sandbox=result?.sandboxPolicy??result?.sandbox
    if(!sandbox?.type||result.approvalPolicy==null)return
    const view=settingView({sandbox,approvalPolicy:result.approvalPolicy,activePermissionProfile:result.activePermissionProfile})
    permissions.set(id,view)
    if(view.access==='danger-full-access')fullAccess.add(id)
    else fullAccess.delete(id)
    return view
  }
  function clearPermissions(id){permissions.delete(id);fullAccess.delete(id)}
  function settingsView(info,row,direct){
    const id=info.id
    const view=loaded.has(id)&&!desktop.has(id)?permissions.get(id):null
    return {model:info.model??null,reasoningEffort:info.reasoningEffort??null,
      ...(view&&{access:view.access,approval:view.approval,version:view.version}),
      canChangeAccess:!!(direct&&view&&!row.desktopIneligible&&row.attachedToThreadId==null&&
        !row.parentThreadId&&!verificationThreads.has(id))}
  }
  const desktop=createThreadDesktop({client,host,desktopInstance,gateway:desktopGateway,confirmAccount:other=>same(other,account),
    authorize,rowFor,snapshot,loaded,active,requests,problem,uuid,ensureWriter,remember})
  async function authorize(){
    requireOk(client.alive && same(await verify(client),account),'账号或工作区已变化，请先交还电脑。')
  }
  async function rowFor(id){
    requireOk(typeof id==='string'&&uuid.test(id),'会话编号无效。')
    const row=(await lookup(client,account,id)).find(r=>r.id===id)
    if(!row)throw problem('当前账号无法访问该会话。',404)
    return row
  }
  function requestAccess(request,{canAnswer,canUseFullAccess,browser}){
    if(!canAnswer||desktop.has(request.threadId)||!canUseFullAccess&&fullAccess.has(request.threadId))return 'view'
    if(request.browser&&request.browser!==browser)return 'origin'
  }
  function pushRequests(details = false){
    const pending=[]
    for(const {threadId,turnId,view} of requests.values()){
      if(active.get(threadId)!==turnId)continue
      const extra=details?{threadId,text:view.questions?.[0]?.question||view.title}:{}
      if(view.kind==='question')pending.push({key:view.id,kind:'waitingAnswer',...extra})
      if(view.kind==='approval')pending.push({key:view.id,kind:'waitingApproval',...extra})
    }
    return pending
  }
  async function list(shared=true,{canAnswer=shared,canUseFullAccess=true,browser}={}){
    await authorize()
    const rows=await lookup(client,account,null)
    const reviewIds=shared&&canAnswer?await reviews.pendingIds(rows.map(r=>r.id).filter(id=>
      !active.has(id)&&!desktop.has(id)&&(canUseFullAccess||!fullAccess.has(id))),reviewHead).catch(()=>new Set()):undefined
    await authorize()
    const waiting=new Map()
    if(shared)for(const request of requests.values()){
      const {threadId,turnId,view}=request
      if(active.get(threadId)!==turnId)continue
      const attention=view.kind==='question'?'waitingAnswer':view.kind==='approval'?'waitingApproval':undefined
      if(!attention)continue
      const entry=waiting.get(threadId)??{attention}
      if(entry.attention!==attention)entry.attention='waitingBoth'
      const access=requestAccess(request,{canAnswer,canUseFullAccess,browser})
      if(!access)entry.actionable??=view.id
      if(access==='origin')entry.origin??=view.id
      waiting.set(threadId,entry)
    }
    const threads=orderedRows(rows).map(row=>{
      const summary=threadSummary({...row,name:row.name||row.preview?.split('\n')[0]})
      if(isScratch(row.cwd)){summary.project='';delete summary.projectKey}
      if(loaded.has(row.id)&&row.status?.type==='idle')
        summary.canPin=threadSummary({...row,status:{type:'notLoaded'}}).canPin
      if(desktop.has(row.id))summary.canPin=false
      if(active.has(row.id)){
        summary.canPin=false
        if(shared)summary.running=true
      }
      const unreadReply=shared&&active.unread(row.id)
      if(unreadReply)summary.unreadReply=unreadReply
      if(reviewIds?.has(row.id)&&!active.has(row.id))summary.reviewPending=true
      const entry=waiting.get(row.id)
      if(entry){
        summary.attention=entry.attention
        if(entry.actionable||entry.origin)summary.attentionTarget=entry.actionable??entry.origin
        if(!entry.actionable)summary.attentionAccess=entry.origin?'origin':'view'
      }
      return summary
    })
    return shared?{threads,activityRevision:active.revision}:{threads}
  }
  async function listen(id,res,check){
    async function validate(){
      await check()
      await authorize()
      await rowFor(id)
      await authorize()
    }
    await validate()
    live.listen(id,res,validate)
  }
  async function models(){
    await authorize()
    if(!choices){
      let cursor=null
      const all=[]
      for(let i=0;i<10;i++){
        const page=await rpc('model/list',{cursor,limit:100,includeHidden:false})
        for(const m of page.data){
          if(m.hidden||typeof m.model!=='string')continue
          const efforts=(m.supportedReasoningEfforts??[]).map(e=>e.reasoningEffort).filter(e=>typeof e==='string')
          if(efforts.length)all.push({id:m.model,displayName:m.displayName||m.model,efforts})
        }
        cursor=page.nextCursor
        if(!cursor)break
      }
      choices=all
    }
    return {models:choices}
  }
  const meta=async id=>(await rpc('thread/read',{threadId:id,includeTurns:false})).thread
  const historyPage=(id,cursor)=>rpc('thread/turns/list',{threadId:id,sortDirection:'desc',itemsView:'full',limit:12,
    ...(cursor?{cursor}:{})})
  const history=async id=>(await historyPage(id)).data
  const reviewHead=async id=>(await rpc('thread/turns/list',{
    threadId:id,sortDirection:'desc',itemsView:'full',limit:1
  })).data[0]
  // Sending needs the turn identity and status, not the preceding transcript.
  const latest=async id=>{
    const page=await rpc('thread/turns/list',{threadId:id,sortDirection:'desc',itemsView:'summary',limit:1})
    requireOk(Array.isArray(page?.data)&&page.data.length<=1&&
      (page.data.length ? typeof page.data[0]?.id==='string'&&page.data[0].id.length>0&&typeof page.data[0].status==='string' : !page.nextCursor),
      '无法确认最新轮次。')
    return page.data
  }
  const pendingFile=id=>join(directory,'pending-'+id)
  async function pending(id,turns){
    for(const [path,own] of [[pendingFile(id),true],[join(legacy,'pending-'+id),false]]){
      let key
      try{key=await readFile(path,'utf8')}catch(e){if(e.code==='ENOENT')continue;throw e}
      if(!uuid.test(key))return true
      // Only a full, exact client ID match may resolve an outstanding receipt.
      turns??=await history(id)
      if(!turns.some(t=>t.items?.some(i=>i.type==='userMessage'&&i.clientId===key)))return true
      if(own)await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e})
    }
    return false
  }
  async function reserve(id,key){
    requireOk(typeof key==='string'&&uuid.test(key),'消息编号无效。')
    await mkdir(directory,{recursive:true,mode:0o700})
    try{
      await writeFile(join(directory,key),'',{flag:'wx',mode:0o600,flush:true})
      await writeFile(pendingFile(id),key,{flag:'wx',mode:0o600,flush:true})
    }catch(e){
      if(e.code==='EEXIST')throw Object.assign(problem('此消息已提交或已有待确认消息，请核对历史。'),{uncertain:true})
      throw e
    }
  }
  async function snapshot(id,light=false,verifiedRow){
    const info=await meta(id)
    requireOk(info?.id===id&&!info.ephemeral,'无法确认原会话。')
    const page=light?{data:await latest(id)}:await historyPage(id)
    let turns=page.data
    // A second app-server may synthesise "interrupted" for an unfinished
    // Desktop turn. Never accept that as a release or reclaim signal alone.
    if(desktop.has(id)&&turns[0]?.status==='interrupted'){
      const row=verifiedRow??await rowFor(id)
      const event=await readEvent({home:homedir(),path:row.path,id,requireRecentStart:true})
      const type=event?.turnId===turns[0].id?event?.type:null
      if(type!=='turn_aborted'){
        const status=type==='task_started'?'inProgress':'unknown'
        turns=[{...turns[0],status},...turns.slice(1)]
      }
    }
    const head=turns[0]
    const queued=await rpc('thread/queue/list',{threadId:id,limit:1})
    const unresolved=await pending(id,light?undefined:turns)
    const busy=active.get(id)
    const blocked=unresolved?'上次提交仍待核对，请勿重复发送。':
      queued.data.length||queued.nextCursor?'电脑仍有排队消息，请先在电脑上处理。':
      desktop.has(id)&&head?.status==='inProgress'?'桌面正在处理本轮，可先写草稿。':
      desktop.has(id)&&head?.status==='unknown'?'正在核对桌面进度，暂不可发送。':
      !busy && (info.status?.type==='active'||(head&&!done.has(head.status)))?'上一轮状态未确认，暂不可发送。':''
    return {info,turns,nextCursor:page.nextCursor,head,blocked,unresolved}
  }
  async function includeUnread(id,{turns,nextCursor}){
    const target=active.unread(id)?.turnId
    if(!target||!nextCursor||turns.length<12)return turns
    const seen=new Set(turns.map(turn=>turn.id))
    // The completion notification can arrive before history catches up.
    if(seen.has(target)||(!seen.has(newerTurns.get(id))&&!seen.has(active.get(id))))return turns
    const cursors=new Set(),extra=[]
    while(nextCursor&&cursors.size<4&&!cursors.has(nextCursor)&&active.unread(id)?.turnId===target){
      cursors.add(nextCursor)
      const page=await historyPage(id,nextCursor)
      for(const turn of page.data){
        if(seen.has(turn.id))continue
        seen.add(turn.id)
        extra.push(turn)
        if(turn.id===target)return [...turns,...extra]
      }
      nextCursor=page.nextCursor
    }
    return turns
  }
  // References belong to this owner session. Resolve them against the current
  // visible transcript, never against a file name or a path supplied by a browser.
  const previewSecret=randomBytes(32)
  const previewKey=(...parts)=>createHmac('sha256',previewSecret).update(JSON.stringify(parts)).digest('base64url').slice(0,32)
  // Use the same visible items for issuing tokens and checking them on every read.
  async function ownerView(id,turn,previews,refs){
    const view=await publicTurn(turn,()=>undefined,id)
    const publish=(itemId,file)=>{
      const key=previewKey(id,turn.id,itemId,file)
      refs?.set(key,{threadId:id.toLowerCase(),...file})
      return key
    }
    await ownerItems(view,turn,id,previews?publish:undefined)
    return view
  }
  async function transcript(id,cancelled){
    await authorize()
    await rowFor(id)
    const seen=new Set(),cursors=new Set(),turns=[]
    let cursor,bytes=0
    do{
      requireOk(!cancelled?.()&&!cursors.has(cursor)&&cursors.size<500,'无法完整读取会话，请稍后重试。')
      cursors.add(cursor)
      await authorize()
      const page=await historyPage(id,cursor)
      for(const turn of page.data){
        if(seen.has(turn.id))continue
        seen.add(turn.id)
        const view=await ownerView(id,turn,false)
        const items=view.items.filter(i=>i.kind==='user'||i.kind==='answer').map(({kind,text,files,images,replies,questions})=>
          ({kind,text,files,images:images?.map(({alt})=>({alt})),replies,questions}))
        bytes+=Buffer.byteLength(JSON.stringify(items))
        requireOk(bytes<=16*1024*1024,'会话超过 16 MB，未复制不完整的内容。')
        turns.push({id:turn.id,items})
      }
      cursor=page.nextCursor
    }while(cursor)
    await rowFor(id)
    await authorize()
    return {turns:turns.reverse(),complete:true}
  }
  const previewReads=new Map()
  async function previewIndex(id,readers){
    const refs=new Map()
    const cancelled=()=>readers.every(isClosed=>isClosed())
    await authorize()
    if(cancelled())return refs
    await rowFor(id)
    if(cancelled())return refs
    const info=await meta(id)
    requireOk(info?.id===id&&!info.ephemeral,'无法确认原会话。')
    if(cancelled())return refs
    const page=await historyPage(id)
    if(cancelled())return refs
    const turns=await includeUnread(id,{turns:page.data,nextCursor:page.nextCursor})
    for(const turn of turns){
      if(cancelled())break
      if(!turn.items?.some(item=>
        (item?.type==='agentMessage'&&typeof item.text==='string'&&item.text.includes(']'))||
        (item?.type==='userMessage'&&Array.isArray(item.content)&&item.content.some(part=>part?.type==='localImage'||
          (part?.type==='text'&&typeof part.text==='string'&&/\.(diff|patch)"/i.test(part.text))))
      ))continue
      await ownerView(id,turn,true,refs)
    }
    return refs
  }
  async function filePreview(data){
    const id=data.threadId
    await authorize()
    await rowFor(id)
    const thread=await meta(id)
    const view=loaded.has(id)&&!desktop.has(id)?permissions.get(id):undefined
    const result=await codexPreview(data,thread,cursor=>historyPage(id,cursor),view?.access).catch(()=>{
      throw problem('无法预览此文件，请核对助手回复中的链接。',400)
    })
    await authorize()
    requireOk(!view||view===permissions.get(id)&&loaded.has(id)&&!desktop.has(id),'会话权限已变化。')
    return result
  }
  async function image(id,key,cancelled=()=>false){
    if(cancelled())throw problem('图片请求已取消。',409)
    // Share only the in-flight membership check. Never cache bytes or authorizations.
    let batch=previewReads.get(id)
    if(!batch){
      const readers=[cancelled]
      batch={readers,refs:previewIndex(id,readers).finally(()=>previewReads.delete(id))}
      previewReads.set(id,batch)
    }else batch.readers.push(cancelled)
    const file=(await batch.refs).get(key)
    if(!file||cancelled())throw problem('这张图片已不可用。',404)
    const bytes=await (file.diff?readUploadedDiff(file):readLocalImage(file)).catch(()=>undefined)
    const mime=bytes&&(file.diff?'text/plain; charset=utf-8':imageType(bytes))
    if(!mime||cancelled())throw problem('这张图片已不可用。',404)
    await authorize()
    return {bytes,mime}
  }
  async function detail(id,shared=true,previews=false,direct=false,
    {preview=false,knownTurn,stage,canAnswer=shared,canUseFullAccess=true,browser}={}){
    await authorize()
    const row=await rowFor(id)
    stage?.('lookup')
    if(direct&&preview&&desktop.has(id)&&uuid.test(knownTurn)){
      const current=await snapshot(id,true,row)
      await authorize()
      if(current.head?.id===knownTurn&&current.head.status==='completed'&&!current.blocked&&
        !active.has(id)&&!active.unread(id)&&desktop.has(id)&&![...requests.values()].some(r=>r.threadId===id)){
        stage?.('summary')
        return {unchanged:true}
      }
    }
    // Deferred discovery only observes locks. Overlap it with history, and
    // keep the preview read-only if the probe has not finished by render time.
    let writerWarning
    if(direct&&preview){
      writerWarning='pending'
      void desktop.discover(id,true).then(value=>{writerWarning=value},()=>{})
    }else if(direct)writerWarning=await desktop.discover(id)
    stage?.('discover')
    const s=await snapshot(id,false,row)
    const historyTurns=shared?await includeUnread(id,s):s.turns
    stage?.('history')
    const turns=await Promise.all([...historyTurns].reverse().map(async t=>{
      const view=await ownerView(id,t,shared&&previews)
      const activity=t===s.head&&desktop.has(id)&&t.status==='inProgress'?desktopActivity(t):completedActivity(t)
      const edits=changePreview(t,view.items)
      if(edits)view.edits=edits
      if(activity)view.activity=activity
      return view
    }))
    let reviewSupported=shared&&canAnswer&&!desktop.has(id)&&(canUseFullAccess||!fullAccess.has(id))
    let review
    if(reviewSupported){
      const record=await reviews.reconcile(id,s.head).catch(()=>{reviewSupported=false})
      if(record&&s.head){
        const turnId=s.head.id
        const evidence=reviewEvidence(s.head,turns.at(-1))
        const state=record.accepted?'accepted':active.get(id)===turnId||s.head.status==='inProgress'?'tracking':
          evidence.replyId?'pending':'incomplete'
        review={turnId,state,...evidence}
      }
    }
    const measured=loaded.has(id)&&!desktop.has(id)?usage.get(id,s.head?.id):undefined
    const contextUsage=measured===undefined&&row.path?await readContextUsage({home:homedir(),path:row.path,id}):measured
    await authorize()
    stage?.('render')
    // A preview never grants control. A full read must recheck the current
    // writer, account and turn before the UI enables any desktop action.
    const pendingControl=direct&&preview&&(writerWarning==='pending'||desktop.has(id))
    const ownership=pendingControl?{phase:'waiting',canSend:false,message:'正在核对桌面控制权，可先查看消息。'}:
      desktop.has(id)?await desktop.describe(id,s):undefined
    if(ownership&&!pendingControl)await authorize()
    stage?.('control')
    const unreadReply=shared&&active.unread(id)
    const activeId=active.get(id)??null
    const runtime=s.info.status??row.status
    const waiting=ownership?.waitingStatus||(!done.has(s.head?.status)&&runtime?.type==='active'&&activeStatus(runtime.activeFlags))
    const currentRequests=[...requests.values()]
      .filter(request=>request.threadId===id&&request.turnId===activeId)
      .map(request=>{
        const attentionAccess=requestAccess(request,{canAnswer,canUseFullAccess,browser})
        return {...request.view,...(attentionAccess&&{attentionAccess}),
          ...(!canUseFullAccess&&request.view.canAcceptForSession===true&&{canAcceptForSession:false})}
      })
    const collaboration=shared&&previews&&team.view(id,browser)
    const supportsMac=shared&&previews&&browser&&host.platform==='win32'&&!desktop.has(id)&&
      row.cwd&&!isScratch(row.cwd)&&(!loaded.has(id)||team.enabled(id))
    return {turns,...(contextUsage&&{contextUsage}),...(direct&&row.desktopIneligible&&{desktopIneligible:true}),
      ...(fullAccess.has(id)&&{fullAccess:true}),...(collaboration&&{collaboration}),
      ...(supportsMac&&{macVerificationSupported:true}),...(ownership&&{desktop:ownership}),...(shared?{activityRevision:active.revision}:{}),...(unreadReply?{unreadReply}:{}),
      settings:settingsView(s.info,row,canUseFullAccess),
      activeId,requests:currentRequests,
      ...(waiting&&waiting!=='running'&&{waitingStatus:waiting}),
      ...(reviewSupported&&{reviewSupported:true}),...(review&&{review}),
      ...(pendingControl&&{pendingControl:true}),
      blocked:pendingControl?ownership.message:s.blocked||writerWarning,uncertain:s.unresolved}
  }
  async function markRead(id,reply){
    await authorize()
    await rowFor(id)
    await authorize()
    const result=active.markRead(id,reply)
    if(result.cleared)newerTurns.delete(id)
    return result
  }
  function event(method,p){
    const id=p?.threadId,turn=p?.turn
    if(!loaded.has(id))return
    if(method==='thread/status/changed')live.refresh(id)
    if(usage.receive(method,p)&&method!=='thread/closed')live.refresh(id)
    if(method==='thread/settings/updated'){
      if(recordPermissions(id,p.threadSettings))live.refresh(id)
      return
    }
    if(method==='turn/started'&&typeof turn?.id==='string'&&turn.id){
      if(active.has(id)||ended.has(turn.id)||done.has(turn.status))return
      active.set(id,turn.id)
    }
    if(method==='item/completed'&&active.has(id)&&active.get(id)===p.turnId)active.item(id,p.item)
    if(method==='thread/closed'||(active.has(id)&&active.get(id)===(p.turnId??turn?.id)))live.event(method,p)
    if(method==='turn/completed'&&turn?.id&&done.has(turn.status)){
      const current=active.get(id)===turn.id
      if(current)team.end(id,turn.id)
      active.complete(id,turn)
      if(current)reviews.observe(id,turn,true)
      if(current){
        const unread=active.unread(id)
        if(unread&&unread.turnId!==turn.id)newerTurns.set(id,turn.id)
        else newerTurns.delete(id)
      }
      for(const [k,r] of requests)if(r.threadId===id&&r.turnId===turn.id){requests.delete(k);r.reject(problem('任务已结束。'))}
    }
    if(method==='thread/closed'&&!active.has(id)){loaded.delete(id);clearPermissions(id);team.disable(id)}
  }
  function onRequest(method,p){
    const threadId=p?.threadId,turnId=p?.turnId
    requireOk(loaded.has(threadId)&&turnId&&active.get(threadId)===turnId,'无法确认请求来源。')
    if(method==='item/tool/call'&&host.platform==='win32'&&macTools.some(t=>t.name===p.tool))return team.call(p)
    const id=randomUUID()
    const view={id,kind:'approval',title:'',detail:''}
    let requestedPermissions
    if(method==='item/commandExecution/requestApproval'){
      requireOk(!p.additionalPermissions&&!p.networkApprovalContext&&typeof p.cwd==='string'&&p.cwd.length,'此授权需要在电脑上核对。')
      requireOk(typeof p.command==='string'&&p.command.length>0&&p.command.length<=16000,'无法展示完整命令。')
      const choices=p.availableDecisions
      if(choices!=null){
        requireOk(Array.isArray(choices)&&(choices.includes('decline')||choices.includes('cancel')),'请在电脑上处理该审批。')
        view.canAccept=choices.includes('accept')
        view.canAcceptForSession=choices.includes('acceptForSession')
        view.cancelOnly=!choices.includes('decline')
      }
      view.title='允许执行这条命令？'
      view.detail=[p.cwd,p.command,p.reason].filter(Boolean).join('\n')
    }else if(method==='item/permissions/requestApproval'){
      const profile=p.permissions
      requireOk(profile&&typeof profile==='object'&&!Array.isArray(profile)&&
        Object.keys(profile).length&&Object.keys(profile).every(key=>key==='fileSystem'||key==='network')&&
        typeof p.cwd==='string'&&p.cwd.length,'无法确认请求的权限范围。')
      requestedPermissions=structuredClone(profile)
      view.title='授予本轮执行权限？'
      view.detail=[p.reason,p.cwd,p.environmentId,JSON.stringify(requestedPermissions,null,2)].filter(Boolean).join('\n')
      requireOk(view.detail.length<=16000,'无法展示完整权限范围。')
    }else if(method==='item/fileChange/requestApproval'){
      // A path alone cannot establish what would be changed.
      throw problem('暂不支持在手机批准未展示差异的文件变更。')
    }else if(method==='item/tool/requestUserInput'){
      requireOk(p.questions?.length&&p.questions.every(q=>!q.isSecret&&typeof q.id==='string'&&typeof q.question==='string'),'此问题需要回到电脑处理。')
      view.kind='question';view.title='需要你的回答'
      view.questions=p.questions.map(q=>({id:q.id,question:q.question,other:q.isOther===true,
        options:(q.options??[]).map(o=>({label:o.label,description:o.description}))}))
    }else throw problem('暂不支持这类请求。')
    return new Promise((resolve,reject)=>{
      requests.set(id,{view,threadId,turnId,resolve,reject,requestedPermissions})
      live.refresh(threadId)
    })
  }
  function answer(id,data,bridge){
    const q=requests.get(data.requestId)
    requireOk(q&&q.threadId===id&&q.turnId===data.turnId&&active.get(id)===data.turnId,'请求已失效。')
    if(q.browser&&data.accept!==false)requireOk(q.browser===bridge?.browser,'请在发起协作的浏览器中授权。')
    let result
    if(data.forSession!==undefined)requireOk(data.forSession===true&&data.accept===true&&q.view.canAcceptForSession===true,'本次请求不支持会话授权。')
    if(q.view.kind==='approval'){
      requireOk(typeof data.accept==='boolean','请选择同意或拒绝。')
      if(data.accept&&!data.forSession)requireOk(q.view.canAccept!==false,'本次请求不支持单次批准。')
      if(q.requestedPermissions){
        result={permissions:data.accept?q.requestedPermissions:{},scope:'turn'}
      }else{
        result={decision:data.forSession?'acceptForSession':data.accept?'accept':q.view.cancelOnly?'cancel':'decline'}
      }
    }else{
      const answers=Object.create(null)
      for(const item of q.view.questions){
        const value=data.answers?.[item.id]
        requireOk(typeof value==='string'&&value.trim().length&&value.length<=10000,'请填写每个问题。')
        requireOk(!item.options.length||item.other||item.options.some(o=>o.label===value),'请从可用选项中选择。')
        answers[item.id]={answers:[value]}
      }
      result={answers}
    }
    requests.delete(q.view.id);q.resolve(result);live.refresh(id);return {state:'accepted'}
  }
  async function ensureWriter(id,row,s,bridge){
    if(!loaded.has(id)){
      const owners=await host.owners(id)
      requireOk(!owners.length&&s.info.status?.type==='notLoaded','该会话仍由其他进程占用。')
      const params={threadId:id,excludeTurns:true}
      if(s.info.model)params.model=s.info.model
      if(s.info.reasoningEffort)params.config={model_reasoning_effort:s.info.reasoningEffort}
      if(row.cwd)params.cwd=row.cwd
      if(bridge&&host.platform==='win32')params.dynamicTools=macTools
      clearPermissions(id)
        usage.forget(id)
      const result=await rpc('thread/resume',params)
      requireOk(result.thread?.id===id,'未恢复原会话。')
      const view=recordPermissions(id,result)
      loaded.add(id)
      if(host.platform==='darwin'&&!verificationThreads.has(id)){
        // Keep permissions locked while the creation marker is checked. Older
        // verification threads can be identified by their original prompt.
        verificationThreads.add(id)
        let protectedThread=await isVerification(id)
        if(!protectedThread&&view?.access==='read-only'&&view.approval==='never'){
          const first=(await rpc('thread/turns/list',{threadId:id,sortDirection:'asc',itemsView:'full',limit:1})).data[0]
          const prefix=verificationPrompt('','').split('预期提交')[0]
          protectedThread=first?.items?.some(item=>item.type==='userMessage'&&item.content?.some(part=>
            part.type==='text'&&part.text?.startsWith(prefix)))
        }
        if(!protectedThread)verificationThreads.delete(id)
      }
      if(params.dynamicTools)team.enable(id)
      else team.disable(id)
    }
    return verifyWriter(id)
  }
  async function verifyWriter(id){
    const writer=await host.owners(id)
    requireOk(loaded.has(id)&&writer.length===1&&writer[0]===client.pid,'无法确认 Web 主控，已暂停写入。')
  }
  async function updateSettings(id,row,data,recheck,bridge,stage,canUseFullAccess){
    const permissionWrite=changesPermissions(data)
    if(permissionWrite)requireOk(canUseFullAccess,'此权限仅限直连主控页面。')
    const options=await validateOptions(data,models).catch(error=>{throw problem(error.message,error.statusCode)})
    requireOk(Object.values(options).some(value=>value!==undefined),'请选择要修改的设置。')
    if(permissionWrite)requireOk(options.sandboxPolicy||options.approvalPolicy,'请选择要修改的权限设置。')
    if(!loaded.has(id)){
      requireOk(!permissionWrite,'请先在 Web 中恢复会话。')
      requireOk(await desktop.webAllowed(),'无法确认桌面身份，请先核对电脑主控状态。')
      const unloaded=await snapshot(id,true,row)
      requireOk(!unloaded.blocked,unloaded.blocked)
      requireOk((unloaded.head?.id??null)===data.expectedTurnId,'会话已更新，请重新核对。')
      await ensureWriter(id,row,unloaded,bridge)
    }
    await recheck?.()
    await authorize()
    const now=await snapshot(id,true,row)
    requireOk(!now.blocked,now.blocked)
    requireOk(now.info.status?.type==='idle'&&(now.head?.id??null)===data.expectedTurnId,'会话状态变化，请重新核对。')
    requireOk(await desktop.webAllowed(),'无法确认桌面身份，请先核对电脑主控状态。')
    stage?.('desktop')
    const writer=await host.owners(id)
    requireOk(loaded.has(id)&&!active.has(id)&&!desktop.has(id)&&writer.length===1&&writer[0]===client.pid,
      '当前会话的控制权已变化。')
    requireOk(canUseFullAccess||!fullAccess.has(id),'此权限仅限直连主控页面。')
    const before=settingsView(now.info,row,canUseFullAccess)
    if(permissionWrite){
      requireOk(before.canChangeAccess,'当前会话无法修改执行权限。')
      requireOk(typeof data.version==='string'&&data.version===before.version,'会话权限已变化，请刷新设置。')
    }
    const matches=view=>(data.model===undefined||view.model===data.model)&&
      (data.effort===undefined||view.reasoningEffort===data.effort)&&
      (data.access===undefined||view.access===data.access)&&
      (data.approval===undefined||view.approval===data.approval)
    if(!permissionWrite&&matches(before))return {state:'confirmed',settings:before}
    const previousPermissions=permissions.get(id), previousFull=fullAccess.has(id)
    if(permissionWrite){
      // Until the applied policy is known, bar delegated writes even if the
      // request lost its acknowledgement.
      permissions.delete(id)
      fullAccess.add(id)
    }
    try{await rpc('thread/settings/update',{threadId:id,...options})}
    catch(error){
      if(permissionWrite&&loaded.has(id)&&!permissions.has(id)&&(error.dispatched===false||Number.isInteger(error.rpcCode))){
        if(previousPermissions)permissions.set(id,previousPermissions)
        if(!previousFull)fullAccess.delete(id)
      }
      throw error
    }
    if(permissionWrite&&!permissions.has(id)){
      // The RPC acknowledgement is empty. An already loaded thread can be
      // queried explicitly when the settings notification has not arrived.
      await recheck?.()
      const owner=await host.owners(id)
      requireOk(loaded.has(id)&&!active.has(id)&&!desktop.has(id)&&owner.length===1&&owner[0]===client.pid,
        '当前会话的控制权已变化。')
      const current=await rpc('thread/resume',{threadId:id,excludeTurns:true})
      requireOk(current.thread?.id===id&&loaded.has(id),'无法确认当前会话设置。')
      if(!permissions.has(id)&&recordPermissions(id,current))live.refresh(id)
    }
    for(let n=0;n<20;n++){
      const next=await meta(id)
      requireOk(next?.id===id&&loaded.has(id)&&!desktop.has(id),'无法确认当前会话设置。')
      const settings=settingsView(next,row,canUseFullAccess)
      if(matches(settings)){
        await authorize()
        await recheck?.()
        return {state:'confirmed',settings}
      }
      if(permissionWrite&&permissions.has(id)&&!matches({...settings,model:data.model,reasoningEffort:data.effort}))break
      await delay(120)
    }
    throw problem('尚未确认设置变更，请核对当前设置。')
  }
  async function action(id,data,recheck,bridge,stage,canUseFullAccess=true){
    await authorize()
    requireOk(!creating.has(id),'新会话仍在创建，请稍候。')
    validateOwnerFiles(data.files)
    if(data.files!==undefined)requireOk(['send','steer'].includes(data.action),'此操作不支持附件。')
    if(data.action==='rename'){
      if(Object.keys(data).length!==2 || !Object.hasOwn(data,'name'))throw problem('请输入会话名称。',400)
      const name=threadName(data.name)
      const row=await rowFor(id)
      if(row.attachedToThreadId!=null)throw problem('当前账号无法访问该会话。',404)
      if(row.name===name)return {state:'confirmed',name}
      requireOk(!desktop.has(id)&&!active.has(id),'请在 Web 主控下结束当前执行后再修改名称。')
      requireOk(await desktop.webAllowed(),'无法确认桌面状态，请核对控制权。')
      const ownedByWeb=loaded.has(id)
      const writers=await host.owners(id)
      requireOk(Array.isArray(writers)&&(ownedByWeb
        ? ['idle','notLoaded'].includes(row.status?.type)&&Number.isSafeInteger(client.pid)&&writers.length===1&&writers[0]===client.pid
        : row.status?.type==='notLoaded'&&writers.length===0),'无法确认当前会话可修改名称。')
      await authorize()
      requireOk(!desktop.has(id)&&!active.has(id)&&loaded.has(id)===ownedByWeb,'会话控制权已变化，请刷新。')
      return setThreadName(name,
        ()=>rpc('thread/name/set',{threadId:id,name}),
        async()=>{
          await authorize()
          const updated=await rowFor(id)
          await authorize()
          return updated.attachedToThreadId==null ? updated.name : null
        })
    }
    if(data.action==='pin'){
      requireOk(!desktop.has(id),'请先接回会话再调整置顶。')
      return setOwnerPin({client,id,pinned:data.pinned,authorize,rowFor,host,loaded,active,webAllowed:desktop.webAllowed})
    }
    const row=await rowFor(id)
    const kind=data.action
    const resume=kind==='resume'
    if(resume)requireOk(Object.keys(data).every(key=>['action','clientId','expectedTurnId'].includes(key))&&
      typeof data.expectedTurnId==='string'&&data.expectedTurnId,'继续执行参数无效。')
    if(kind==='desktop')requireOk(!row.desktopIneligible,'无法确认此会话由当前账号创建，请继续在 Web 中使用。')
    const feedback=data.reviewOf!==undefined
    if(feedback||data.review!==undefined||kind==='review'){
      requireOk(!desktop.has(id)&&data.desktop===undefined&&!active.has(id),'请在 Web 主控下核对任务状态。')
      requireOk(kind==='review'||kind==='send'&&(data.review===undefined||data.review===true),'验收操作无效。')
      if(feedback||kind==='review'){
        const turnId=data.expectedTurnId
        const record=await reviews.get(id)
        requireOk(record?.turnId&&record.turnId===turnId&&!record.accepted,'验收轮次已变化，请刷新。')
        const state=await snapshot(id)
        const head=state.head
        requireOk(!state.blocked&&head?.id===turnId&&head.status==='completed'&&!head.error&&!active.has(id)&&
          reviewEvidence(head,await ownerView(id,head,false)).replyId,'当前没有可验收的最终答复。')
        if(kind==='review'){
          requireOk(data.decision==='accept'&&!feedback&&!data.review,'验收操作无效。')
          await recheck?.()
          await authorize()
          const now=await snapshot(id,true)
          requireOk(!now.blocked&&!active.has(id)&&!desktop.has(id)&&now.head?.id===turnId&&now.head.status==='completed',
            '任务已变化，请重新核对。')
          await reviews.accept(id,turnId)
          active.revision++
          live.refresh(id)
          return {state:'confirmed'}
        }
        requireOk(data.reviewOf===turnId&&typeof data.text==='string'&&data.text.trim()&&!data.files,'请填写本轮修改意见。')
      }
    }
    stage?.('lookup')
    if(kind==='desktop'||kind==='reclaim'||data.desktop!==undefined||desktop.has(id)){
      requireOk(!resume,'桌面托管会话不支持继续执行，请先接回 Web。')
      requireOk(data.files===undefined,'桌面模式不支持附件。')
      try{
        const result=await desktop.action(id,data,recheck,stage)
        if(!loaded.has(id))clearPermissions(id)
        return result
      }
      catch(error){
        if(kind==='send'&&data.desktop===true&&!error.uncertain&&(error.publicMessage||error.notDispatched))
          return {state:'rejected',message:error.publicMessage||'桌面暂时无法接收消息，已保留草稿。'}
        throw error
      }
    }
    const current=active.get(id)
    if(['steer','interrupt','answer'].includes(kind)){
      requireOk(current&&current===data.turnId,'执行轮次已变化，请核对后再操作。')
      const pids=await host.owners(id)
      requireOk(pids.length===1&&pids[0]===client.pid,'当前会话的控制权已变化。')
      if(kind==='answer')return answer(id,data,bridge)
      if(kind==='interrupt'){
        await rpc('turn/interrupt',{threadId:id,turnId:current})
        return {state:'requested',turnId:current}
      }
    }else requireOk(['send','resume','settings'].includes(kind)&&!current,'正在执行，请使用追加或停止。')
    if(kind==='settings')return updateSettings(id,row,data,recheck,bridge,stage,canUseFullAccess)
    const verifyMessage=async()=>requireOk(await desktop.webAllowed({retryProbe:true}),
      '消息未发送。无法确认桌面身份，请核对电脑端账号和主控状态后重试。')
    await verifyMessage()
    stage?.('desktop')
    if(!resume)requireOk(typeof data.text==='string'&&(data.text.trim()||data.files?.length)&&data.text.length<=100000,'消息为空或过长。')
    // Resume needs a preflight snapshot. An existing writer checks only the state after the lock probe.
    const before=kind==='steer'||!loaded.has(id)?await snapshot(id,true):undefined
    if(kind!=='steer'){
      if(before){
        requireOk(!before.blocked,before.blocked)
        requireOk((before.head?.id??null)===data.expectedTurnId,'会话已更新，已保留草稿。')
        if(resume)requireOk(before.head?.status==='interrupted','当前没有可继续的中断轮次。')
        await ensureWriter(id,row,before,bridge)
      }else await verifyWriter(id)
      requireOk(canUseFullAccess||!fullAccess.has(id),'此权限仅限直连主控页面。')
    }else requireOk(!before.unresolved,'上次提交结果待确认。')
    await authorize()
    if(kind!=='steer'){
      const now=await snapshot(id,true)
      if(!before){
        requireOk(!now.blocked,now.blocked)
        requireOk((now.head?.id??null)===data.expectedTurnId,'会话已更新，已保留草稿。')
      }
      requireOk(loaded.has(id)&&!now.blocked&&!active.has(id)&&now.info.status?.type==='idle'&&(now.head?.id??null)===data.expectedTurnId,'会话状态变化，请重新核对。')
      if(resume)requireOk(now.head?.status==='interrupted','当前没有可继续的中断轮次。')
    }
    const checkTurn=()=>requireOk(loaded.has(id)&&active.get(id)===current,'执行轮次已变化，请核对后重试。')
    stage?.('writer')
    checkTurn()
    requireOk(typeof data.clientId==='string'&&uuid.test(data.clientId),'消息编号无效。')
    const prepared=resume?{input:[]}:await prepareInput(uploadStore,id,data,async()=>{
      await recheck?.()
      await rowFor(id)
      const pids=await host.owners(id)
      requireOk(pids.length===1&&pids[0]===client.pid,'当前会话的控制权已变化。')
      await verifyMessage()
      const now=await snapshot(id,true)
      if(kind==='steer'){
        requireOk(!now.unresolved&&now.head?.id===current&&now.head.status==='inProgress','执行轮次已变化，请核对后重试。')
      }else{
        requireOk(!now.blocked&&now.info.status?.type==='idle'&&(now.head?.id??null)===data.expectedTurnId,'会话状态变化，请重新核对。')
      }
      await authorize()
      checkTurn()
    })
    const track=kind==='send'&&(data.review===true||feedback)
    try{await reserve(id,data.clientId)}
    catch(error){
      await prepared.discard?.()
      throw error
    }
    if(track){
      try{
        await reviews.prepare(id,data.clientId)
        await recheck?.()
        await authorize()
        checkTurn()
      }catch(error){
        await reviews.cancel(id,data.clientId).catch(()=>{})
        await unlink(pendingFile(id)).catch(()=>{})
        await prepared.discard?.()
        throw error.publicMessage?error:problem('无法记录验收任务，消息未发送。',503)
      }
    }
    const args={threadId:id,clientUserMessageId:data.clientId,input:prepared.input}
    stage?.('reserve')
    try{
      if(kind==='send'||resume)team.bind(id,row.cwd,bridge)
      const result=kind==='steer'?await rpc('turn/steer',{...args,expectedTurnId:current}):await rpc('turn/start',args)
      const turnId=kind==='steer'?result.turnId:result.turn?.id
      requireOk(turnId&&(kind!=='steer'||turnId===current),'尚未确认消息是否已送达。')
      if(!ended.has(turnId))active.set(id,turnId)
      if(track)await reviews.bind(id,data.clientId,turnId).catch(()=>{})
      else if(kind==='send'||resume)reviews.observe(id,{id:turnId,status:'inProgress'})
      await unlink(pendingFile(id)).catch(()=>{})
      ambiguous.delete(id)
      stage?.('ack')
      return {state:'accepted',turnId}
    }catch(e){
      if(e.dispatched===false||Number.isInteger(e.rpcCode)){
        if(track)await reviews.cancel(id,data.clientId).catch(()=>{})
        await unlink(pendingFile(id)).catch(()=>{})
        await prepared.discard?.()
        throw problem(Number.isInteger(e.rpcCode)?'当前轮次拒绝了操作，请核对后再试。':'消息未发送，请核对后再试。')
      }
      ambiguous.add(id)
      throw Object.assign(problem('未能确认提交结果，请勿重复发送。'),{uncertain:true})
    }
  }
  async function canRelease({preserveDesktop=false}={}){
    requireOk(!active.size&&!requests.size,'任务或请求还未结束。请等待完成，或在原会话中停止。')
    await desktop.checkRelease(preserveDesktop)
    for(const id of loaded){
      const t=await meta(id)
      requireOk(['idle','notLoaded'].includes(t.status?.type),'尚未确认所有任务结束。')
      if(ambiguous.has(id))requireOk(!await pending(id,await history(id)),'仍有待核对的消息。')
    }
    requireOk(!active.size&&!requests.size,'仍有任务运行。')
  }
  function dispose(){
    usage.clear()
    team.dispose()
    live.dispose()
    active.dispose()
    newerTurns.clear()
    for(const q of requests.values())q.reject(problem('会话已关闭。'))
    requests.clear()
  }
  const accountInfo=()=>ownerAccount({client,account,authorize})
  async function verificationResult(key){
    const receipt=await verificationReceipt(key)
    if(receipt?.state!=='accepted')return {state:'unconfirmed'}
    const turn=await reviewHead(receipt.threadId)
    await authorize()
    return macResult(receipt,turn)
  }
  const {create,creation,projects,verification,isVerification,verificationReceipt,creating,manageProject,isScratch}=ownerCreation({
    client,account,host,authorize,lookup,directory,models,projectOptions,team,inspectCollaborationRevision,
    loaded,active,ended,ambiguous,fullAccess,recordPermissions,verificationThreads,rowFor,reserveFirst:reserve,uploadStore,webAllowed:desktop.webAllowed,reviews,
    async clearFirst(id,key){
      const value=await readFile(pendingFile(id),'utf8').catch(()=>null)
      if(value===key)await unlink(pendingFile(id)).catch(()=>{})
    }})
  return {currentAccountOnly,fullAccess,create,creation,projects,verification,verificationResult,manageProject,list,detail,transcript,image,filePreview,markRead,models,accountInfo,listen,action,event,onRequest,canRelease,dispose,loaded,active,
    restoreDesktop:desktop.restore,desktopIds:desktop.ids,browserTools:createBrowserTools(client,loaded,authorize),pushRequests,
    get activityRevision(){return active.revision}}
}
