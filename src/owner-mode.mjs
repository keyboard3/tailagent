import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import {homedir} from 'node:os'
import {readdir,readFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {localPath} from './install-root.mjs'
import {createWindowsLedger} from './windows-ledger.mjs'
import {createOwnerClient} from './owner-client.mjs'
import {createOwnerHost} from './owner-host.mjs'
import {identity} from './windows-browser.mjs'
import {accountKey,changesPermissions,createOwnerSession,problem,uuid} from './owner-session.mjs'
import {createPlatforms} from './platforms.mjs'
import {peerText} from './attachment-text.mjs'
import {startHandoff} from './owner-handoff.mjs'

const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length>0&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
const check=(ok,message,status=409)=>{if(!ok)throw problem(message,status)}
const opaque=()=>randomBytes(32).toString('base64url')
const readReceipt=/^\/threads\/([0-9a-f-]{36})\/read$/
const browserToolsRoute=/^\/threads\/([0-9a-f-]{36})\/browser-tools$/
const attentionStatuses=new Set(['waitingAnswer','waitingApproval','waitingBoth'])

function deviceThreads({threads,activityRevision,attentionUnavailable},{control=false,desktop=false,tasks}={}){
  const desktopStatuses=new Map(Array.isArray(tasks)?tasks
    .filter(task=>task?.thread)
    .map(task=>[task.thread.id,task.status]):[])
  const unavailable=attentionUnavailable===true||desktop&&!Array.isArray(tasks)
  return {activityRevision,...(unavailable&&{attentionUnavailable:true}),threads:threads.filter(row=>!row.sharedPin).map(row=>{
    const {id,title,project,projectKey,updatedAt,pinned,running,unreadReply}=row
    // An older task-center snapshot must not resurrect a resolved request.
    const fallback=typeof running==='boolean'?undefined:desktopStatuses.get(id)
    const attention=attentionStatuses.has(row.attention)?row.attention:fallback
    const hasAttention=attentionStatuses.has(attention)
    const attentionAccess=!control||row.attentionAccess==='view'?'view':row.attentionAccess==='origin'?'origin':undefined
    return {id,title,project,updatedAt,pinned,
      projectKey:typeof projectKey==='string'&&/^[\w-]{22}$/.test(projectKey)?projectKey:undefined,
      running:fallback==='running'||attentionStatuses.has(fallback)?true:running,
      ...(control&&row.reviewPending===true&&{reviewPending:true}),
      ...((row.attentionUnknown===true||fallback==='unknown')&&{attentionUnknown:true}),
      unreadReply:unreadReply&&{turnId:unreadReply.turnId,itemId:unreadReply.itemId},
      ...(hasAttention&&{attention}),
      ...(hasAttention&&attentionAccess&&{attentionAccess}),
      ...(hasAttention&&control&&attentionAccess!=='view'&&typeof row.attentionTarget==='string'&&
        uuid.test(row.attentionTarget)&&{attentionTarget:row.attentionTarget}),
      canPin:control?row.canPin:undefined}
  })}
}

// A durable submission can outlive a page, a reconnection, or the old Relay.
// Only matching acknowledgements count. Do not remove or replay the old record.
export async function checkReceipts(reader,dir=localPath('submissions'),ledger=createWindowsLedger(dir)){
  let files
  try{files=await readdir(dir)}catch(e){if(e.code==='ENOENT')return true;throw e}
  for(const f of files.filter(name=>name.startsWith('pending-'))){
    const id=f.slice(8),key=await ledger.pending(id)
    if(!key)return false
    let cursor=null,found=false
    for(let page=0;page<5;page++){
      const result=await reader.request('thread/turns/list',{threadId:id,sortDirection:'desc',itemsView:'full',limit:12,cursor})
      if(result.data.some(t=>t.items?.some(i=>i.type==='userMessage'&&i.clientId===key))){found=true;break}
      cursor=result.nextCursor
      if(!cursor)break
    }
    if(!found)return false
  }
  return true
}
const userEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>
  /^(SYSTEMROOT|WINDIR|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|PROGRAMDATA|USERNAME|USERDOMAIN|HOME|PATH|TMPDIR|LANG|LC_ALL|USER|SHELL|COMSPEC|PATHEXT|PROGRAMFILES|PROGRAMFILES\(X86\))$/i.test(k)))

export async function readHistoryPolicy(file=localPath('web-history.json')){
  try{
    const config=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))
    if(typeof config?.currentAccountOnly==='boolean')return config.currentAccountOnly
  }catch(error){
    if(error.code==='ENOENT')return false
  }
  console.warn('无法读取 .local/web-history.json 中的 currentAccountOnly，本次仅使用当前账号。')
  return true
}

