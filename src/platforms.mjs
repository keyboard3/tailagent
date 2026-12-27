import {createHash,randomUUID} from 'node:crypto'
import {isAbsolute,basename,join} from 'node:path'
import {homedir} from 'node:os'
import {mkdir} from 'node:fs/promises'
import {localPath} from './install-root.mjs'
import {discoverPlatforms} from './platform-discovery.mjs'
import {createOwnerClient} from './owner-client.mjs'
import {createDeepSeekHistory} from './deepseek-history.mjs'

const names=['hermes','deepseek']
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{publicMessage:message,statusCode})}
const key=(...values)=>createHash('sha256').update(JSON.stringify(values)).digest('base64url')
const valid=value=>typeof value==='string'&&value.length>0&&value.length<=1024&&!/[\x00-\x1f]/.test(value)
const root=localPath('workspaces')
const summary=s=>({id:s.id,title:s.title,project:basename(s.cwd),projectKey:key('project',s.cwd),
  updatedAt:s.updatedAt,running:!!s.run})
const publicPhases=new Set(['正在处理','正在思考','正在回答','正在使用工具','正在停止','等待在 Hermes 中确认',
  '正在运行命令','正在搜索网页','正在读取文件','正在编辑文件','正在搜索文件','正在委派任务','正在查看图片','正在调用工具'])
function rememberDesktopActivity(p,id,{revision,running,phase,tools}){
  if(typeof running!=='boolean'||!Number.isSafeInteger(revision)||revision<(p.activity.get(id)?.revision??0))return
  p.activity.set(id,{revision,running,phase,tools})
}
function overviewRow(p,row){
  const session=p.sessions.get(row.sessionId)
  const current=!p.desktop&&session?.id===row.id?session:row
  const activity=p.activity.get(row.id)
  const running=!!(p.desktop?(activity?.running??row.running):current.run)
  const phase=p.desktop?activity?.phase:current.phase
  const tools=p.desktop?activity?.tools:current.tools?.size
  return {id:row.id,title:current.title,project:p.desktop?row.project:basename(current.cwd),running,
    updatedAt:Number.isFinite(current.updatedAt)?current.updatedAt:undefined,
    pinned:typeof row.pinned==='boolean'?row.pinned:undefined,
    phase:running?(publicPhases.has(phase)?phase:'正在处理'):undefined,
    tools:running&&Number.isInteger(tools)&&tools>=0&&tools<=4096?tools:undefined}
}
function enrich(row,metadata){
  if(valid(metadata?.title))row.title=metadata.title.slice(0,120)
  if(Number.isFinite(metadata?.updatedAt))row.updatedAt=metadata.updatedAt
}
const snapshot=s=>({...summary(s),messages:s.messages,revision:s.revision,notice:s.notice,
  phase:s.run?s.phase:'',tools:s.tools.size,partial:s.partial,stop:s.stop,runId:s.runId})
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
function update(s,u){
  if(!u||!s)return
  switch(u.sessionUpdate){
    case 'user_message_chunk':
      if(s.replaying&&u.content?.type==='text')append(s,'user',u.content.text)
      break
    case 'agent_message_chunk':
      if(u.content?.type==='text')append(s,'answer',u.content.text)
      s.phase='正在回答';break
    case 'agent_thought_chunk':s.phase='正在思考';break
    case 'tool_call':
    case 'tool_call_update':
      if(valid(u.toolCallId)&&s.tools.size<4096)s.tools.add(u.toolCallId)
      s.phase=['completed','failed'].includes(u.status)?'正在处理':'正在使用工具'
      break
    case 'session_info_update':
      if(valid(u.title))s.title=u.title.slice(0,120)
      break
    default:return
  }
  s.revision++
}

