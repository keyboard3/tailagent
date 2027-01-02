import {inspection,inspectHermes} from '../../src/hermes-inspection.mjs'
import {providerRequest,validProviderRequest,manageProviders} from '../../src/hermes-providers.mjs'
import {hermesNotice,hermesWaitKind,rememberDesktopActivity,projectHermesQuestion,recoverHermesTarget,
  validHermesAnswer,answerHermesQuestion,validHermesSteer,projectHermesSteer,steerHermes} from '../../src/hermes-activity.mjs'
import {filePreview} from '../../src/file-preview.mjs'
import {createUploadStore} from './uploads.mjs'
import {requestPermission,clearPermissions,decidePermission,requestHermesPermission,
  hermesPermissionUpdate,permissionNotice} from '../../src/acp-permissions.mjs'
import {peerText} from './attachment-text.mjs'
import {createHermesImages} from './hermes-images.mjs'
import {imageArchive,imageActions,validateImageAction,withoutHermesImagePaths} from './hermes-image-access.mjs'
import {preparePlatformInput,rememberAttachmentReceipt,projectAttachmentReceipts} from './platform-upload.mjs'
import {createHash,randomUUID} from 'node:crypto'
import {isAbsolute,basename,join} from 'node:path'
import {homedir} from 'node:os'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {discoverPlatforms} from './platform-discovery.mjs'
import {createOwnerClient} from './owner-client.mjs'
import {createDeepSeekArchive,createDeepSeekHistory} from './deepseek-history.mjs'

import {createProjectFolders} from './project-folders.mjs'
import {availableAgy,queryAgy} from './agy-query.mjs'
import {updateAcpInfo,capabilities} from './platform-capabilities.mjs'

const names=['hermes','deepseek','antigravity']
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{publicMessage:message,statusCode})}
const key=(...values)=>createHash('sha256').update(JSON.stringify(values)).digest('base64url')
const valid=value=>typeof value==='string'&&value.length>0&&value.length<=1024&&!/[\x00-\x1f]/.test(value)
const root=fileURLToPath(new URL('../.local/workspaces/',import.meta.url))
const summary=s=>({id:s.id,title:s.title,project:basename(s.cwd),projectKey:key('project',s.cwd),
  updatedAt:s.updatedAt,running:!!s.run,unreadReply:s.unreadReply})
const publicPhases=new Set(['正在处理','正在思考','正在回答','正在使用工具','正在停止','等待在 Hermes 中确认',
  '正在运行命令','正在搜索网页','正在读取文件','正在编辑文件','正在搜索文件','正在委派任务','正在查看图片','正在调用工具'])
function overviewRow(p,row){
  const session=p.sessions.get(row.sessionId)
  const current=!p.desktop&&session?.id===row.id?session:row
  const activity=p.activity.get(row.id)
  const running=!!(p.desktop?(activity?.running??row.running):current.run)
  const phase=p.desktop?activity?.phase:current.phase
  const tools=p.desktop?activity?.tools:current.tools?.size
  return {id:row.id,title:current.title,unreadReply:p.desktop?p.sessions.get(row.id)?.unreadReply:current.unreadReply,project:p.desktop?row.project:basename(current.cwd),running,
    updatedAt:Number.isFinite(current.updatedAt)?current.updatedAt:undefined,
    pinned:typeof row.pinned==='boolean'?row.pinned:undefined,
    ...(!row.channel&&activity?.waitKind&&{attention:'waitingHermes',waitKind:activity.waitKind}),
    phase:running?(publicPhases.has(phase)?phase:'正在处理'):undefined,
    tools:running&&Number.isInteger(tools)&&tools>=0&&tools<=4096?tools:undefined}
}
function enrich(row,metadata){
  if(valid(metadata?.title))row.title=metadata.title.slice(0,120)
  if(Number.isFinite(metadata?.updatedAt))row.updatedAt=metadata.updatedAt
}
const liveAccess=access=>!access.proxy&&typeof access.authorize==='function'
function advance(s){
  s.revision++
  s.wake?.()
}
function waitForUpdate(s){
  // Register synchronously with the revision check. Concurrent readers share one timer.
  return s.pendingUpdate??=new Promise(resolve=>{
    const timer=setTimeout(()=>s.wake(),400)
    s.wake=()=>{
      clearTimeout(timer)
      s.pendingUpdate=s.wake=undefined
      resolve()
    }
  })
}
const snapshot=s=>({...summary(s),info:s.info,messages:s.messages,revision:s.revision,notice:permissionNotice(s),
  ...(s.hermesControls?.size && {waiting:true}),
  ...(s.permissions?.length&&{permission:s.permissions[0].view}),
  ...(s.modelConfig&&{modelOptions:[...s.modelConfig.choices.values()],
    modelValue:s.modelConfig.choices.has(s.modelConfig.value)?s.modelConfig.value:undefined}),
  ...(s.effortConfig&&{effortOptions:[...s.effortConfig.choices.values()].map(({value,label})=>({value,label})),
    effortValue:s.effortConfig.choices.has(s.effortConfig.value)?s.effortConfig.value:undefined}),
  phase:s.permissions?.length?'等待工具审批':s.run?s.phase:'',tools:s.tools.size,activity:[...s.tools.values()].slice(-12),
  partial:s.partial,stop:s.stop,runId:s.cancelling?undefined:s.runId})
function append(s,role,text){
  if(typeof text!=='string'||!text)return
  const last=s.messages.at(-1)
  if(last?.role===role&&!s.separate)last.text+=text
  else s.messages.push({role,text})
  s.separate=false
  s.length+=text.length
  while(s.messages.length>1&&(s.messages.length>400||s.length>800000)){
    s.length-=s.messages.shift().text.length;s.partial=true
  }
  if(s.length>800000){s.messages[0].text=s.messages[0].text.slice(-800000);s.length=800000;s.partial=true}
}
function acpTime(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT/.test(value))return
  const ms=Date.parse(value)
  if(Number.isFinite(ms))return Math.floor(ms/1000)
}
function update(s,u){
  if(!u||!s)return
  switch(u.sessionUpdate){
    case 'user_message_chunk':
      if(s.replaying&&u.content?.type==='text')append(s,'user',u.content.text)
      break
    case 'agent_message_chunk':
      if(u.content?.type==='text'){
        append(s,'answer',u.content.text)
        if(s.run&&u.content.text?.trim())s.answer=s.messages.at(-1)
      }
      s.phase='正在回答';break
    case 'agent_thought_chunk':s.phase='正在思考';break
    case 'tool_call':
    case 'tool_call_update':
      if(!s.run||!valid(u.toolCallId))return
      const tool=s.tools.get(u.toolCallId)
      if((tool&&tool.state!=='running')||(!tool&&s.tools.size>=4096))return
      // Interim text before a tool is not a final answer.
      s.answer=undefined
      s.separate=true
      const state=u.status==='completed'?'done':['failed','cancelled','canceled'].includes(u.status)?'failed':'running'
      // Provider titles, input and output may contain private content.
      s.tools.set(u.toolCallId,{name:'调用工具',state})
      s.phase=[...s.tools.values()].some(t=>t.state==='running')?'正在使用工具':'正在处理'
      break
    case 'session_info_update':
      if(valid(u.title))s.title=u.title.slice(0,120)
      s.updatedAt=acpTime(u.updatedAt)??s.updatedAt
      break
    default:return
  }
  if(s.cancelling)s.phase=s.cancelling==='unknown'?'停止结果待核对':'正在停止'
  advance(s)
}