export function createOwnerMode({sharedWorkspace=false,host=createOwnerHost(),gateway,recovery,currentAccountOnly=false,makeClient=createOwnerClient,
    verify=identity,makeSession=createOwnerSession,now=Date.now,env=userEnv(),cwd=homedir(),handoff={},
    receipts=checkReceipts,releaseReadiness={},platforms=createPlatforms()}={}){
  let mode='desktop',generation=randomUUID(),session,client,scope='',ticket,bound
  let principalKey,job,localClaim=false
  let transitioning=false,restoring=false,activeCalls=0,legacyWrites=0,closing=false,creating=false
  const listeners=new Set(),writing=new Set()
  const change=next=>{mode=next;generation=randomUUID()}
  const paired=ctx=>eq(ctx.token,ticket)&&(!localClaim||ctx.local===true)&&(!principalKey||eq(principalKey,ctx.principal?.key))
  // A device grant is independent of the browser's owner ticket.
  const delegates=new WeakMap()
  const delegated=ctx=>delegates.get(ctx)==='control'&&ctx.valid()
  const authorized=ctx=>paired(ctx)||delegated(ctx)
  // A revoked grant is still a delegated request, even when its peer has a valid identity.
  const workspace=ctx=>mode==='phone'&&!delegates.has(ctx)&&(ctx.local===true||
    !!ctx.principal?.key&&(!principalKey||eq(principalKey,ctx.principal.key)))
  const canUseSession=ctx=>authorized(ctx)||workspace(ctx)
  const threadDesktop=host.platform==='win32'&&typeof gateway?.ownerThreadDesktop==='function'
  async function recheckIdentity(ctx){
    if(ctx.principal?.key)check(await ctx.principal.recheck?.(),'请重新验证身份。',403)
  }
  // A subscription may outlive its HTTP request. Keep only identity evidence.
  function notificationGuard({local,principal,platformKey,generation:expected},identity){
    const subject={local,principal}
    return async()=>{
      check(local ? !!identity&&identity===await platformKey?.(true)
                  : !!principal?.key&&await principal.recheck?.(),'通知身份已变化。',403)
      check(expected===generation&&!closing&&!transitioning&&!job&&(mode==='desktop'||workspace(subject)),
        '通知授权已变化。',403)
    }
  }
  function status(ctx){
    const {local,principal}=ctx
    const mine=paired(ctx),trusted=!!principal?.key
    const visible=mine||local||trusted
    const auto=mode==='waiting'&&!!job
    const shared=workspace(ctx)
    return {mode,generation,local,...(sharedWorkspace&&{sharedWorkspace:true}),paired:mine,claimed:mine&&(localClaim||!!principalKey),platformOverview:true,
      ...(mode==='phone'&&visible&&{currentAccountOnly:session?.currentAccountOnly!==false}),
      workspace:shared,trusted,canChooseAccess:shared,...(shared&&threadDesktop&&{threadDesktop:true}),
      ...(restoring&&{restoring:true}),
      antigravityDesktop:host.platform==='darwin',
      platforms:!restoring&&!!(local||trusted)&&(mode==='desktop'||shared),host:host.platform==='darwin'?'Mac':'Windows',
      automatic:auto,phase:auto&&visible?job.phase:undefined,message:auto&&visible?job.message:undefined,
      ...(auto&&job.blockers&&!delegates.has(ctx)&&(mine||local)&&{blockers:job.blockers}),
      cancellable:mode==='waiting'&&visible&&(!job||job.cancellable),
      scope:mode==='phone'&&(mine||shared)?scope:undefined,changing:transitioning,
      activityRevision:shared?session?.activityRevision:undefined,
      activeCount:visible?session?.active.size??0:undefined}
  }
  function legacy(req,res){
    check(!closing&&mode!=='phone'&&mode!=='blocked'&&!transitioning&&!job,'主控模式已变化，请刷新页面。')
    if(req.method!=='GET'){
      check(mode==='desktop','正在交接控制权，已暂停电脑端提交。')
      legacyWrites++
      let released=false
      return ()=>{if(!released){released=true;legacyWrites--}}
    }
    if(req.url.includes('events')){
      listeners.add(res);res.once('close',()=>listeners.delete(res))
    }
  }
  const endStreams=()=>{for(const res of listeners)res.end();listeners.clear()}
  async function releasedToDesktop(id){
    const holders=await host.owners(id)
    if(!holders.length)return true
    if(holders.length!==1||!Number.isSafeInteger(holders[0])||holders[0]<=1)return false
    // Desktop can acquire the thread immediately after the Web client exits.
    if(threadDesktop){
      const link=await gateway.ownerThreadDesktop(other=>accountKey(other)===scope,id)
      return ['desktop','free'].includes(await link.writer())
    }
    if(host.platform!=='darwin')return false
    const info=await host.inspect()
    if(!info.running||!info.instance)return false
    const writer=await host.writerScope({home:homedir(),instance:info.instance})
    if(holders[0]!==writer.serverPid&&holders[0]!==writer.daemonPid)return false
    const after=await host.owners(id)
    return !after.length||after.length===1&&after[0]===holders[0]
  }
  async function stopOwner(){
    const previous=session
    if(client?.alive)await client.close()
    check(!client?.alive,'后台进程还没有退出，请稍后重新核对。')
    for(const id of previous?.loaded??[]){
      check(await releasedToDesktop(id),'会话仍被占用，请核对后再交还。')
    }
    previous?.dispose();session=undefined;client=undefined;scope=''
    gateway?.resumeDesktop?.()
  }
  async function waitForDesktop(expected){
    const {timeoutMs=20000,intervalMs=500}=releaseReadiness
    const abort=new AbortController()
    const {signal}=abort
    const mode='desktop'
    const unavailable=message=>({mode,ready:false,sameAccount:false,message})
    const timedOut=unavailable('已交还控制权，暂未确认桌面的账号和会话列表已就绪。')
    const macList=host.platform==='darwin'&&typeof gateway?.list==='function'
    const canVerify=typeof gateway?.ownerDesktopReady==='function'||macList
    const sameAccount=account=>typeof expected==='string'&&accountKey(account)===expected
    let launchRequested=false
    let timer
    const timeout=new Promise(resolve=>{
      timer=setTimeout(()=>{resolve(timedOut);abort.abort()},timeoutMs)
    })
    async function macAccount(executable){
      const reader=makeClient({executable,cwd,env,timeoutMs:3000})
      const close=()=>{void reader.close().catch(()=>{})}
      signal.addEventListener('abort',close,{once:true})
      try{
        signal.throwIfAborted()
        await reader.start()
        return await verify(reader)
      }finally{
        signal.removeEventListener('abort',close)
        await reader.close()
      }
    }
    async function checkMac(info){
      if(!info.instance)return {ready:false}
      if(!sameAccount(await macAccount(info.executable)))return {accountChanged:true}
      signal.throwIfAborted()
      const list=await gateway.list(null)
      if(!Array.isArray(list?.threads))return {ready:false}
      signal.throwIfAborted()
      if(!sameAccount(await macAccount(info.executable)))return {accountChanged:true}
      signal.throwIfAborted()
      const after=await host.inspect()
      return {ready:after.running&&after.instance===info.instance&&after.executable===info.executable}
    }
    async function poll(){
      for(;;){
        signal.throwIfAborted()
        try{
          const info=await host.inspect()
          signal.throwIfAborted()
          if(!info.running){
            if(!launchRequested){
              launchRequested=true
              try{await host.reopen()}
              catch{return unavailable('已交还控制权，未能重新打开桌面端，请在电脑上手动打开。')}
              signal.throwIfAborted()
            }
          }else if(canVerify&&expected){
            const result=gateway.ownerDesktopReady
              ? await gateway.ownerDesktopReady(sameAccount,{signal})
              : await checkMac(info)
            signal.throwIfAborted()
            if(result.accountChanged)return unavailable('已交还控制权。电脑上的登录账号或工作区已变化，请核对。')
            if(result.ready)return {mode,ready:true,sameAccount:true,...(result.desktopScope&&{desktopScope:result.desktopScope})}
          }
        }catch{
          signal.throwIfAborted()
        }
        if(!canVerify||!expected)return timedOut
        await delay(intervalMs,undefined,{signal})
      }
    }
    try{return await Promise.race([poll(),timeout])}
    finally{clearTimeout(timer);abort.abort()}
  }
  async function probe(info,inspect){
    const reader=makeClient({executable:info.executable,cwd,env})
    try{
      await reader.start()
      const account=await verify(reader)
      if(host.platform==='win32'&&gateway?.ownerIdentity){
        check(accountKey(await gateway.ownerIdentity())===accountKey(account),'桌面登录账号已变化，未请求退出。')
      }
      if(host.platform==='win32'&&!await receipts(reader))return {idle:false,reason:'还有提交未确认，正在等待桌面同步。'}
      return await inspect(reader,account)
    }finally{await reader.close()}
  }
  function remember(threads){
    if(recovery&&threadDesktop)recovery.save(scope,principalKey,threads)
  }
  async function activate(info,expected,saved){
    check(saved||!info.running,'桌面仍在运行，未接管。')
    gateway?.pauseDesktop?.()
    endStreams()
    try{
      const current=makeClient({executable:info.executable,cwd,env,
        immediateUnload:threadDesktop,
        onEvent:(method,p)=>{if(client===current)session?.event(method,p)},
        onRequest:(method,p)=>client===current&&session?session.onRequest(method,p):undefined,
        onExit:()=>{if(client===current&&mode==='phone'&&!transitioning){session?.dispose();change('blocked')}}
      })
      client=current
      await client.start()
      const account=await verify(client)
      scope=accountKey(account)
      check(!expected||expected===scope,'电脑登录账号已改变，请取消交接并重新申请接管。')
      bound=scope
      session=makeSession({client,account,host,verify,currentAccountOnly,desktopGateway:threadDesktop?gateway:undefined,
        desktopInstance:info.running?info.instance:undefined,remember})
      if(saved)await session.restoreDesktop(saved.threads,info.running)
      await session.list()
      const after=await host.inspect()
      const together=info.running&&info.instance&&after.running&&info.instance===after.instance
      check(client.alive&&(together||!info.running&&!after.running)&&info.executable===after.executable,
        '桌面实例或安装发生变化，未接管。')
      if(!saved)check(await host.writersReleased()===true&&client.alive,'未确认会话写锁已释放或 Web 服务已就绪，未接管。')
      remember(session.desktopIds?.()??[])
      job=undefined;change('phone')
      return {mode:'phone'}
    }catch(err){
      try{await stopOwner()}catch{job=undefined;change('blocked');throw Object.assign(problem('后台仍在释放，请先核对。'),{hold:true})}
      throw err
    }
  }
  let booted=false
  async function restore(){
    if(booted||!recovery||!threadDesktop||mode!=='desktop'||ticket||transitioning||closing||legacyWrites||activeCalls)return false
    booted=true
    transitioning=restoring=true
    try{
      const saved=await recovery.read()
      if(!saved)return false
      const info=await host.inspect()
      check(!info.running||info.instance,'无法唯一确认桌面实例。')
      principalKey=saved.principal??undefined
      await activate(info,saved.scope,saved)
      return true
    }catch{
      principalKey=undefined
      bound=undefined
      try{recovery.clear()}catch{}
      console.warn('未能核对上次的设备、账号或桌面状态，未自动接管。')
      return false
    }finally{transitioning=restoring=false}
  }
  async function transition(path,body,ctx){
    const {local,principal}=ctx
    check(!transitioning&&!closing,'另一项交接正在进行，请稍后核对。')
    check(body?.generation===generation,'控制状态已变化，请刷新后重试。')
    if(path==='/claim'){
      check(mode==='desktop'&&(local===true||principal?.key),'仅限本机或已验证的 Tailscale 账号。',403)
      localClaim=local===true
      principalKey=localClaim?undefined:principal.key
      ticket=opaque();bound=undefined;change('desktop')
      ctx.setTicket(ticket)
      return {paired:true}
    }
    if(path==='/unpair'){
      check(mode==='desktop'&&(local||paired(ctx)),'请先交还控制权。',403)
      ticket=undefined;bound=undefined;principalKey=undefined;localClaim=false;change('desktop')
      return {paired:false}
    }
    check(authorized(ctx)||((local||principal?.key)&&['/release','/cancel'].includes(path)),'请先通过本机或已验证的 Tailscale 账号申请接管。',403)
    if(path==='/recheck'){
      check(mode==='waiting'&&job?.phase==='busy','当前没有等待复查的交接。')
      job.recheck()
      return {waiting:true}
    }
    if(path==='/cancel'){
      check(mode==='waiting','没有等待中的交接。')
      check(!job||job.cancellable,'正在退出桌面或启动 Web 工作区，请等待交接结果。')
      job?.cancel();job=undefined
      change('desktop');return {}
    }
    check(!legacyWrites&&!activeCalls,'尚有请求正在处理，请稍后再试。')
    transitioning=true
    try{
      if(path==='/take'){
        check(['desktop','waiting'].includes(mode),'当前无法接管。')
        check(!job||job.phase==='failed'&&body.automatic===true,'交接已在进行，请勿重复操作。')
        try{gateway?.checkHandoff?.()}catch(e){
          if(e.statusCode===409)throw problem('有提交或模型预约尚未结束，请先核对或取消预约。')
          throw e
        }
        if(body.automatic===true){
          const direct=localClaim&&paired(ctx)
          check(direct||principal?.key&&(delegated(ctx)||eq(principalKey,principal.key)),'请先通过本机或 Tailscale 账号申请接管。',403)
          if(!direct){
            localClaim=false
            principalKey=principal.key
          }
          change('waiting');endStreams()
          job=startHandoff({...handoff,host,probe,activate,bound,principal,local:direct,now,
            checkReady(){check(!closing&&!legacyWrites&&!activeCalls,'还有操作正在处理。');gateway?.checkHandoff?.()}})
          return {waiting:true}
        }
        const info=await host.inspect()
        if(info.running){
          if(gateway?.ownerIdentity){
            const key=accountKey(await gateway.ownerIdentity())
            check(!bound||bound===key,'电脑登录账号已改变，请重新申请接管。')
            bound=key
          }
          if(mode!=='waiting')change('waiting')
          return {waiting:true,message:'请从本机或已验证的同账号浏览器发起自动接管。'}
        }
        check(await host.writersReleased()===true,'会话写锁尚未释放，未接管。')
        return await activate(info,bound)
      }
      if(path==='/release'){
        check(['phone','blocked'].includes(mode),'当前没有 Web 主控。')
        if(mode==='phone')await session.canRelease()
        const expected=scope||bound
        if(threadDesktop)recovery?.clear()
        try{await stopOwner()}catch(err){change('blocked');throw err}
        change('desktop')
        return await waitForDesktop(expected)
      }
      throw problem('未知操作。',404)
    }finally{transitioning=false}
  }
  async function request(path,data,ctx){
    if(path==='/status'&&data===undefined){
      if(workspace(ctx)&&ctx.principal?.key&&!await ctx.principal.recheck?.()){
        return status({...ctx,principal:undefined})
      }
      return status(ctx)
    }
    const platformPreview=path==='/file-preview'&&data?.platform!==undefined&&data.platform!=='codex'
    if(platformPreview||path==='/platforms'||path.startsWith('/platforms/')){
      check(!closing&&!transitioning&&!job&&['desktop','phone'].includes(mode),'请等待设备交接完成。')
      check(ctx.local||ctx.principal?.key,'仅限本机或已验证的 Tailscale 账号。',403)
      check(mode==='desktop'||workspace(ctx)||delegated(ctx),'请使用已接管的设备。',403)
      check((mode==='desktop'&&data===undefined)||ctx.generation===generation,'设备控制状态已变更，请刷新。')
      activeCalls++
      try{
        if(mode==='phone'&&ctx.principal?.key){
          await recheckIdentity(ctx)
          check(workspace(ctx)||delegated(ctx),'设备授权已变化。',403)
          check(ctx.generation===generation,'设备控制状态已变更，请刷新。')
        }
        const recheckFiles=async()=>{
          await recheckIdentity(ctx)
          check(!delegates.has(ctx)&&ctx.generation===generation&&!closing&&!transitioning&&!job&&
            (!ctx.local||identity===await ctx.platformKey?.(true))&&
            (mode==='desktop'||workspace(ctx)),'附件发送权限已变化，未发送。',403)
        }
        const proxy=delegates.has(ctx)
        const identity=ctx.local?await ctx.platformKey?.(data!==undefined):ctx.principal.key
        const authorize=async()=>{
          await recheckIdentity(ctx)
          check(!proxy&&ctx.generation===generation&&!closing&&!transitioning&&!job&&
            (mode==='desktop'||workspace(ctx))&&(!ctx.local||identity===await ctx.platformKey?.(true)),
            '项目访问权限已变化，请重新选择。',403)
        }
        if(platformPreview){
          check(!proxy,'请使用直连设备。',403)
          await authorize()
          const result=await platforms.filePreview(data,identity||'local',ctx.local===true)
          await authorize()
          return result
        }
        const download=data?.action==='download'
        if(download)check(!proxy&&ctx.download&&/^\/platforms\/dshphone\/[\w-]{43}$/.test(path),'请从主机直连入口下载。',403)
        const result=await platforms.request(path,data,identity||'local',data?.files?recheckFiles:undefined,
          {local:ctx.local===true,proxy,download,authorize:proxy?undefined:authorize,
            notifyAuthorize:proxy?undefined:notificationGuard(ctx,identity)})
        if(download)return await ctx.download(result,authorize)
        return result
      }
      finally{activeCalls--}
    }
    // Also applies to delegated device calls, which bypass the HTTP router.
    if(sharedWorkspace)throw problem('Codex 已改用共享工作区，请刷新页面。',410)
    if(['/claim','/unpair','/take','/recheck','/cancel','/release'].includes(path)){
      check(data&&typeof data==='object','请求缺少交接信息。',400)
      return transition(path,data,ctx)
    }
    function checkSession(){
      check(canUseSession(ctx),'此设备没有控制权。',403)
      check(!closing&&!transitioning&&mode==='phone'&&ctx.generation===generation,'控制权已变化，请刷新。')
      check(client?.alive&&session,'Web 主控已断开，请重新核对。')
    }
    checkSession()
    const id=/^\/threads\/([0-9a-f-]{36})$/.exec(path)?.[1]
    async function recheckSession(){
      await recheckIdentity(ctx)
      checkSession()
    }
    async function recheckUpload(){
      await recheckSession()
      check(paired(ctx)||workspace(ctx),'请在当前主控浏览器提交。',403)
    }
    activeCalls++
    try{
      if(path==='/file-preview'&&data!==undefined){
        check(workspace(ctx),'请使用直连主控设备。',403)
        await recheckSession()
        const result=await session.filePreview(data)
        await recheckSession()
        check(workspace(ctx),'设备授权已变化。',403)
        return result
      }
      const readId=data!==undefined&&readReceipt.exec(path)?.[1]
      if(readId){
        check(workspace(ctx)||delegated(ctx),'此设备没有确认已读的权限。',403)
        await recheckSession()
        return await session.markRead(readId,data)
      }
      // Reserve the writer before awaiting identity checks, including for a second browser.
      if(data!==undefined&&path==='/threads'){
        if(data.accessMode!==undefined)check(workspace(ctx)&&data.accessMode==='full','请从本机或已验证的直连页面选择权限。',403)
        if(creating)throw Object.assign(problem('上一项新建会话操作仍在确认，请勿重复提交。'),{uncertain:true})
        creating=true
        try{
          if(ctx.principal?.key)await recheckSession()
          const verifyPeer=delegated(ctx)&&data.verification!==undefined&&!Object.hasOwn(data,'files')
          return await session.create(data,verifyPeer?recheckSession:recheckUpload,delegates.has(ctx),ctx.collaboration,ctx.stage)
        }finally{creating=false}
      }
      if(data!==undefined&&id){
        const permissionWrite=data.action==='settings'&&changesPermissions(data)
        if(permissionWrite||data.forSession!==undefined||session.fullAccess?.has(id))
          check(workspace(ctx),'此权限仅限直连主控页面。',403)
        if(['desktop','reclaim'].includes(data.action)||data.desktop!==undefined){
          check(threadDesktop&&workspace(ctx)&&!delegates.has(ctx),'仅限直连 Windows 的主控页面。',403)
        }
        if(writing.has(id))throw Object.assign(problem('上一项操作仍在确认，请勿重复提交。'),{uncertain:true})
        writing.add(id)
        try{
          if(ctx.principal?.key)await recheckSession()
          const reviewWrite=data.action==='review'||(data.action==='send'&&(data.review||data.reviewOf)&&!data.files)
          const recheck=permissionWrite?async()=>{
            await recheckSession()
            check(workspace(ctx),'此权限仅限直连主控页面。',403)
          }:reviewWrite?recheckSession:recheckUpload
          return await session.action(id,data,recheck,ctx.collaboration,ctx.stage,workspace(ctx))
        }finally{writing.delete(id)}
      }
      if(ctx.principal?.key)await recheckSession()
      if(data===undefined){
        const canUseFullAccess=workspace(ctx)
        const shared=canUseFullAccess||delegated(ctx)
        const requestAccess={canAnswer:canUseSession(ctx),canUseFullAccess,browser:ctx.requestBrowser}
        const browserThread=browserToolsRoute.exec(path)?.[1]
        if(browserThread&&uuid.test(browserThread)){
          const current=session
          const result=await current.browserTools(browserThread)
          await recheckSession()
          check(current===session,'已交还控制权。')
          return result
        }
        if(path==='/threads')return await session.list(shared,requestAccess)
        if(path==='/projects')return await session.projects(delegates.has(ctx))
        const verification=/^\/verification\/([\w-]{43})$/.exec(path)
        if(verification&&delegated(ctx)&&host.platform==='darwin'){
          const result=await session.verification(verification[1])
          await recheckSession()
          return {...result,reportVersion:1}
        }
        const report=/^\/verification-result\/([a-f0-9-]{36})$/.exec(path)
        if(report&&uuid.test(report[1])&&delegated(ctx)&&host.platform==='darwin'){
          const result=await session.verificationResult(report[1])
          await recheckSession()
          return result
        }
        const creation=path.startsWith('/creations/')?path.slice('/creations/'.length):''
        if(uuid.test(creation))return await session.creation(creation)
        if(path==='/models')return await session.models()
        if(path==='/account')return await session.accountInfo()
        const streamId=/^\/threads\/([0-9a-f-]{36})\/live$/.exec(path)?.[1]
        if(streamId&&ctx.stream){
          const current=session
          return await current.listen(streamId,ctx.stream,async()=>{
            await recheckSession()
            check(session===current,'已交还控制权。')
          })
        }
        const transcript=/^\/threads\/([0-9a-f-]{36})\/transcript$/.exec(path)
        if(transcript){
          check(workspace(ctx)&&!delegates.has(ctx)&&uuid.test(transcript[1]),'请使用当前工作区直连入口。',403)
          const current=session
          const result=await current.transcript(transcript[1],ctx.cancelled)
          await recheckSession()
          check(current===session&&workspace(ctx),'已交还控制权。',403)
          return result
        }
        const picture=/^\/threads\/([0-9a-f-]{36})\/images\/([\w-]{32})$/.exec(path)
        if(picture){
          check(workspace(ctx)&&!delegates.has(ctx),'请使用当前工作区直连入口。',403)
          const current=session
          const result=await current.image(picture[1],picture[2],ctx.cancelled)
          await recheckSession()
          check(current===session&&workspace(ctx),'已交还控制权。',403)
          return result
        }
        if(id)return await session.detail(id,shared,canUseFullAccess,threadDesktop&&canUseFullAccess,
          {preview:ctx.preview,knownTurn:ctx.knownTurn,stage:ctx.stage,...requestAccess})
      }else if(path==='/projects'){
        return await session.manageProject(data,delegates.has(ctx))
      }
      throw problem('未知接口。',404)
    }finally{activeCalls--}
  }
  function pushReady(){
    return mode==='phone'&&!closing&&!transitioning&&!restoring&&!job&&client?.alive&&session&&scope
  }
  async function verifyPushAccount(current,expected){
    let verified
    try{verified=accountKey(await verify(current))===expected}catch{}
    check(verified,'Web 主控账号已变化，请重新核对。')
  }
  async function pushScope(ctx){
    check(workspace(ctx)&&!ctx.linkRequest,'请使用当前工作区直连入口。',403)
    check(pushReady()&&ctx.generation===generation,'控制权已变化，请刷新。')
    const current=client,expected=scope
    await recheckIdentity(ctx)
    await verifyPushAccount(current,expected)
    await recheckIdentity(ctx)
    check(workspace(ctx)&&!ctx.linkRequest&&!ctx.cancelled?.(),'请使用当前工作区直连入口。',403)
    check(pushReady()&&ctx.generation===generation&&client===current&&scope===expected,'控制权已变化，请刷新。')
    return expected
  }
  async function pushRequests(details = false){
    if(!pushReady())return
    const current=client,source=session,expected=scope,version=generation
    if(!source.pushRequests().length)return
    try{await verifyPushAccount(current,expected)}catch{return}
    if(!pushReady()||client!==current||session!==source||scope!==expected||generation!==version)return
    const titles=new Map()
    if(details){
      const page=await source.list(false).catch(()=>null)
      for(const row of page?.threads??[])titles.set(row.id,row.title)
      if(!pushReady()||client!==current||session!==source||scope!==expected||generation!==version)return
    }
    const requests=source.pushRequests(details)
    if(details)for(const request of requests)request.title=titles.get(request.threadId)
    return {scope:expected,requests}
  }
  async function close({maintenance=false}={}){
    check(!closing&&!activeCalls&&!legacyWrites&&!transitioning&&!writing.size&&!creating,'仍有操作待完成。')
    check(!platforms.busy(),'其他平台仍在执行任务。')
    check(!job||(!maintenance&&job.cancellable),'交接尚未结束。')
    if(maintenance){
      check(mode==='phone'||mode==='desktop','正在交接或控制状态异常。')
      check(!session?.active.size,'当前任务尚未完成。')
      gateway?.checkHandoff?.()
    }
    // Close the gate synchronously before the first asynchronous idle check.
    closing=true
    try{
      if(job){job.cancel();await job.done;job=undefined}
      if(session&&mode==='phone')await session.canRelease({preserveDesktop:!!recovery&&threadDesktop})
    }catch(error){closing=false;throw error}
    // A platform drain can be retried before Codex ownership has been touched.
    try{await platforms.close()}catch(error){closing=false;throw error}
    try{await stopOwner()}catch(error){
      change('blocked')
      closing=false
      throw Object.assign(error,{cleanupFailed:true})
    }
    endStreams()
  }
  function grantDevice(ctx,role,valid){
    check(!closing&&!transitioning&&ctx.generation===generation&&ctx.principal?.key&&
      (mode==='desktop'||mode==='phone'&&(paired(ctx)||ctx.linkRequest===true&&workspace(ctx))),'当前设备暂时无法授权。',403)
    const startTicket=ticket
    let accountScope=scope
    const permitted=()=>!closing&&valid()&&startTicket===ticket&&(!accountScope||!scope||scope===accountScope)
    const handle=async (path,data,peer)=>{
      check(permitted(),'设备授权已失效，请重新选择设备。',403)
      if(!accountScope&&scope)accountScope=scope
      const control=role==='control'
      const target={generation:peer.generation,stream:peer.stream,valid:permitted,principal:{
        key:peer.principal.key,recheck:async()=>permitted()&&await peer.principal.recheck()
      }}
      delegates.set(target,role)
      if(path==='/status'&&data===undefined)return {...status(target),paired:false,delegated:true,role,
        platforms:control&&['phone','desktop'].includes(mode),scope:mode==='phone'?scope:undefined,
        activityRevision:mode==='phone'?session?.activityRevision:undefined}
      check(target.generation===generation,'副端控制状态已变化，请刷新。')
      const thread=/^\/threads\/([0-9a-f-]{36})$/.exec(path)?.[1]
      if(data===undefined&&(path==='/threads'||thread)&&(mode==='desktop'||!control)){
        check(!transitioning&&['desktop','phone'].includes(mode),'请等待副端交接完成。')
        activeCalls++
        try{
          const desktop=mode==='desktop'
          const snapshot=desktop?await gateway.list(null):await session.list(true,{canAnswer:false,canUseFullAccess:false})
          if(!thread){
            let tasks
            if(desktop){
              try{tasks=(await gateway.tasks?.())?.tasks}catch{}
            }
            check(permitted()&&generation===target.generation,'设备授权已变化。',403)
            return deviceThreads(snapshot,{desktop,tasks})
          }
          check(permitted()&&generation===target.generation,'设备授权已变化。',403)
          check(snapshot.threads.some(row=>row.id===thread&&!row.sharedPin),'该会话不在当前设备列表内。',404)
          const view=desktop?await gateway.history(thread,null,{currentOnly:true}):await session.detail(thread,false)
          check(permitted()&&generation===target.generation,'设备授权已变化。',403)
          const waitingStatus=view.waitingStatus??(['inProgress','unknown'].includes(view.turns.at(-1)?.status)
            ? snapshot.threads.find(row=>row.id===thread)?.attention : undefined)
          return {...(attentionStatuses.has(waitingStatus)&&{waitingStatus}),turns:view.turns.map(({id,status,items})=>({id,status,
            items:items.filter(i=>i.text&&['user','answer'].includes(i.kind)).map(({id,kind,text})=>
              ({id,kind,text:kind==='user'?peerText(text):text})).filter(i=>i.text)}))}
        }finally{activeCalls--}
      }
      const allowed=control&&(data===undefined
        ? /^\/(?:verification\/[\w-]{43}|threads(?:\/[a-f0-9-]{36}(?:\/live)?)?|models|projects|account|(?:creations|verification-result)\/[a-f0-9-]{36})$/.test(path)||browserToolsRoute.test(path)
        : path==='/threads'||path==='/projects'||readReceipt.test(path)||
          thread&&['send','resume','steer','interrupt','answer','pin','rename','settings','review'].includes(data.action)||
          path==='/take'&&data.automatic===true||path==='/release'||path==='/cancel'||path==='/recheck')
      const platformPoll=data===undefined&&/^[/]platforms[/](hermes|deepseek|antigravity|antigravitydesktop|dshphone)[/]activity$/.test(path)
      const agyDesktop=/^\/platforms\/antigravitydesktop(?:\/[\w-]{43}(?:\/\d{1,16})?)?$/.test(path)&&
        (data===undefined||['connect','open','disconnect'].includes(data?.action))
      const external=control&&!['notifications','accountUsage','subagents','providerList','providerSave','handoffPrepare','handoffSend','handoffLocate'].includes(data?.action)&&!Object.hasOwn(data??{},'files')&&(platformPoll||agyDesktop||/^\/platforms(?:\/(?:hermes|deepseek|antigravity|dshphone)(?:\/[\w-]{43}(?:\/\d{1,12})?)?)?$/.test(path))
      check(allowed||external,'此操作超出副端授权范围。',403)
      const result=await request(path,data,target)
      check(permitted(),'授权已变化，请在副端核对操作结果。',403)
      return path==='/threads'&&data===undefined?deviceThreads(result,{control:true}):result
    }
    return Object.assign(handle,{permitted})
  }
  async function hermesDestination(body,principal){
    const before=generation
    const verify=()=>check(principal?.key&&before===generation&&!closing&&!transitioning&&!job&&
      (mode==='desktop'||workspace({principal})),'当前设备无法打开 Hermes。',403)
    verify()
    activeCalls++
    try{
      const url=await platforms.hermesDestination(body,principal.key)
      verify()
      return url
    }finally{activeCalls--}
  }
  return {request,legacy,close,grantDevice,restore,pushScope,pushRequests,hermesDestination,
    setHermesPush:value=>platforms.setHermesPush(value),
    get connectionReady(){return Boolean(pushReady())},get mode(){return mode}}
}