export function createPlatforms({discover=discoverPlatforms,makeClient=createOwnerClient,makeHistory=createDeepSeekHistory,workspace=root,home=homedir()}={}){
  const instances=new Map()
  let closed=false,config,discovery,expires=0
  async function installed(force){
    if(!force&&config&&Date.now()<expires)return config
    discovery??=discover().then(found=>{config=found;expires=Date.now()+30000;return found}).finally(()=>{discovery=undefined})
    return discovery
  }
  async function connect(name,entry){
    const cwd=join(workspace,name)
    await mkdir(cwd,{recursive:true,mode:0o700})
    const p={cwd,name,rows:new Map(),sessions:new Map(),previews:new Map(),activity:new Map(),revision:0,epoch:randomUUID()}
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
        if(hello?.protocolVersion!==1)fail('Hermes 网关协议版本不兼容。')
        const page=await bridge.request('catalog',{})
        if(!Array.isArray(page?.rows))fail('Hermes 目录不可用。')
        p.firstPage=page
        p.client=bridge
        p.desktop=true
        return p
      }catch{
        void bridge.close().catch(()=>{})
        p.fallback=true
      }
    }
    const client=makeClient({...entry,cwd,
      onEvent(method,data){
        if(method!=='session/update')return
        const s=p.sessions.get(data?.sessionId)
        if(s&&(s.run||s.replaying))update(s,data.update)
      },
      onRequest(method,data){
        // No file or terminal capabilities and no implicit permission grants.
        if(method!=='session/request_permission')return
        const s=p.sessions.get(data?.sessionId)
        if(s){s.notice='本次工具请求未授权，请在原平台处理。';s.revision++}
        return {outcome:{outcome:'cancelled'}}
      },
      onExit(){p.dead=true}
    })
    p.client=client
    try{
      const hello=await client.start()
      if(hello?.protocolVersion!==1)fail('平台协议版本不兼容。')
      const caps=hello.agentCapabilities??{}
      p.replay=caps.loadSession===true
      p.canList=!!caps.sessionCapabilities?.list
      p.canResume=!!caps.sessionCapabilities?.resume
      if(name==='deepseek'&&p.canList&&!p.replay){
        const dir=entry.env?.DSH_HOME||join(home,'.dsh')
        if(isAbsolute(dir))p.history=makeHistory(dir)
      }
      return p
    }catch(error){void client.close().catch(()=>{});throw error}
  }
  function describe(p,raw){
    if(!valid(raw?.sessionId)||!valid(raw.cwd)||!isAbsolute(raw.cwd)||/^[\\/]{2}/.test(raw.cwd))return
    const id=key(p.name,raw.sessionId,raw.cwd)
    return {id,sessionId:raw.sessionId,cwd:raw.cwd,title:valid(raw.title)?raw.title.slice(0,120):
      (basename(raw.cwd)||'会话')+' · '+id.slice(0,6)}
  }
  function trackAdmission(s,state){
    s.run=!!(state.running&&state.owned)
    const admission=s.run&&valid(state.admission)?state.admission:undefined
    if(!admission||admission!==s.admission)s.runId=admission?randomUUID():undefined
    s.admission=admission
  }
  async function list(p,more){
    if(p.desktop){
      const page=p.firstPage??await p.client.request('catalog',{cursor:more?p.cursor:undefined})
      p.firstPage=undefined
      const rows=new Map()
      for(const {sessionId,title,project,projectKey,running,pinned,ts} of page.rows){
        if(!valid(sessionId))continue
        const id=key(p.name,'gateway',sessionId)
        rows.set(id,{id,sessionId,title,project,projectKey,running,pinned,updatedAt:ts})
      }
      for(const [id,s] of p.sessions){
        if(s.run&&!rows.get(id)?.running){
          const state=await p.client.request('read',{sid:s.row.sessionId})
          trackAdmission(s,state)
          s.row.running=state.running
          rememberDesktopActivity(p,id,state)
          if(rows.has(id))rows.get(id).running=state.running
        }
        if(!rows.has(id)&&(s.created||s.run||page.cursor))rows.set(id,s.row)
        if(rows.has(id))s.row=rows.get(id)
      }
      p.rows=rows;p.cursor=page.cursor
      return {epoch:p.epoch,replay:true,desktop:true,more:!!p.cursor,
        rows:[...rows.values()].map(({sessionId,...row})=>row)}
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
    return {epoch:p.epoch,replay:p.replay,more:!!p.cursor,rows:[...rows.values()].map(summary),fallback:p.fallback}
  }
  async function desktopView(p,id,version,data){
    const what=data?.action??'read'
    const row=p.rows.get(id)
    if(what!=='new'&&!row)fail('请刷新 Hermes 会话列表。',404)
    let s=p.sessions.get(id)
    if(!s&&!['new','open'].includes(what))fail('请重新打开会话。')
    if(!s&&p.sessions.size>=20)fail('已打开 20 条会话，请在手机任务结束后断开再连接。')
    if(what==='older'){
      if(!valid(data.cursor))fail('请重新打开会话再加载历史。',400)
      const page=await p.client.request('older',{sid:row.sessionId,cursor:data.cursor})
      if(page.conflict||page.sessionId!==row.sessionId||!Array.isArray(page.messages))
        fail('Hermes 历史已更新，请重新打开会话。')
      return {id,messages:page.messages,historyCursor:page.historyCursor,partial:page.partial}
    }
    if(what==='send'){
      if(typeof data.text!=='string'||!data.text.trim()||data.text.length>60000)fail('请输入 1 至 60000 个字符。',400)
      if(s.run||s.unknown||s.revision!==data.revision)fail('请刷新核对会话状态。')
    }
    if(what==='cancel'&&(!s.run||!s.runId||data.runId!==s.runId))fail('只能停止本次手机提交的任务。')
    let result
    try{
      result=await p.client.request(what,{sid:row?.sessionId,revision:data?.revision??Number(version),text:data?.text,
        expected:what==='cancel'?s.admission:undefined})
    }catch(e){
      if(what==='send')s.unknown=true
      throw e
    }
    if(result.conflict)fail('Hermes 状态已变化，请刷新后再操作。')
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
    if(result.unchanged)return result
    const {sessionId,owned,admission,unconfirmed,...view}=result
    if(what==='new'){
      if(!valid(sessionId))fail('未能确认新会话。')
      id=key(p.name,'gateway',sessionId)
      if(p.rows.has(id))fail('请刷新核对会话。')
      p.rows.set(id,{id,title:'新会话',project:'Hermes',sessionId})
    }else if(row.sessionId!==sessionId)fail('会话已变化，请重新打开。')
    if(!s){
      s={created:what==='new',row:p.rows.get(id)}
      p.sessions.set(id,s)
    }
    trackAdmission(s,result)
    if(s.unknown&&s.run&&unconfirmed===false)s.unknown=false
    if(unconfirmed)s.unknown=true
    s.revision=view.revision
    s.row.running=view.running
    rememberDesktopActivity(p,id,view)
    if(what==='send'&&s.created&&s.row.title==='新会话')s.row.title=data.text.trim().slice(0,55)
    return {id,title:s.row.title,project:s.row.project,projectKey:s.row.projectKey,updatedAt:s.row.updatedAt,
      pinned:s.row.pinned,...view,desktop:true,runId:s.runId,
      stop:s.unknown?'unknown':view.stop,notice:s.unknown?'提交结果待核对，未自动重发。':view.waiting?'请在 Hermes 桌面端处理待确认事项。':''}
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
      partial:history.partial||!history.messages.length}
  }
  async function open(p,row,prior){
    if(row&&p.sessions.has(row.sessionId)){
      const loaded=p.sessions.get(row.sessionId)
      if(loaded.id!==row.id)fail('工作目录已变化，请刷新会话列表。')
      return snapshot(loaded)
    }
    if(p.sessions.size>=20)fail('已连接 20 个会话，请在任务结束后断开平台再重新连接。')
    if(!row){
      const result=await p.client.request('session/new',{cwd:p.cwd,mcpServers:[]})
      row=describe(p,{sessionId:result?.sessionId,cwd:p.cwd,title:'新会话'})
      if(!row||p.sessions.has(row.sessionId))fail('未能确认新会话，请刷新列表核对。')
      p.rows.set(row.id,row)
      row.created=true
    }
    const s={...row,revision:prior?.revision??1,messages:[],tools:new Set(),length:0,
      partial:!row.created&&!p.replay,notice:'',replaying:!row.created}
    p.sessions.set(s.sessionId,s)
    try{
      if(!row.created){
        if(!p.replay&&!p.canResume)fail('此版本无法恢复已有会话。')
        await p.client.request(p.replay?'session/load':'session/resume',{sessionId:s.sessionId,cwd:s.cwd,mcpServers:[]})
        if(prior&&!s.messages.length){
          s.messages=prior.messages
          s.length=s.messages.reduce((n,m)=>n+m.text.length,0)
          s.partial=prior.partial
        }
        p.previews.delete(row.id)
      }
      s.replaying=false;s.separate=true;s.tools.clear()
      return snapshot(s)
    }catch(e){p.sessions.delete(s.sessionId);throw e}
  }
  function checkText(data){
    if(typeof data.text!=='string'||!data.text.trim()||data.text.length>60000)fail('请输入 1 至 60000 个字符。',400)
  }
  function send(p,s,data){
    checkText(data)
    if(s.run||data.revision!==s.revision||s.stop==='unknown')fail('会话状态已变化，请核对后再发送。')
    s.run=true;s.runId=randomUUID();s.stop='';s.notice='';s.phase='正在处理';s.tools.clear()
    s.separate=true;append(s,'user',data.text);s.revision++
    if(p.history)s.updatedAt=Math.floor(Date.now()/1000)
    if(s.created&&s.title==='新会话')s.title=data.text.trim().slice(0,55)
    void p.client.request('session/prompt',{sessionId:s.sessionId,prompt:[{type:'text',text:data.text}]})
      .then(result=>{
        if(!result?.stopReason)throw Error()
        s.stop=result.stopReason
        if(!['end_turn','cancelled'].includes(s.stop))s.notice='本轮提前结束，请在原平台核对。'
      }).catch(()=>{s.notice='发送结果无法确认，请在原平台核对，不会自动重发。';s.stop='unknown'})
      .finally(()=>{s.run=false;s.revision++})
    return snapshot(s)
  }
  async function request(path,data,principal){
    if(closed)fail('平台连接正在关闭。')
    const scope=key('platforms',home,principal)
    const match=/^[/]platforms[/](hermes|deepseek)(?:[/]([A-Za-z0-9_-]{43})(?:[/](\d+))?)?$/.exec(path)
    if(data===undefined&&match&&!match[2]){
      const slot=instances.get(match[1])
      const p=slot?.scope===scope?slot.p:undefined
      if(!p||p.dead)return {connected:false,scope,rows:[]}
      return {connected:true,scope,rows:[...p.rows.values()].map(row=>overviewRow(p,row))}
    }
    const found=await installed(path==='/platforms')
    if(path==='/platforms'&&data===undefined)return {scope,installed:names.filter(n=>found[n])}
    if(!match||!found[match[1]])fail('未发现该平台。',404)
    const [,name,id,version]=match
    const action=data?.action
    let slot=instances.get(name)
    if(!slot&&action==='connect'){
      slot={scope,busy:false}
      instances.set(name,slot)
    }
    if(!slot)fail('请重新连接当前平台。',403)
    if(slot.scope!==scope)fail('该平台已在另一设备上连接，请先在原设备断开。',403)
    if(slot.busy)fail('上一项操作仍在进行。')
    slot.busy=true
    try{
      if(action==='connect'&&(!slot.p||slot.p.dead)){
        slot.p=await connect(name,found[name])
      }
      const p=slot.p
      if(!p||p.dead)fail('平台连接已断开，请重新连接。',503)
      if(action==='connect'){
        // A jump from the live overview can target a later page. Keep its membership and cursor.
        if(typeof data.target==='string'&&p.rows.has(data.target)){
          const rows=[...p.rows.values()].map(row=>p.desktop?
            (({sessionId,...visible})=>visible)(row):summary(row))
          return {epoch:p.epoch,replay:p.desktop||p.replay,desktop:!!p.desktop,more:!!p.cursor,rows,fallback:p.fallback}
        }
        try{return await list(p,false)}catch(error){
          if(!p.sessions.size){
            instances.delete(name)
            void p.client.close().catch(()=>{})
          }
          throw error
        }
      }
      if(data!==undefined&&data.epoch!==p.epoch)fail('连接已更新，请刷新后再操作。')
      if(data!==undefined&&typeof data.action!=='string')fail('缺少操作名称。',400)
      if(action==='more')return await list(p,true)
      if(action==='disconnect'){
        if([...p.sessions.values()].some(s=>s.run))fail('仍有任务在执行。')
        await p.client.close()
        instances.delete(name)
        return {}
      }
      if(p.desktop){
        if(data!==undefined&&(!['new','open','older','send','cancel'].includes(action)||(action==='new')!==!id||version!==undefined))
          fail('当前操作不可用。',400)
        return await desktopView(p,id,version,data)
      }
      if(action==='new')return await open(p)
      const row=p.rows.get(id)
      if(!row)fail('该会话不在当前平台列表中。',404)
      if(p.history&&!p.sessions.has(row.sessionId)){
        const known=p.previews.get(id)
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
      if(!data)return String(s.revision)===version?{unchanged:true}:snapshot(s)
      if(action==='send')return send(p,s,data)
      if(action==='cancel'&&s.run&&data.runId===s.runId){
        await p.client.cancelSession(s.sessionId)
        if(s.run){s.phase='正在停止';s.revision++}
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
  return {request,busy,close}
}