export function createPlatforms({discover=discoverPlatforms,runAgy,makeClient=createOwnerClient,makeHistory=createDeepSeekHistory,workspace=root,home=homedir(),projectRoots,uploadStore=createUploadStore(),imageStore=createHermesImages()}={}){
  const instances=new Map(),paused=new Set()
  let closed=false,config,discovery,expires=0
  async function installed(force){
    if(!force&&config&&Date.now()<expires)return config
    discovery??=discover().then(found=>{config=found;expires=Date.now()+30000;return found}).finally(()=>{discovery=undefined})
    return discovery
  }
  async function connect(name,entry,scope){
    const cwd=join(workspace,name)
    await mkdir(cwd,{recursive:true,mode:0o700})
    const p={cwd,name,scope,channels:new Map(),rows:new Map(),sessions:new Map(),previews:new Map(),activity:new Map(),revision:0,epoch:randomUUID()}
    if(name==='hermes'&&entry.desktop){
      const bridge=makeClient({...entry.desktop,cwd,
        onEvent(method,state){
          if(p.client!==bridge||method!=='session/activity'||!valid(state?.sessionId))return
          const id=key(name,'gateway',state.sessionId)
          if(p.rows.has(id)||p.sessions.has(id))rememberDesktopActivity(p,id,state)
        },
        onExit(){if(p.client===bridge)p.dead=true}
      })
      try{
        const hello=await bridge.start()
        p.client=bridge
        p.desktop=true
        if(name==='hermes'&&hello?.imageArchive===true)
          p.archive=await imageArchive(p,imageStore).catch(()=>undefined)
        return p
      }catch{
        void bridge.close().catch(()=>{})
        p.fallback=true
        p.fallbackReason='gateway'
      }
    }
    const client=makeClient({...entry,cwd,
      onEvent(method,data){
        if(method!=='session/update')return
        const s=p.sessions.get(data?.sessionId)
        if(s?.hermesControls&&['tool_call','tool_call_update'].includes(data.update?.sessionUpdate)&&
           hermesPermissionUpdate(s,data.update))return
        if(!s&&p.opening&&valid(data?.sessionId)&&p.opening.length<32&&
           ['config_option_update','usage_update'].includes(data.update?.sessionUpdate)){
          p.opening.push({id:data.sessionId,update:data.update})
          return
        }
        if(s&&['config_option_update','usage_update'].includes(data.update?.sessionUpdate)){
          if(updateAcpInfo(s,data.update,p.name)!==false)advance(s)
        }else if(s&&(s.run||s.replaying))update(s,data.update)
      },
      onRequest(method,data){
        if(method!=='session/request_permission')return
        if(name==='hermes')return requestHermesPermission(p.dead?undefined:p.sessions.get(data?.sessionId),data)
        if(name==='antigravity'){
          const s=p.sessions.get(data?.sessionId)
          if(s){
            s.notice='本次工具请求未授权，请在原平台处理。'
            if(s.run&&!s.cancelling)s.phase='工具请求未授权'
            advance(s)
          }
          return {outcome:{outcome:'cancelled'}}
        }
        return requestPermission(p.dead?undefined:p.sessions.get(data?.sessionId),data)
      },
      onExit(){
        p.dead=true
        for(const s of p.sessions.values()){clearPermissions(s);s.wake?.()}
      }
    })
    p.client=client
    try{
      const hello=await client.start()
      if(hello?.protocolVersion!==1)fail('平台协议版本不兼容。')
      const caps=hello.agentCapabilities??{}
      // An absent ACP image flag defaults to false. Malformed declarations
      // must not cause a local path to be sent instead of native image data.
      const {promptCapabilities:prompts={}}=caps
      if(prompts&&typeof prompts==='object'&&!Array.isArray(prompts)){
        p.image=prompts.image===undefined?false:prompts.image
      }
      p.replay=caps.loadSession===true
      p.canList=!!caps.sessionCapabilities?.list
      p.canResume=!!caps.sessionCapabilities?.resume
      if(name==='deepseek'){
        const dir=entry.env?.DSH_HOME||join(home,'.dsh')
        if(isAbsolute(dir)){
          p.archivedIds=createDeepSeekArchive(dir)
          if(p.canList&&!p.replay)p.history=makeHistory(dir)
        }
      }
      return p
    }catch(error){void client.close().catch(()=>{});throw error}
  }
  function describe(p,raw){
    if(!valid(raw?.sessionId)||!valid(raw.cwd)||!isAbsolute(raw.cwd)||/^[\\/]{2}/.test(raw.cwd))return
    const id=key(p.name,raw.sessionId,raw.cwd)
    return {id,sessionId:raw.sessionId,cwd:raw.cwd,updatedAt:acpTime(raw.updatedAt),title:valid(raw.title)?raw.title.slice(0,120):
      (basename(raw.cwd)||'会话')+' · '+id.slice(0,6)}
  }
  function visibleAnswer(state){
    return Array.isArray(state.messages)&&state.messages.some(m=>m.role==='answer'&&typeof m.text==='string'&&m.text.trim())
  }
  function trackAdmission(p,s,state,submitted=false){
    const canonical=state.canonicalSessionId??state.sessionId
    if(s.canonical!==canonical)fail('会话已变化，请重新打开。')
    s.run=!!(state.running&&state.owned)
    const admission=s.run&&valid(state.admission)?state.admission:undefined
    if(!admission||admission!==s.admission){
      s.runId=admission?randomUUID():undefined
      s.cancelling=false
    }
    s.admission=admission
    if(s.unknown&&s.run&&state.unconfirmed===false)s.unknown=false
    if(state.unconfirmed)s.unknown=true
    // Only the gateway's current turn can be tied to a visible transcript.
    if(s.unreadReply&&(submitted||(!s.unknown&&Array.isArray(state.messages)&&
       (s.unreadAdmission!==state.completedAdmission||!visibleAnswer(state))))){
      s.unreadReply=undefined
      s.unreadAdmission=undefined
    }
    if(submitted){
      const receipt=state.submittedAdmission??admission
      s.pendingReply=valid(receipt)&&!s.unknown?receipt:undefined
    }
    if(s.unknown||state.stop||(admission&&s.pendingReply!==admission))
      s.pendingReply=undefined
    if(s.pendingReply&&s.pendingReply===state.completedAdmission&&!s.run&&visibleAnswer(state)){
      s.unreadReply=randomUUID()
      s.unreadAdmission=s.pendingReply
      s.pendingReply=undefined
    }
    // A terminal receipt may arrive before its transcript. Stop polling if
    // no matching evidence appears after the run has ended.
    if(s.run||!s.pendingReply)s.finishedAt=undefined
    else{
      s.finishedAt??=Date.now()
      if(state.terminalAdmission===s.pendingReply||Date.now()-s.finishedAt>=60000)
        s.pendingReply=undefined
    }
    s.revision=state.revision
    for(const [id,session] of p.sessions){
      if(session===s&&p.rows.has(id)){
        rememberDesktopActivity(p,id,state)
        p.rows.get(id).running=p.activity.get(id)?.running??state.running
      }
    }
  }
  function visibleRows(p){
    const archived=p.archivedIds?.()
    const rows=[...p.rows.values()]
    return archived?.size?rows.filter(row=>row.run||!archived.has(row.sessionId)):rows
  }
  function listing(p){
    const base={epoch:p.epoch,more:!!p.cursor}
    if(p.desktop)return {...base,replay:true,desktop:true,
      rows:[...p.rows.values()].map(({sessionId,...row})=>({...row,unreadReply:p.sessions.get(row.id)?.unreadReply}))}
    return {...base,replay:p.replay,rows:visibleRows(p).map(summary),fallback:p.fallback,fallbackReason:p.fallbackReason}
  }
  function markChannel(p,row,channel){
    if(channel&&!p.channels.has(row.id))p.channels.set(row.id,channel)
    const label=p.channels.get(row.id)
    if(label&&!row.channel){
      row.channel=label
      row.title='【'+label+'】'+row.title
    }
  }
  function catalog(p,page,more){
    const rows=more?new Map(p.rows):new Map()
    for(const {sessionId,title,project,projectKey,running,pinned,ts,channel} of page.rows){
      if(!valid(sessionId))continue
      const id=key(p.name,'gateway',sessionId)
      const row={id,sessionId,title,project,projectKey,running,pinned,updatedAt:ts}
      markChannel(p,row,channel)
      rows.set(id,row)
    }
    for(const [id,s] of p.sessions){
      if(!rows.has(id)&&p.rows.has(id)&&(s.created||s.run||s.pendingReply||s.unreadReply||page.cursor))
        rows.set(id,p.rows.get(id))
      if(rows.has(id)){
        if(s.row.id===id)s.row=rows.get(id)
        if(s.run)rows.get(id).running=true
      }
    }
    p.rows=rows
    p.cursor=page.cursor
    p.paged=more
    p.catalogAt=Date.now()
  }
  async function reconcile(p,s,isCurrent){
    const state=await p.client.request('read',{sid:s.row.sessionId})
    if((isCurrent&&!isCurrent())||state.sessionId!==s.row.sessionId||state.unchanged)return
    trackAdmission(p,s,state)
    s.refresh=true
  }
  async function list(p,more){
    if(p.desktop){
      if(more&&!p.cursor)return listing(p)
      const page=p.firstPage??await p.client.request('catalog',{cursor:more?p.cursor:undefined})
      p.firstPage=undefined
      catalog(p,page,more)
      const active=new Set(page.rows.filter(row=>row.running).map(row=>row.sessionId))
      for(const s of new Set(p.sessions.values())){
        if((s.run||s.pendingReply)&&!active.has(s.row.sessionId))await reconcile(p,s)
      }
      return listing(p)
    }
    const rows=more?new Map(p.rows):new Map()
    if(p.canList&&(!more||p.cursor)){
      const page=await p.client.request('session/list',more?{cursor:p.cursor}:{})
      if(!Array.isArray(page?.sessions))fail('平台会话列表格式异常。')
      const batch=page.sessions.slice(0,200).map(raw=>describe(p,raw)).filter(Boolean)
      // The active platform selects eligible IDs and workspaces. Disk cannot add a session.
      const unique=new Map()
      for(const row of batch)unique.set(row.sessionId,unique.has(row.sessionId)?null:row)
      const extras=p.history?await p.history.metadata([...unique.values()].filter(Boolean)).catch(()=>null):null
      for(const row of batch){
        if(unique.get(row.sessionId))enrich(row,extras?.get(row.sessionId))
        rows.set(row.id,row)
      }
      p.cursor=valid(page.nextCursor)?page.nextCursor:undefined
    }
    // ACP omits attached sessions. A detached disk preview is never a membership grant.
    for(const id of p.previews.keys())if(!rows.has(id))p.previews.delete(id)
    for(const s of p.sessions.values())rows.set(s.id,s)
    p.rows=rows
    return listing(p)
  }
  function refresh(slot){
    const p=slot.p
    if(!p.desktop||slot.busy||p.polling)return
    // A foreground request invalidates the poll. Never reset a loaded cursor
    // and never let a background read replace a newer submit or cancellation.
    const version=slot.version
    const current=()=>instances.get(p.name)===slot&&slot.p===p&&!p.dead&&!closed
    p.polling=true
    void (async()=>{
      if(Date.now()-p.catalogAt>=12000){
        p.catalogAt=Date.now()
        const paged=p.paged||p.cursor
        const page=await p.client.request(paged?'activity':'catalog',{})
        if(!current()||slot.version!==version)return
        if(paged){
          for(const {sessionId,running,channel} of page.rows){
            const id=key(p.name,'gateway',sessionId)
            const row=p.rows.get(id)
            if(row&&channel)markChannel(p,row,channel)
            if(row&&typeof running==='boolean'&&!p.sessions.get(id)?.run)row.running=running
          }
        }else catalog(p,page,false)
      }
      for(const s of new Set(p.sessions.values())){
        if(!current()||slot.busy)break
        if(!s.run&&!s.pendingReply)continue
        const before=s.version
        await reconcile(p,s,()=>current()&&s.version===before).catch(()=>{})
      }
    })().catch(()=>{}).finally(()=>{p.polling=false})
  }
  async function desktopView(p,id,version,data,recheck,cwd,access){
    const what=data?.action??'read'
    const row=p.rows.get(id)
    if(row?.channel&&!['read','open','older'].includes(what))fail('外部渠道会话仅支持查看，请在原渠道操作。',403)
    if(what!=='new'&&!row)fail('请刷新 Hermes 会话列表。',404)
    let s=p.sessions.get(id)
    if(s)s.version=(s.version??0)+1
    if(!row?.channel&&!s&&!['new','open'].includes(what))fail('请重新打开会话。')
    if(!row?.channel&&!s&&p.sessions.size>=20)fail('已打开 20 条会话，请在 Web 任务结束后断开再连接。')
    const selecting=what==='model'||what==='effort'
    if((selecting||what==='send')&&p.activity.get(id)?.waitKind)fail('请先在 Hermes 中处理待办并刷新会话。')
    if(selecting){
      if(s.run||s.unknown||s.revision!==data.revision)fail('请刷新核对会话状态。')
      if(!s[what+'Options']?.some(option=>option.value===data.value))fail('当前选项不可用，请刷新会话。',400)
    }
    if(what==='older'){
      if(!valid(data.cursor))fail('请重新打开会话再加载历史。',400)
      const page=await p.client.request('older',{sid:row.sessionId,cursor:data.cursor})
      if(page.conflict||page.sessionId!==row.sessionId||!Array.isArray(page.messages))
        fail('Hermes 历史已更新，请重新打开会话。')
      return {id,messages:page.messages,historyCursor:page.historyCursor,partial:page.partial}
    }
    if(what==='send'){
      if(typeof data.text!=='string'||(!data.text.trim()&&!data.files?.length)||data.text.length>60000)fail('请输入消息或选择附件，正文最多 60000 个字符。',400)
      if(s.run||s.unknown||s.revision!==data.revision)fail('请刷新核对会话状态。')
    }
    if(what==='cancel'){
      if(!s.run||!s.runId||s.cancelling||data.runId!==s.runId)fail('只能停止本次 Web 提交的任务。')
      s.cancelling='unknown'
      s.refresh=true
    }
    const input=what==='send'?await preparePlatformInput(p,id,data,recheck,uploadStore):undefined
    const attachmentKey=input?.receipt?randomUUID():undefined
    if(what==='send'&&(s.run||p.dead||s.unknown||p.activity.get(id)?.waitKind||s.revision!==data.revision)){
      await input.discard?.()
      fail('会话状态已变化，未发送。')
    }
    let result
    try{
      result=await p.client.request(what,{...(cwd?{cwd}:{}),sid:row?.sessionId,revision:s?.refresh&&what==='read'?undefined:data?.revision??Number(version),text:input?.text,
        ...(input?.images?.length?{images:input.images}:{}),
        ...(attachmentKey&&{attachmentKey}),
        ...(selecting&&{value:data.value,confirm:data.confirm===true}),
        expected:what==='cancel'?s.admission:undefined})
    }catch(e){
      if(selecting)s.refresh=true
      if(what==='send'&&e?.dispatched===false){
        await input.discard?.()
        fail('Hermes 连接未就绪，未发送。')
      }
      if(what==='send'){
        s.unknown=true
        s.refresh=true
        s.pendingReply=undefined
      }
      throw e
    }
    if(input&&(result.conflict||result.refusal))await input.discard?.()
    if(what==='cancel'&&(result.conflict||result.refusal))s.cancelling=false
    if(selecting&&result.conflict)s.refresh=true
    if(result.conflict)fail('Hermes 状态已变化，请刷新后再操作。')
    if(selecting&&valid(result.confirmationRequired))return {confirmationRequired:result.confirmationRequired}
    if(selecting&&result.refusal){
      if(result.refusal==='provider_reauth_required')fail('请在 Hermes 重新登录该供应商后再切换。')
      if(result.refusal==='model_resolution_failed')fail('Hermes 无法使用该模型，请检查供应商登录和模型配置，或选择其他模型。')
      fail('Hermes 未接受设置变更，请刷新会话核对。')
    }
    if(result.refusal){
      const reason={
        invalid_params:'Hermes 拒绝了消息格式，未发送。',
        permission_denied:'当前连接没有提交权限，未发送。',
        not_sent:'Hermes 连接未就绪，未发送。',
        not_found:'Hermes 找不到这段会话，未发送。',
        session_busy:'Hermes 会话忙，未发送。',
        runtime_draining:'Hermes 正在重启，未发送。',
        voice_stopped:'已退出 Hermes 语音模式，本条消息未提交。'
      }[result.refusal]
      fail((reason||'Hermes 未受理。')+' 草稿已保留，请重新核对。')
    }
    if(result.unchanged)return {unchanged:true}
    const {sessionId,canonicalSessionId,owned,admission,submittedAdmission,completedAdmission,terminalAdmission,unconfirmed,cancelAccepted,question,steerId,...view}=result
    delete view.projectSelection
    delete view.attachmentReceipt
    delete view.imageSubmission
    delete view.imageDigests
    delete view.imageWarning
    const waitKind=hermesWaitKind(view)
    if(waitKind)view.waitKind=waitKind
    else delete view.waitKind
    if(what==='new'){
      if(!valid(sessionId))fail('未能确认新会话。')
      if(cwd){
        // The gateway checks the actual cwd and local backend before returning its digest.
        const digest=createHash('sha256').update(cwd).digest('hex')
        const name=Array.from(basename(cwd)).slice(0,80).join('')
        if(view.projectKey!==digest||view.project!==name)fail('未能确认 Hermes 工作目录，请检查会话列表。')
        view.projectSelection='confirmed'
      }
      id=key(p.name,'gateway',sessionId)
      if(p.rows.has(id))fail('请刷新核对会话。')
      p.rows.set(id,{id,title:'新会话',project:view.project||'Hermes',projectKey:view.projectKey,sessionId})
    }else if(row.sessionId!==sessionId)fail('会话已变化，请重新打开。')
    // Read-only history is cached by the gateway, not as an attached control session.
    if(row&&(row.channel||view.channel)){
      markChannel(p,row,view.channel)
      return {id,title:row.title,project:row.project,projectKey:row.projectKey,updatedAt:row.updatedAt,
        pinned:row.pinned,...view,channel:row.channel,desktop:true}
    }
    if(!s){
      const canonical=canonicalSessionId??sessionId
      s=[...p.sessions.values()].find(existing=>existing.canonical===canonical)
      if(s)s.version=(s.version??0)+1
      else s={created:what==='new',row:p.rows.get(id),canonical}
      p.sessions.set(id,s)
    }
    if(what==='cancel'&&cancelAccepted===true)s.cancelling='accepted'
    if(what==='open'&&s.cancelling==='unknown'&&admission===s.admission&&owned&&view.running)s.cancelling=false
    s.modelOptions=view.modelOptions
    s.effortOptions=view.effortOptions
    trackAdmission(p,s,result,what==='send')
    projectHermesQuestion(p,id,view,question,liveAccess(access))
    projectHermesSteer(p,id,view,result,liveAccess(access))
    s.refresh=false
    if(s.cancelling)view.phase=s.cancelling==='unknown'?'停止结果待核对':'正在停止'
    if(!view.running&&Array.isArray(view.activity))
      view.activity=view.activity.map(tool=>tool.state==='running'?{...tool,state:'failed'}:tool)
    if(what==='send'&&s.created&&s.row.title==='新会话')s.row.title=input.display.trim().slice(0,55)
    if(attachmentKey&&liveAccess(access)&&valid(submittedAdmission)&&submittedAdmission.trim()&&
       !s.unknown&&!view.stop&&(!owned||admission===submittedAdmission)){
      rememberAttachmentReceipt(p,id,s.canonical,attachmentKey,input.receipt)
      view.attachmentReceipt={key:attachmentKey,items:input.receipt}
      if(access.images?.(p)){
        try{
          await p.archive.save(id,view.attachmentReceipt,data.files,input,result,access.authorize)
        }catch{
          // The upstream has accepted the turn. A local copy failure must never trigger replay.
          view.imageWarning='Hermes 已受理，本次图片未能保存为回看副本。无需重发。'
        }
      }
    }
    const activeRow=p.rows.get(id)
    if(!activeRow)fail('请刷新 Hermes 会话列表。',404)
    return {id,title:activeRow.title,project:activeRow.project,projectKey:activeRow.projectKey,updatedAt:activeRow.updatedAt,
      pinned:activeRow.pinned,...view,desktop:true,runId:s.cancelling?undefined:s.runId,
      unreadReply:s.unreadAdmission===completedAdmission&&visibleAnswer(view)?s.unreadReply:undefined,
      stop:s.unknown?'unknown':view.stop,notice:s.cancelling==='unknown'?'请重新打开会话核对停止结果。':s.unknown?'提交结果待核对，未自动重发。':hermesNotice(view)}
  }
  async function preview(p,row){
    const history=await p.history.read(row).catch(()=>null)
    if(!history)return
    enrich(row,history)
    const signature=key(history)
    const last=p.previews.get(row.id)
    const revision=last?.signature===signature?last.revision:++p.revision
    // Retain only a change detector. Subsequent reads revalidate the file.
    p.previews.set(row.id,{revision,signature})
    return {...summary(row),messages:history.messages,revision,tools:0,phase:'',notice:'',
      ...(p.canResume&&{canLoadSettings:true}),
      partial:history.partial||!history.messages.length}
  }
  async function open(p,row,prior,cwd=p.cwd){
    if(row&&p.sessions.has(row.sessionId)){
      const loaded=p.sessions.get(row.sessionId)
      if(loaded.id!==row.id)fail('工作目录已变化，请刷新会话列表。')
      if(loaded.run&&loaded.cancelling==='unknown'){
        loaded.cancelling=false
        loaded.phase='正在处理'
        loaded.revision++
      }
      return snapshot(loaded)
    }
    if(p.sessions.size>=20)fail('已连接 20 个会话，请在任务结束后断开平台再重新连接。')
    if(!row){
      if(!valid(cwd)||!isAbsolute(cwd)||/^[\\/]{2}/.test(cwd))fail('目录过长或格式无效，请重新选择。')
      const opening=p.opening=[]
      let result
      try{result=await p.client.request('session/new',{cwd,mcpServers:[]})}
      finally{p.opening=undefined}
      row=describe(p,{sessionId:result?.sessionId,cwd,title:'新会话'})
      if(!row||p.sessions.has(row.sessionId))fail('未能确认新会话，请刷新列表核对。')
      p.rows.set(row.id,row)
      row.created=true
      updateAcpInfo(row,result,p.name)
      for(const event of opening)if(event.id===row.sessionId)updateAcpInfo(row,event.update,p.name)
    }
    const s={...row,revision:prior?.revision??1,messages:[],tools:new Map(),length:0,
      partial:!row.created&&!p.replay,notice:'',replaying:!row.created}
    if(p.name==='hermes')s.hermesControls=new Map()
    p.sessions.set(s.sessionId,s)
    try{
      if(!row.created){
        if(!p.replay&&!p.canResume)fail('此版本无法恢复已有会话。')
        const configRevision=s.configRevision
        const response=await p.client.request(p.replay?'session/load':'session/resume',{sessionId:s.sessionId,cwd:s.cwd,mcpServers:[]})
        if(response?.sessionId!==undefined&&response.sessionId!==s.sessionId)fail('平台返回了不同的会话，请刷新列表核对。')
        if(s.configRevision===configRevision)updateAcpInfo(s,response,p.name)
        if(prior&&!s.messages.length){
          s.messages=prior.messages
          s.length=s.messages.reduce((n,m)=>n+m.text.length,0)
          s.partial=prior.partial
        }
        p.previews.delete(row.id)
      }
      s.replaying=false;s.separate=true;s.tools.clear()
      p.rows.set(s.id,s)
      return snapshot(s)
    }catch(e){
      p.sessions.delete(s.sessionId)
      if(p.name==='antigravity'&&e.rpcCode===-32002)fail('Antigravity CLI 无法恢复这段会话，请在原应用核对。')
      throw e
    }
  }
  function checkText(data){
    if(typeof data.text!=='string'||(!data.text.trim()&&!data.files?.length)||data.text.length>60000)fail('请输入消息或选择附件，正文最多 60000 个字符。',400)
  }
  async function send(p,s,data,recheck,access){
    checkText(data)
    if(s.run||data.revision!==s.revision||s.stop==='unknown')fail('会话状态已变化，请核对后再发送。')
    const input=await preparePlatformInput(p,s.id,data,recheck,uploadStore)
    if(s.run||p.dead||s.revision!==data.revision||s.stop==='unknown'){
      await input.discard?.()
      fail('会话状态已变化，未发送。')
    }
    s.run=true;s.runId=randomUUID();s.lastRunId=s.runId;s.stop='';s.notice='';s.phase='正在处理';s.tools.clear()
    s.cancelling=false;s.answer=undefined
    s.separate=true;append(s,'user',input.display);advance(s)
    if(p.history||p.name==='antigravity')s.updatedAt=Math.floor(Date.now()/1000)
    if(s.created&&s.title==='新会话')s.title=input.display.trim().slice(0,55)
    void p.client.request('session/prompt',{sessionId:s.sessionId,prompt:[{type:'text',text:input.text},...(input.blocks??[])]})
      .then(result=>{
        if(!result?.stopReason)throw Error()
        s.stop=result.stopReason
        // Hermes need not send a card-close update after an unsupported RPC.
        s.hermesControls?.clear()
        if(!['end_turn','cancelled'].includes(s.stop))s.notice='本轮提前结束，请在原平台核对。'
      }).catch(async error=>{
        if(error?.dispatched===false){
          await input.discard?.()
          s.notice='平台连接未就绪，未发送。'
          s.stop='not_sent'
        }else{
          s.notice='发送结果无法确认，请在原平台核对，不会自动重发。'
          s.stop='unknown'
        }
      })
      .finally(()=>{
        if(s.stop==='end_turn'&&!s.cancelling&&s.answer?.text.trim()&&s.messages.includes(s.answer))
          s.unreadReply=randomUUID()
        s.answer=undefined
        for(const tool of s.tools.values()){
          if(tool.state==='running')tool.state='failed'
        }
        clearPermissions(s)
        s.run=false;s.runId=undefined;advance(s)
      })
    const view=snapshot(s)
    // ACP returns the attempted transport before the prompt settles.
    if(p.name==='hermes'&&input.receipt&&liveAccess(access))
      view.attachmentReceipt={key:randomUUID(),items:input.receipt}
    return view
  }
  async function selectConfig(p,s,data){
    const field=data.action==='model'?'modelConfig':'effortConfig'
    const config=s[field]
    if(!config||!config.choices.has(data.value))fail('当前选项不可用，请刷新会话。',400)
    if(s.run||s.stop==='unknown'||data.revision!==s.revision)fail('会话状态已变化，请刷新后再操作。')
    if(data.value===config.value)return snapshot(s)
    const configRevision=s.configRevision
    let result
    try{
      result=await p.client.request('session/set_config_option',{
        sessionId:s.sessionId,configId:config.id,value:data.value
      })
    }catch(error){
      if(error?.code==='rpc')fail('平台未接受设置变更，请核对当前选项。')
      if(error?.dispatched===false)fail('平台连接未就绪，未发送设置变更。',503)
    }
    // An update from the active session can arrive before the RPC completes.
    if(s.configRevision===configRevision){
      if(!Array.isArray(result?.configOptions)){
        s.modelConfig=s.effortConfig=undefined
        advance(s)
        fail('设置变更结果待核对，请在原平台中查看。',503)
      }
      updateAcpInfo(s,result,p.name)
      advance(s)
    }
    if(s[field]?.value!==data.value)
      fail('平台未确认所选设置，请刷新核对。',503)
    return snapshot(s)
  }
  // Desktop and archived transcripts are returned without an attached ACP session.
  // Keep only recently displayed answers, scoped to the current connection.
  const displayed=new WeakMap()
  function rememberAnswers(p,result,older){
    if(!p?.rows.has(result.id)||result.channel)return
    const pages=displayed.get(p)??new Map()
    displayed.set(p,pages)
    const answers=result.messages.filter(m=>m.role==='answer'&&typeof m.text==='string').map(m=>m.text)
    const previous=pages.get(result.id)
    pages.delete(result.id)
    const combined=older&&previous?[...answers,...previous.answers]:answers
    let length=0
    let start=combined.length
    while(start>0&&length+combined[start-1].length<=1600000&&combined.length-start<800){
      length+=combined[--start].length
    }
    pages.set(result.id,{sessionId:p.rows.get(result.id).sessionId,answers:combined.slice(start)})
    if(pages.size>20)pages.delete(pages.keys().next().value)
  }
  async function previewFile({platform,threadId,path,confirmed},principal){
    if(!names.includes(platform)||typeof threadId!=='string'||typeof path!=='string'||
       (confirmed!==undefined&&typeof confirmed!=='boolean'))fail('文件预览请求格式错误。',400)
    const slot=instances.get(platform)
    const p=slot?.p
    const row=p?.rows.get(threadId)
    const page=p&&displayed.get(p)?.get(threadId)
    const check=()=>{
      if(closed||!row||row.channel||page?.sessionId!==row.sessionId||slot.retiring||p.dead||instances.get(platform)!==slot||slot.p!==p||
         slot.scope!==key('platforms',home,principal)||p.rows.get(threadId)?.sessionId!==row.sessionId)
        fail('请重新打开当前会话。',403)
    }
    check()
    const result=await filePreview({path,confirmed,cwd:row.cwd,answers:page.answers}).catch(()=>{
      fail('无法预览此文件，请核对助手回复中的链接。',400)
    })
    check()
    return result
  }
  async function request(path,data,principal,recheck,access={}){
    // Loopback can reuse an older slot for chat, but never inherit that slot's image access.
    const direct=liveAccess(access)&&typeof principal==='string'&&/^[\w-]{43}$/.test(principal)
    const images=p=>direct&&p?.archive&&p.scope===key('platforms',home,principal)&&!closed&&!p.dead&&
      instances.get('hermes')?.p===p&&!instances.get('hermes').retiring
    const result=await dispatch(path,data,principal,recheck,{...access,images})
    if(path==='/platforms/hermes'||path==='/platforms/hermes/activity'){
      const p=instances.get('hermes')?.p
      if(result?.epoch&&result.epoch===p?.epoch&&images(p))result.imageArchive=true
    }
    if(result?.epoch&&Array.isArray(result.rows))result.capabilities=capabilities(result,access)
    if(result?.capabilities&&liveAccess(access)&&/^\/platforms\/antigravity(?:\/|$)/.test(path))
      result.capabilities.liveUpdates=true
    if(result?.capabilities&&availableAgy(config?.antigravity,access)){
      if(path.startsWith('/platforms/antigravity/')||path==='/platforms/antigravity')result.capabilities.quota=true
    }
    if(result?.id&&Array.isArray(result.messages)){
      rememberAnswers(instances.get(path.split('/')[2])?.p,result,data?.action==='older')
      if(access.proxy&&path.startsWith('/platforms/hermes/')&&!result.desktop){
        if(result.permission){
          delete result.permission
          result.phase='正在处理'
        }
        if(result.notice)result.notice='请在直连的主控端查看会话状态。'
      }
      if(data?.action!=='older'&&!result.channel)result.attachments=true
      // Project only the browser copy. Replayed text and history signatures
      // must retain their original values for the next revision check.
      if(path.startsWith('/platforms/hermes/')){
        const slot=instances.get('hermes'),p=slot?.p
        const authorized=liveAccess(access)
        if(authorized&&(result.attachmentReceipt||result.messages.some(m=>m.attachmentKey)))
          await access.authorize()
        const current=authorized&&!closed&&!slot?.retiring&&instances.get('hermes')===slot&&slot?.p===p&&!p?.dead
        if(!current||data?.action!=='send'||!data.files)delete result.attachmentReceipt
        const proofs=result.messages.map(m=>m.imageProof)
        result.messages=projectAttachmentReceipts(current?p:undefined,result)
        if(current&&images(p)&&!result.channel&&proofs.some(Boolean)){
          await p.archive.project(result.id,result.messages,proofs,async()=>{
            await access.authorize()
            if(!images(p))fail('请重新打开会话。',403)
          }).catch(()=>{}) // Stale or unavailable copies never block reading the transcript.
        }
      }
      result.messages=result.messages.map(m=>m.role==='user'&&typeof m.text==='string'
        ?{...m,text:peerText(path.startsWith('/platforms/hermes/')?withoutHermesImagePaths(m.text):m.text)}:m)
    }
    return result
  }
  async function liveRead(slot,p,s,version,access){
    const runId=s.runId
    await waitForUpdate(s)
    await access.authorize()
    if(closed||slot.retiring||instances.get(p.name)!==slot||slot.p!==p||p.dead||
       p.rows.get(s.id)?.sessionId!==s.sessionId||p.sessions.get(s.sessionId)!==s||s.replaying||s.lastRunId!==runId)
      fail('连接或会话已变化，请重新打开。')
    return String(s.revision)===version?{unchanged:true}:snapshot(s)
  }
  async function dispatch(path,data,principal,recheck,access){
    if(closed)fail('平台连接正在关闭。')
    let scope=key('platforms',home,principal)
    // Device overviews are cache-only. Only an attached workspace polls the live list.
    const poll=data===undefined&&/^[/]platforms[/](hermes|deepseek|antigravity)[/]activity$/.test(path)
    if(poll)path=path.slice(0,-'/activity'.length)
    const match=/^[/]platforms[/](hermes|deepseek|antigravity)(?:[/]([A-Za-z0-9_-]{43})(?:[/](\d+))?)?$/.exec(path)
    // A connection started on loopback is still owned by the local browser
    // when Serve goes offline. Its original remote identity is never rebound.
    const existing=match&&instances.get(match[1])
    if(existing?.p?.dead&&!existing.busy)instances.delete(match[1])
    else if(existing?.local&&access.local&&!access.proxy)scope=existing.scope
    if(!poll&&data===undefined&&match&&!match[2]){
      const slot=instances.get(match[1])
      const p=slot?.scope===scope&&!(slot.local&&access.proxy)?slot.p:undefined
      if(!p||p.dead)return {connected:false,scope,rows:[]}
      return {connected:true,scope,rows:visibleRows(p).map(row=>overviewRow(p,row))}
    }
    const found=await installed(path==='/platforms')
    if(path==='/platforms'&&data===undefined)return {scope,installed:names.filter(n=>found[n]),autoConnect:!access.proxy}
    if(!match||!found[match[1]])fail('未发现该平台。',404)
    const [,name,id,version]=match
    const action=data?.action
    if(inspection(action)){
      if(name!=='hermes'||!id||version!==undefined||typeof data.epoch!=='string'||Object.keys(data).length!==2)
        fail('无效的 Hermes 查询。',400)
      if(!liveAccess(access)||typeof principal!=='string'||!/^[\w-]{43}$/.test(principal))
        fail('请使用同账号直连入口。',403)
    }
    if(providerRequest(data)){
      if(path!=='/platforms/hermes'||!validProviderRequest(data))fail('无效的供应商请求。',400)
      if(!liveAccess(access)||typeof principal!=='string'||!/^[\w-]{43}$/.test(principal))
        fail('请使用同账号直连入口。',403)
    }
    if(imageActions.has(action)){
      validateImageAction(name,id,version,data)
      if(!liveAccess(access))fail('请使用目标主机的直接入口。',403)
    }
    if(action==='steer'){
      if(name!=='hermes'||!id||version!==undefined||!validHermesSteer(data))fail('无效的追加指令。',400)
      if(!liveAccess(access))fail('请使用目标主机的直接入口。',403)
    }
    if(action==='answer'){
      if(name!=='hermes'||!id||version!==undefined||!validHermesAnswer(data))fail('无效的澄清答复。',400)
      if(!liveAccess(access))fail('请使用目标主机的直接入口。',403)
    }
    if(data?.files!==undefined&&(action!=='send'||!id||version!==undefined))fail('附件只能随消息发送。',400)
    const automatic=action==='ensure'
    const connecting=automatic||action==='connect'
    const target=action==='connect'&&name==='hermes'&&!access.proxy&&
      typeof data.target==='string'&&/^[A-Za-z0-9_-]{43}$/.test(data.target)?data.target:undefined
    const folder=['browse','create','add'].includes(action)
    if((connecting||folder||action==='new')&&id)fail('无效的平台操作。',400)
    if(access.proxy&&(automatic||folder||data?.projectKey!==undefined))fail('请使用目标主机的直接入口。',403)
    const pauseKey=name+':'+scope
    if((automatic||action==='connect'&&(data.reuse||data.recover))&&paused.has(pauseKey))
      return {connected:false,paused:true}
    let slot=instances.get(name)
    if(!slot&&data?.recover&&access.proxy)return {connected:false,paused:true}
    if(!slot&&connecting){
      slot={scope,busy:false,version:0,local:!!access.local}
      instances.set(name,slot)
    }
    if(slot?.local&&access.proxy)fail('请在目标主机直接访问此连接。',403)
    if(!slot)fail('请重新连接当前平台。',403)
    if(slot.scope!==scope)fail('该平台已在另一设备上连接，请先在原设备断开。',403)
    if(inspection(action)){
      const p=slot.p
      return inspectHermes(p,id,action,access.authorize,()=>!!p?.desktop&&p.epoch===data.epoch&&
        p.scope===key('platforms',home,principal)&&!closed&&!slot.retiring&&!p.dead&&instances.get(name)===slot&&slot.p===p)
    }
    if(action==='quota'){
      if(id||name!=='antigravity'||
         Object.keys(data).some(k=>k!=='action'&&k!=='epoch'))fail('无效的平台操作。',400)
      if(!availableAgy(found.antigravity,access))fail('请在已安装 Antigravity CLI 的主机直接访问。',403)
      const p=slot.p
      const check=()=>{
        if(closed||slot.retiring||instances.get(name)!==slot||!p||slot.p!==p||p.dead||data.epoch!==p.epoch)
          fail('连接已更新，请刷新后再操作。')
      }
      check()
      await access.authorize()
      check()
      const result=await queryAgy(p,found.antigravity,action,runAgy).catch(()=>{
        fail('Antigravity CLI 查询失败，请核对登录状态。',503)
      })
      await access.authorize()
      check()
      return result
    }
    if(connecting&&slot.starting){
      await slot.starting
      if(slot!==instances.get(name)||slot.p?.dead)fail('连接已变化，请重新打开。')
      if(!target||!slot.p.desktop)return listing(slot.p)
    }
    if(poll){
      if(!slot.p||slot.p.dead)fail('平台连接已断开，请重新连接。',503)
      refresh(slot)
      return listing(slot.p)
    }
    if(slot.busy&&action==='answer')return {answerStatus:slot.answering?'unknown':'busy'}
    if(slot.busy&&action==='steer')return {steerStatus:slot.steering===data.steerId?'unknown':'busy'}
    if(slot.busy)fail('上一项操作仍在进行。')
    // A detail GET immediately follows each list poll. Only mutations invalidate
    // the pending catalog, otherwise a slow gateway never updates other rows.
    if(data!==undefined)slot.version++
    slot.busy=true
    try{
      if(connecting&&(!slot.p||slot.p.dead)){
        slot.local=!!access.local
        slot.starting=(async()=>{
          const fresh=await connect(name,found[name],scope)
          try{
            const first=await list(fresh,false)
            slot.p=fresh
            paused.delete(pauseKey)
            if(target&&fresh.desktop){
              await recoverHermesTarget(fresh,target,catalog)
              return listing(fresh)
            }
            return first
          }catch(error){void fresh.client.close().catch(()=>{});throw error}
        })()
        try{return await slot.starting}finally{slot.starting=undefined}
      }
      const p=slot.p
      if(!p||p.dead)fail('平台连接已断开，请重新连接。',503)
      if(target&&p.desktop){
        await recoverHermesTarget(p,target,catalog)
        return listing(p)
      }
      if(automatic||(action==='connect'&&data.reuse===true))return listing(p)
      if(action==='connect'){
        try{return await list(p,false)}catch(error){
          if(!p.sessions.size){
            instances.delete(name)
            void p.client.close().catch(()=>{})
          }
          throw error
        }
      }
      if(action==='steer'){
        if(!p.desktop||p.rows.get(id)?.channel)fail('当前会话不支持追加指令。',403)
        return await steerHermes(slot,id,data,access)
      }
      if(action==='answer'){
        if(!p.desktop||p.rows.get(id)?.channel)fail('当前会话不支持直接答复。',403)
        slot.answering=true
        try{return await answerHermesQuestion(slot,id,data,access)}finally{slot.answering=false}
      }
      if(data!==undefined&&data.epoch!==p.epoch)fail('连接已更新，请刷新后再操作。')
      if(data!==undefined&&typeof data.action!=='string')fail('缺少操作名称。',400)
      if(providerRequest(data)){
        const check=()=>{
          if(!p.desktop||p.scope!==key('platforms',home,principal)||closed||slot.retiring||p.dead||
              instances.get(name)!==slot||slot.p!==p||p.epoch!==data.epoch)fail('请重新直连 Hermes 桌面网关。',403)
        }
        check()
        return await manageProviders(p,data,async()=>{await access.authorize();check()})
      }
      if(imageActions.has(action)){
        if(!access.images(p))fail('请从同账号直连 Hermes 桌面网关。',403)
        return await p.archive.action(id,data,async()=>{
          await access.authorize()
          if(!access.images(p)||p.epoch!==data.epoch)fail('图片访问权限已变化。',403)
        })
      }
      let cwd
      if(folder||data?.projectKey!==undefined){
        if(!capabilities(p,access).projects)fail('请在目标主机的直接入口选择项目。',403)
        p.folders??=createProjectFolders({scope:p.epoch,roots:projectRoots})
        if(folder){
          const {epoch,...request}=data
          return await p.folders.manage(request,access.authorize)
        }
        if(action!=='new'||!valid(data.projectKey))fail('请选择有效的项目。',400)
        cwd=await p.folders.resolveProject(data.projectKey,access.authorize)
      }
      if(action==='read'){
        if(!id||version!==undefined||!valid(data.reply))fail('缺少回复标识。',400)
        const s=p.desktop?p.sessions.get(id):p.sessions.get(p.rows.get(id)?.sessionId)
        if(s&&s.unreadReply===data.reply){
          s.unreadReply=undefined
          if(p.desktop){s.refresh=true;s.unreadAdmission=undefined}
          else advance(s)
        }
        return {ok:true}
      }
      if(action==='more')return await list(p,true)
      if(action==='disconnect'){
        if([...p.sessions.values()].some(s=>s.run))fail('仍有任务在执行。')
        await p.client.close()
        paused.add(pauseKey)
        if(access.local)paused.add(name+':'+key('platforms',home,principal))
        instances.delete(name)
        return {}
      }
      if(p.desktop){
        if(data!==undefined&&(!['new','open','older','send','cancel','model','effort'].includes(action)||(action==='new')!==!id||version!==undefined))
          fail('当前操作不可用。',400)
        return await desktopView(p,id,version,data,recheck,cwd,access)
      }
      if(action==='new'){
        const view=await open(p,undefined,undefined,cwd)
        return name==='hermes'&&cwd?{...view,projectSelection:'requested'}:view
      }
      const row=p.rows.get(id)
      if(!row)fail('该会话不在当前平台列表中。',404)
      if(p.history&&!p.sessions.has(row.sessionId)){
        const known=p.previews.get(id)
        if(action==='open'&&data.loadSettings===true){
          if(!known||!p.canResume||data.revision!==known.revision||row.running)fail('请重新打开会话核对设置。')
          const current=await preview(p,row)
          if(!current||current.revision!==data.revision)fail('历史记录已变化，请重新打开会话。')
          return await open(p,row,current)
        }
        if(action==='send'&&known){
          checkText(data)
          if(!p.canResume||data.revision!==known.revision)fail('请重新打开会话核对后再发送。')
          const current=await preview(p,row)
          if(!current||current.revision!==data.revision)fail('历史记录已变化，请刷新核对后再发送。')
          await open(p,row,current)
        }else if(action==='open'||(!data&&known)){
          const current=await preview(p,row)
          if(current)return !data&&String(current.revision)===version?{unchanged:true}:current
          if(known)fail('暂时无法读取这段历史，请刷新列表。')
        }
      }
      if(action==='open')return await open(p,row)
      const s=p.sessions.get(row.sessionId)
      if(!s||s.id!==id||s.replaying)fail('请重新打开会话。')
      if(!data){
        if(String(s.revision)!==version)return snapshot(s)
        // Return without awaiting so finally releases the slot before the wait.
        if(name==='antigravity'&&s.run&&liveAccess(access))return liveRead(slot,p,s,version,access)
        return {unchanged:true}
      }
      if(action==='permission'&&version===undefined){
        decidePermission(s,data,access)
        return snapshot(s)
      }
      if((action==='model'||action==='effort')&&version===undefined)return await selectConfig(p,s,data)
      if(action==='send')return await send(p,s,data,recheck,access)
      if(action==='cancel'&&s.run&&!s.cancelling&&data.runId===s.runId){
        clearPermissions(s)
        s.cancelling=true;s.phase='正在停止';advance(s)
        try{await p.client.cancelSession(s.sessionId)}
        catch(e){
          if(s.run){
            s.cancelling='unknown'
            s.phase='停止结果待核对'
            advance(s)
          }
          throw e
        }
        return snapshot(s)
      }
      fail('当前操作不可用。',400)
    }catch(error){
      if(error.publicMessage)throw error
      fail('平台未确认操作，请核对原应用的登录和会话状态。不会自动重试。',503)
    }finally{
      slot.busy=false
      if(!slot.p||slot.p.dead)instances.delete(name)
    }
  }
  function busy(){
    return [...instances.values()].some(slot=>slot.busy||[...(slot.p?.sessions.values()??[])].some(s=>s.run))
  }
  async function close(){
    if(busy())fail('其他平台还有任务或请求正在进行。')
    closed=true
    await Promise.all([...instances.values()].map(slot=>slot.p?.client.close()))
    instances.clear()
  }
  return {request,previewFile,busy,close}
}
