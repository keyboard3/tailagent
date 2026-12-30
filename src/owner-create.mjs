import {createHash} from 'node:crypto'
import {inspectRevision,macTools,sameRevision} from './collaboration.mjs'
import {projectManager} from './owner-projects.mjs'
import {checked} from './project-folders.mjs'
import {hashProjectKey} from './shared-display.mjs'
import {prepareInput,validateOwnerFiles} from './owner-attachments.mjs'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {basename, dirname, isAbsolute, join, normalize, parse} from 'node:path'

const uuid=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const verificationFields=new Set(['clientId','projectKey','text','verification'])
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('base64url')
const valid=(value,message)=>{
  if(!value)throw Object.assign(new Error(message),{publicMessage:message,statusCode:409})
}
const pathKey=value=>{
  if(typeof value!=='string'||!isAbsolute(value))return ''
  const path=normalize(value.replace(/^\\\\\?\\/, ''))
  if(path===parse(path).root||path.startsWith('\\\\'))return ''
  return process.platform==='win32'?path.toLowerCase():path
}

export function ownerCreation({client,host,authorize,lookup,account,directory,models,loaded,active,ended,ambiguous,rowFor,reserveFirst,clearFirst,projectOptions,uploadStore,fullAccess,recordPermissions,verificationThreads,webAllowed,team,reviews,inspectCollaborationRevision=inspectRevision}){
  const manager=projectManager({client,authorize,alone,canCreate,account,...projectOptions})
  let managing=false
  const root=join(directory,'creations',digest([account.userId,account.accountId,account.sessionId]))
  const creating=new Set()
  const verificationKeys=new Set()
  const keys=new Set()
  // Keep the native project idempotency key stable while isolating browser choices.
  const choiceKey=(cwd,projectId,delegated)=>digest(delegated?['delegated',cwd,projectId]:[cwd,projectId])
  const temporaryKey=delegated=>delegated?digest(['delegated',manager.temporary.key]):manager.temporary.key
  async function catalog(delegated){
    await authorize()
    const rows=await lookup(client,account,null)
    const choices=new Map()
    for(const row of rows){
      if(row.ephemeral!==false||row.parentThreadId!=null||row.attachedToThreadId!=null||row.archived||!uuid.test(row.id))continue
      const cwd=pathKey(row.cwd)
      if(!cwd||manager.isScratch(cwd))continue
      const projectId=typeof row.projectId==='string'&&row.projectId.trim()?row.projectId:null
      const key=choiceKey(cwd,projectId,delegated)
      if(!choices.has(key))choices.set(key,{key,cwd:row.cwd,projectId,source:row.id,name:basename(row.cwd),parent:basename(dirname(row.cwd))})
    }
    const registered=await manager.catalog(delegated).catch(()=>[])
    for(const row of registered){
      const cwd=pathKey(row.cwd)
      if(!cwd)continue
      const key=choiceKey(cwd,row.projectId,delegated)
      const existing=choices.get(key)
      if(!existing)choices.set(key,{...row,key})
      else if(row.primary)existing.primary=true
    }
    await authorize()
    return choices
  }
  async function projects(delegated=false){
    const choices=await catalog(delegated)
    const key=temporaryKey(delegated), {name}=manager.temporary
    const projects=[...choices.values()].map(({key,name,parent,source,cwd,projectId,primary})=>({
      key,name,parent,source,groupKey:hashProjectKey(projectId?'project:'+projectId:'cwd:'+cwd),
      ...(primary&&{primary:true})
    }))
    return {projects,temporary:{key,name,parent:'',source:'',temporary:true},manage:true,reviewSupported:!!reviews}
  }
  async function manageProject(data,delegated=false){
    valid(!managing,'上一个项目操作仍在进行。')
    managing=true
    try{
      const result=await manager.manage(data,delegated)
      if(result.folders)return result
      const key=choiceKey(pathKey(result.cwd),result.projectId,delegated)
      const choice=(await catalog(delegated)).get(key)
      valid(choice,'未能确认项目，请刷新后再试。')
      return {project:{key,name:choice.name,parent:choice.parent,source:choice.source}}
    }finally{managing=false}
  }
  async function write(key,step,value){
    await writeFile(join(root,key+'.'+step),value,{flag:'wx',mode:0o600,flush:true})
  }
  async function read(key,step){
    try{return await readFile(join(root,key+'.'+step),'utf8')}
    catch(error){if(error.code==='ENOENT')return null;throw error}
  }
  const isVerification=async id=>await read(id,'verification')==='1'
  async function creation(key){
    valid(typeof key==='string'&&uuid.test(key),'无效的首条消息编号。')
    await authorize()
    if(await read(key,'rejected')==='1')return {state:'rejected'}
    const id=await read(key,'thread')
    if(!id||!uuid.test(id))return {state:'unknown'}
    try{
      await rowFor(id)
      const turnId=await read(key,'accepted')
      if(turnId&&uuid.test(turnId)){
        await authorize()
        return {state:'accepted',threadId:id,turnId}
      }
      const page=await client.request('thread/turns/list',{threadId:id,sortDirection:'desc',itemsView:'full',limit:12})
      const turn=page.data.find(t=>t.items?.some(item=>item.type==='userMessage'&&item.clientId===key))
      await authorize()
      if(turn){
        await clearFirst(id,key)
        ambiguous.delete(id)
        return {state:'accepted',threadId:id,turnId:turn.id}
      }
    }catch{ /* Remain uncertain until current membership and the receipt can be checked. */ }
    return {state:'unknown'}
  }
  async function alone(){
    valid(!(host.running?await host.running():(await host.inspect()).running),'电脑已打开，请先核对主控状态。')
    await authorize()
  }
  async function canCreate(){
    if(!webAllowed)return alone()
    valid(await webAllowed(),'无法确认桌面身份，未新建会话。')
    await authorize()
  }
  async function verification(key){
    const choice=(await catalog(true)).get(key)
    valid(choice&&await checked(choice.cwd),'项目不可用。')
    return inspectCollaborationRevision(choice.cwd)
  }
  async function create(data,recheckUpload,delegated=false,bridge,stage){
    const {clientId:key,text,projectKey,model,effort,files}=data
    const verificationTask=Object.hasOwn(data,'verification')
    if(!verificationTask){
      valid(data.review===undefined||data.review===true&&reviews,'无法启用任务验收。')
      validateOwnerFiles(files)
    }
    valid(typeof key==='string'&&uuid.test(key)&&typeof text==='string'&&(text.trim()||files?.length)&&text.length<=100000,'请输入有效的首条消息。')
    valid(typeof projectKey==='string'&&projectKey.length===43&&!Object.hasOwn(data,'cwd')&&!Object.hasOwn(data,'projectId'),'请从列表选择项目。')
    if(keys.has(key))return {state:'unknown'}
    keys.add(key)
    let id,dispatch=false,started=false,confirmed=false,prepared
    try{
      await authorize()
      await mkdir(root,{recursive:true,mode:0o700})
      try{await write(key,'start','1')}catch(e){if(e.code==='EEXIST')return await creation(key);throw e}
      started=true
      const choice=projectKey===temporaryKey(delegated)?manager.temporary:(await catalog(delegated)).get(projectKey)
      valid(choice,'项目列表已变化，请重新选择。')
      if(verificationTask){
        valid(host.platform==='darwin'&&delegated&&!choice.temporary,'仅允许 Mac 代理只读验证。')
        valid(Object.keys(data).every(field=>verificationFields.has(field))&&data.verification&&
          Object.keys(data.verification).length===3&&['repo','head','clean'].every(k=>Object.hasOwn(data.verification,k)),
          '验证请求包含无效字段。')
        valid(sameRevision(data.verification,await verification(projectKey)),'工作区版本不一致。')
      }
      if(choice.temporary)await manager.prepareScratch()
      const {cwd,projectId}=choice
      if(model||effort)valid(model&&effort&&(await models()).models.some(m=>m.id===model&&m.efforts.includes(effort)),'模型或思考强度不可用，请重新选择。')
      stage?.('project')
      await canCreate()
      stage?.('desktop')
      valid(await checked(cwd),'项目目录不可用，请更换项目。')
      // Only this preset is selectable. Never forward arbitrary client configuration.
      const full=data.accessMode==='full'
      valid(data.accessMode===undefined||(full&&!delegated&&!verificationTask),'无法使用该权限模式。')
      if(full)await recheckUpload?.()
      const collaborate=bridge&&team&&host.platform==='win32'&&!delegated&&!choice.temporary
      const startedThread=await client.request('thread/start',{cwd,ephemeral:false,
        ...(full?{sandbox:'danger-full-access',approvalPolicy:'never'}:{}),...(projectId?{projectId}:{}),
        ...(collaborate?{dynamicTools:macTools}:{}),
        ...(verificationTask?{sandbox:'read-only',approvalPolicy:'never'}:{}),
        ...(model?{model,config:{model_reasoning_effort:effort}}:{})})
      const {thread}=startedThread
      if(verificationTask)valid(startedThread.sandbox?.type==='readOnly'&&startedThread.sandbox.networkAccess!==true&&
        startedThread.approvalPolicy==='never','无法确认只读权限。')
      if(full)valid(startedThread.sandbox?.type==='dangerFullAccess'&&startedThread.approvalPolicy==='never','Codex 未确认完整访问权限，首条消息未发送。')
      valid(uuid.test(thread?.id)&&thread.ephemeral===false&&!thread.parentThreadId&&thread.status?.type==='idle'&&
        !thread.attachedToThreadId&&!thread.turns?.length&&pathKey(thread.cwd)===pathKey(cwd)&&
        (!projectId||projectId===thread.projectId)&&(!choice.temporary||!thread.projectId)&&!loaded.has(thread.id),'未能确认新会话或项目，尚未发送。')
      id=thread.id
      creating.add(id)
      loaded.add(id)
      if(full)fullAccess.add(id)
      if(verificationTask){
        verificationThreads?.add(id)
        await write(id,'verification','1')
      }
      recordPermissions?.(id,startedThread)
      await write(key,'thread',id)
      stage?.('start')
      async function checkWriter(){
        const pids=await host.owners(id)
        valid(Number.isSafeInteger(client.pid)&&client.pid>0&&pids.length===1&&pids[0]===client.pid,'未能确认 Web 主控，尚未发送。')
        await canCreate()
        valid(!active.has(id)&&loaded.has(id),'会话状态发生变化，尚未发送。')
      }
      await checkWriter()
      prepared=await prepareInput(uploadStore,id,data,async()=>{
        await recheckUpload?.()
        await checkWriter()
      })
      if(full)await recheckUpload?.()
      if(data.review)await reviews.prepare(id,key)
      await reserveFirst(id,key)
      stage?.('reserve')
      if(verificationTask){
        valid(sameRevision(data.verification,await verification(projectKey)),'提交前项目版本已变化。')
        await recheckUpload?.()
        verificationKeys.add(key)
      }
      if(collaborate){
        team.enable(id)
        team.bind(id,cwd,bridge)
      }
      dispatch=true
      const result=await client.request('turn/start',{threadId:id,clientUserMessageId:key,input:prepared.input})
      confirmed=true
      const turnId=result.turn?.id
      valid(typeof turnId==='string'&&turnId,'未确认首条消息，请先核对。')
      if(!ended.has(turnId))active.set(id,turnId)
      if(data.review)await reviews.bind(id,key,turnId).catch(()=>{})
      await write(key,'accepted',turnId)
      await clearFirst(id,key)
      stage?.('ack')
      // A new thread is not discoverable until the first turn reaches the index.
      for(const ms of [0,100,220,400,800]){
        if(ms)await new Promise(resolve=>setTimeout(resolve,ms))
        await authorize()
        try{await rowFor(id)}catch{continue}
        await authorize()
        stage?.('index')
        return {state:'accepted',threadId:id,turnId}
      }
      return {state:'syncing'}
    }catch(error){
      if(!started)throw error
      if(!dispatch||(!confirmed&&(error.dispatched===false||Number.isInteger(error.rpcCode)))){
        if(id&&data.review)await reviews.cancel(id,key).catch(()=>{})
        await prepared?.discard?.()
        if(id)await clearFirst(id,key).catch(()=>{})
        await write(key,'rejected','1')
        return {state:'rejected',message:error.publicMessage||'新会话首条消息未发送，请核对项目和模型。'}
      }
      ambiguous.add(id)
      return {state:'unknown'}
    }finally{
      keys.delete(key)
      if(id)creating.delete(id)
    }
  }
  return {create,creation,projects,verification,isVerification,creating,manageProject,isScratch:manager.isScratch,
    verificationReceipt:key=>verificationKeys.has(key)?creation(key):undefined}
}
