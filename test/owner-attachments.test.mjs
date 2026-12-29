import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {cp,link,mkdir,mkdtemp,readFile,readdir,realpath,rm,stat,symlink,writeFile} from 'node:fs/promises'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {localPath,installRoot} from '../src/install-root.mjs'
import {readLocalImage} from '../src/local-image.mjs'
import {join} from 'node:path'
import {homedir,tmpdir} from 'node:os'
import {Readable} from 'node:stream'
import {createOwnerSession} from '../src/owner-session.mjs'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {createUploadStore} from '../src/uploads.mjs'
import {uploadsRoot} from '../src/attachment-text.mjs'
import {mobileServer} from '../src/http.mjs'

const picture=new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+px0sAAAAASUVORK5CYII=', 'base64')],'tiny.png')
const document=new File(['内容'],'说明.txt')

async function fixture(t,makeSession=createOwnerSession){
  // Windows upload storage requires a private user directory, even in a clean checkout.
  const cwd=await mkdtemp(join(process.platform==='win32'?homedir():tmpdir(),'tailagent-owner-files-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const root=join(cwd,'uploads'),store=createUploadStore({root})
  const id=randomUUID(),head=randomUUID(),turnId=randomUUID()
  const account={userId:'u',accountId:'a',sessionId:'s'}
  const row={id,cwd,ephemeral:false,status:{type:'idle'},turns:[]}
  const state={head,status:'completed',sent:[],account,items:[]}
  const client={pid:7,alive:true,async request(method,params){
    if(method==='thread/start')return {thread:row}
    if(method==='thread/read')return {thread:row}
    if(method==='thread/queue/list')return {data:[]}
    if(method==='thread/turns/list'){
      state.historyCalls=(state.historyCalls||0)+1
      return {data:[{id:state.head,status:state.status,items:state.items}]}
    }
    if(method==='turn/start'||method==='turn/steer'){
      state.sent.push(params)
      if(state.failure)throw state.failure
      return method==='turn/steer'?{turnId:state.head}:{turn:{id:turnId}}
    }
    throw Error(method)
  }}
  const host={owners:async()=>[7],running:async()=>false}
  const options={client,account,host,directory:join(cwd,'receipts'),legacy:join(cwd,'legacy'),
    projectOptions:{roots:[],scratchBase:join(cwd,'scratch')},
    lookup:async()=>[row],verify:async()=>state.account,uploadStore:{async save(...args){
      const upload=await store.save(...args)
      state.afterSave?.()
      return upload
    }}}
  const session=makeSession(options)
  t.after(()=>session.dispose())
  const projectKey=(await session.projects()).projects[0].key
  const body={clientId:randomUUID(),text:'',files:[picture,document]}
  const send={...body,action:'send',expectedTurnId:head}
  const first={...body,projectKey}
  const path=join(root,id,body.clientId)
  return {session,id,state,send,first,path,options,turnId}
}

test('first turn and existing send retain mixed inputs and suppress replay',async t=>{
  for(const creating of [true,false]){
    const {session,id,state,send,first,path,options}=await fixture(t)
    if(!creating)session.loaded.add(id)
    const result=creating?await session.create(first):await session.action(id,send)
    assert.equal(result.state,'accepted')
    const {input}=state.sent[0]
    assert.equal(input[0].type,'text')
    assert.ok(input[0].text.includes('说明.txt'))
    assert.ok(input[0].text.includes(join(path,'2-说明.txt').replaceAll('\\','\\\\')))
    assert.deepEqual(input[1],{type:'localImage',path:join(path,'1-tiny.png')})
    assert.equal(await readFile(join(path,'2-说明.txt'),'utf8'),'内容')
    const resumed=createOwnerSession(options)
    t.after(()=>resumed.dispose())
    if(creating)assert.deepEqual(await resumed.create(first),result)
    else {
      resumed.loaded.add(id)
      await assert.rejects(resumed.action(id,send),{statusCode:409})
    }
    assert.equal(state.sent.length,1)
    assert.equal((await readdir(path)).length,2)
  }
})

test('image-only steer binds to the active turn and survives receipt projection',async t=>{
  const {session,id,state,send}=await fixture(t)
  session.loaded.add(id)
  state.status='inProgress'
  session.event('turn/started',{threadId:id,turn:{id:state.head}})
  const result=await session.action(id,{...send,action:'steer',turnId:state.head,files:[picture]})
  assert.equal(result.turnId,state.head)
  assert.equal(state.sent[0].expectedTurnId,state.head)
  assert.deepEqual(state.sent[0].input.map(part=>part.type),['localImage'])
  state.items=[{type:'userMessage',id:'item',clientId:send.clientId,
    content:[{type:'localImage',path:join(uploadsRoot,id,send.clientId,'1-tiny.png')}]}]
  assert.deepEqual((await session.detail(id)).turns[0].items,
    [{id:'item',kind:'user',clientId:send.clientId,text:'',files:['tiny.png']}])
  state.items[0].content=[{type:'image',url:'data:image/png;base64,AA=='}]
  assert.deepEqual((await session.detail(id)).turns[0].items[0].files,['图片'])
})

test('stale account, turn or remote identity blocks dispatch and clears staged files',async t=>{
  for(const change of ['account','head','identity']){
    const {session,id,state,send,path}=await fixture(t)
    session.loaded.add(id)
    state.afterSave=()=>{
      if(change==='head')state.head=randomUUID()
      if(change==='account')state.account={...state.account,userId:'other'}
    }
    await assert.rejects(session.action(id,send,async()=>{if(change==='identity')throw Error('stale')}))
    assert.equal(state.sent.length,0)
    await assert.rejects(stat(path),{code:'ENOENT'})
  }
})

test('explicit refusal discards, lost response retains uploads and blocks a second dispatch',async t=>{
  for(const creating of [true,false]){
    for(const uncertain of [true,false]){
      const {session,id,state,send,first,path}=await fixture(t)
      state.failure=Object.assign(Error('mock'),uncertain?{dispatched:true}:{rpcCode:-32602})
      if(creating){
        const result=await session.create(first)
        assert.equal(result.state,uncertain?'unknown':'rejected')
        await session.create(first)
      }else{
        session.loaded.add(id)
        await assert.rejects(session.action(id,send),{statusCode:409})
        await assert.rejects(session.action(id,send),{statusCode:409})
      }
      assert.equal(state.sent.length,1)
      if(uncertain)assert.equal((await readdir(path)).length,2)
      else await assert.rejects(stat(path),{code:'ENOENT'})
    }
  }
})

test('known failures before dispatch clear files, even when a durable receipt already exists',async t=>{
  const {session,id,send,state,path}=await fixture(t)
  session.loaded.add(id)
  await assert.rejects(session.action(id,{...send,files:[new File(['not png'],'bad.png')]}),{statusCode:415})
  await assert.rejects(stat(path),{code:'ENOENT'})
  await session.action(id,{...send,files:undefined,text:'plain'})
  session.event('turn/completed',{threadId:id,turn:{id:session.active.get(id),status:'completed'}})
  await assert.rejects(session.action(id,send),{statusCode:409,uncertain:true})
  await assert.rejects(stat(path),{code:'ENOENT'})
  assert.equal(state.sent.length,1)
})

test('owner multipart requires one JSON payload, trusted route and file parts',async t=>{
  const calls=[]
  const server=mobileServer({}, {windows:true,owner:{async request(path,body,ctx){
    calls.push({path,body,ctx})
    if(body.text==='unknown')throw Object.assign(Error(),{uncertain:true,statusCode:409,publicMessage:'待核对'})
    if(body.text==='rejected')throw Object.assign(Error(),{statusCode:409,publicMessage:'未发送'})
    return {state:'accepted'}
  }}})
  const origin='http://127.0.0.1:12345'
  const id=randomUUID(),path='/threads/'+id
  const data={clientId:randomUUID(),action:'send',text:'',expectedTurnId:null}
  function form(payload=data){
    const body=new FormData()
    body.append('payload',JSON.stringify(payload))
    body.append('files',picture)
    body.append('files',document)
    return body
  }
  async function post(body,route=path,headers={}){
    const request=new Request(origin+'/api/owner'+route,{method:'POST',body,
      headers:{origin,'x-mobile-request':'1','x-owner-generation':'gen',...headers}})
    const req=Object.assign(Readable.from([Buffer.from(await request.arrayBuffer())]),{
      url:'/api/owner'+route,method:'POST',socket:{remoteAddress:'127.0.0.1',localPort:12345},
      headers:{host:'127.0.0.1:12345',...Object.fromEntries(request.headers)}
    })
    return new Promise(resolve=>{
      server.emit('request',req,{
        setHeader(){},
        writeHead(status){this.status=status},
        end(body){resolve(new Response(body,{status:this.status}))}
      })
    })
  }
  assert.equal((await post(form())).status,200)
  assert.deepEqual(calls[0].body.files.map(file=>file.name),['tiny.png','说明.txt'])
  assert.equal(calls[0].ctx.generation,'gen')
  assert.equal((await post(form({clientId:randomUUID(),text:'',projectKey:'x'}),'/threads')).status,200)
  assert.equal((await post(form(),path,{origin:'http://invalid'})).status,403)
  assert.equal((await post(form(),'/projects')).status,403)
  for(const payload of [{...data,files:[]},{...data,path:'/tmp/secret'},{...data,action:'pin'}]){
    const response=await post(form(payload))
    assert.equal(response.status,400)
    assert.equal((await response.json()).state,'rejected')
  }
  for(const key of ['payload','files','extra']){
    const body=form()
    body.append(key,'extra')
    assert.equal((await post(body)).status,400)
  }
  const many=form()
  for(let n=0;n<5;n++)many.append('files',document)
  assert.equal((await post(many)).status,413)
  assert.equal((await post(JSON.stringify({...data,files:[]}),path,{'content-type':'application/json'})).status,400)
  assert.equal(calls.length,2)
  assert.equal((await post(JSON.stringify({...data,text:'原始消息'}),path,{'content-type':'application/json'})).status,200)
  assert.equal(calls[2].body.text,'原始消息')
  assert.equal((await post(form({...data,review:true}))).status,200)
  assert.equal(calls.at(-1).body.review,true)
  assert.equal((await post(form({clientId:randomUUID(),text:'',projectKey:'x',review:true}),'/threads')).status,200)
  assert.equal(calls.at(-1).body.review,true)
  assert.equal((await post(form({...data,review:'true'}))).status,400)
  assert.equal((await post(form({...data,action:'steer',review:true}))).status,400)
  const unknown=await post(form({...data,action:'steer',turnId:randomUUID(),text:'unknown'}))
  assert.equal(unknown.status,409)
  assert.deepEqual(await unknown.json(),{message:'待核对'})
  const rejected=await post(form({...data,text:'rejected'}))
  assert.equal(rejected.status,409)
  assert.deepEqual(await rejected.json(),{state:'rejected',message:'未发送'})
  for(const action of ['send','steer']){
    const textPost=text=>post(JSON.stringify({...data,action,text}),path,{'content-type':'application/json'})
    assert.deepEqual(await (await textPost('rejected')).json(),{state:'rejected',message:'未发送'})
    assert.deepEqual(await (await textPost('unknown')).json(),{message:'待核对'})
  }
})

test('owner mode rechecks remote principal after saving and rejects a stale generation before saving',async t=>{
  const {id,state,send,path,options}=await fixture(t)
  let valid=true
  const ctx={principal:{key:'owner',recheck:async()=>valid},setTicket(token){this.token=token}}
  const owner=createOwnerMode({
    host:{...options.host,writersReleased:async()=>true,inspect:async()=>({running:false,executable:'mock'})},
    makeClient:()=>({...options.client,start:async()=>{}}),
    makeSession:()=>{
      const session=createOwnerSession(options)
      t.after(()=>session.dispose())
      session.loaded.add(id)
      return session
    },
    verify:options.verify
  })
  const status=async()=>(await owner.request('/status',undefined,ctx)).generation
  await owner.request('/claim',{generation:await status()},ctx)
  await owner.request('/take',{generation:await status()},ctx)
  const route='/threads/'+id
  state.afterSave=()=>{valid=false}
  await assert.rejects(owner.request(route,send,{...ctx,generation:'stale'}),{statusCode:409})
  await assert.rejects(owner.request(route,send,{...ctx,generation:await status()}),{statusCode:403})
  assert.equal(state.sent.length,0)
  await assert.rejects(stat(path),{code:'ENOENT'})
  valid=true
  const shared={principal:ctx.principal,generation:await status()}
  await assert.rejects(owner.request(route,send,shared),{statusCode:403})
  assert.equal(state.sent.length,0)
  await assert.rejects(stat(path),{code:'ENOENT'})
  valid=true
  state.afterSave=undefined
  assert.equal((await owner.request(route,send,shared)).state,'accepted')
  assert.equal(state.sent.length,1)
})

test('owner upload previews are bound to a visible user message, session, account and thread',async t=>{
  // Preview validation uses the installation's default upload root. Never write to a live checkout.
  const base=await realpath(process.platform==='win32'?homedir():tmpdir())
  const root=await mkdtemp(join(base,'tailagent-upload-preview-'))
  let upload
  t.after(async()=>{
    try{await upload?.discard()}
    finally{await rm(root,{recursive:true,force:true})}
  })
  await cp(new URL('../src/',import.meta.url),join(root,'src'),{recursive:true})
  await symlink(fileURLToPath(new URL('../node_modules',import.meta.url)),join(root,'node_modules'),'junction')
  const load=name=>import(pathToFileURL(join(root,'src',name+'.mjs')).href)
  const {createOwnerSession}=await load('owner-session')
  const {createUploadStore}=await load('uploads')
  const {uploadsRoot,withFiles}=await load('attachment-text')
  assert.equal(uploadsRoot,join(root,'.local','uploads'))
  const {id,state,session,send,options}=await fixture(t,createOwnerSession)
  const patch='@@ -1 +1 @@\n-old\n+new\n'
  upload=await createUploadStore().save(id,send.clientId,[picture,document,new File([patch],'a.PATCH'),
    new File(['binary\0'],'b.diff')])
  const docItem={type:'userMessage',id:'patch',clientId:send.clientId,content:[
    {type:'text',text:withFiles('',upload.attachments.slice(1))}]}
  state.items=[docItem]
  const projected=(await session.detail(id,true,true)).turns[0].items[0]
  assert.deepEqual(Object.keys(projected.diffPreviews),['1','2'])
  assert.equal(JSON.stringify(projected).includes('uploads'),false)
  assert.equal((await session.detail(id,true,false)).turns[0].items[0].diffPreviews,undefined)
  const token=projected.diffPreviews[1]
  assert.deepEqual(await session.image(id,token),{mime:'text/plain; charset=utf-8',bytes:Buffer.from(patch)})
  const {createGateway}=await load('gateway')
  const {createSharedWorkspace}=await load('shared-workspace')
  const gateway=createGateway({transport:{close(){},async request(method){
    if(method==='thread/list')return {data:[{id,ephemeral:false,source:'vscode',archived:false}],nextCursor:null}
    if(method==='thread/turns/list')return {data:[{id:state.head,status:'completed',items:state.items}],nextCursor:null}
    if(method==='thread/items/read')return {data:[{turnId:state.head,item:state.items[0]}]}
    throw Error(method)
  }}})
  t.after(()=>gateway.close())
  const workspace=createSharedWorkspace({gateway:{...gateway,shared:{
    available:async()=>true,identity:async()=>state.account,pageReplies:async()=>[]
  }},records:root})
  const get=route=>workspace(route,undefined,{method:'GET',generation})
  const {generation}=await workspace('/status',undefined,{method:'GET'})
  const route='/threads/'+id
  const sharedToken=(await get(route)).turns[0].items[0].diffPreviews[1]
  const preview=route+'/images/'+sharedToken+'?generation='+generation
  assert.deepEqual(await get(preview),{mime:'text/plain; charset=utf-8',bytes:Buffer.from(patch)})
  await assert.rejects(gateway.image(id,sharedToken),{statusCode:404})
  await assert.rejects(gateway.image(id,sharedToken,{currentOnly:true,generation:'other'}),{statusCode:404})
  await assert.rejects(get(preview+'stale'),{statusCode:409})
  await assert.rejects(session.image(id,projected.diffPreviews[2]),{statusCode:404})
  state.items=[{...docItem,restricted:true}]
  await assert.rejects(get(preview),{statusCode:404})
  await assert.rejects(session.image(id,token),{statusCode:404})
  state.items=[{...docItem,clientId:randomUUID()}]
  await assert.rejects(session.image(id,token),{statusCode:404})
  const path=upload.attachments[0].path
  const item={type:'userMessage',id:'picture',clientId:send.clientId,content:[
    {type:'localImage',path},{type:'localImage',path:join(uploadsRoot,id,randomUUID(),'1-tiny.png')},
    {type:'image',url:'data:image/png;base64,AAAA'}]}
  state.items=[item]
  const detail=async()=> (await session.detail(id,true,true)).turns[0].items[0]
  const entry=await detail()
  const key=entry.uploadPreviews[0]
  assert.match(key,/^[\w-]{32}$/)
  assert.deepEqual(Object.keys(entry.uploadPreviews),['0'])
  assert.equal((await detail()).uploadPreviews[0],key)
  assert.equal(JSON.stringify(entry).includes(uploadsRoot),false)
  assert.equal((await session.detail(id,true,false)).turns[0].items[0].uploadPreviews,undefined)
  const before=state.historyCalls
  const [image]=await Promise.all(Array.from({length:6},()=>session.image(id,key)))
  assert.equal(state.historyCalls,before+1)
  await assert.rejects(session.image(id,key,()=>true),{statusCode:409})
  assert.equal(state.historyCalls,before+1)
  assert.equal(image.mime,'image/png')
  assert.deepEqual(image.bytes,Buffer.from(await picture.arrayBuffer()))
  await assert.rejects(session.image(id,'z'.repeat(32)),{statusCode:404})
  await assert.rejects(session.image(randomUUID(),key),{statusCode:404})
  const other=createOwnerSession(options)
  t.after(()=>other.dispose())
  await assert.rejects(other.image(id,key),{statusCode:404})
  state.items=[{...item,content:[{type:'text',text:'safe'}]},{...item,moderation:{display:{mode:'hide'}}}]
  assert.equal((await detail()).uploadPreviews,undefined)
  await assert.rejects(session.image(id,key),{statusCode:404})
  state.items=[]
  await assert.rejects(session.image(id,key),{statusCode:404})
  state.items=[item]
  state.account={}
  await assert.rejects(session.image(id,key),/账号/)
})

async function previewDirectory(t,id){
  const root=localPath('previews')
  await mkdir(root,{recursive:true,mode:0o700})
  assert.equal(await realpath(root),root)
  const directory=join(root,id.toLowerCase())
  await mkdir(directory,{mode:0o700})
  t.after(()=>rm(directory,{recursive:true,force:true}))
  return directory
}

test('owner previews resolve direct images and exact exported Markdown paths only',async t=>{
  const {id,state,session}=await fixture(t)
  const directory=await previewDirectory(t,id)
  const sibling=await previewDirectory(t,randomUUID())
  const bytes=Buffer.from(await picture.arrayBuffer())
  const direct=join(directory,'tiny.png')
  const other=join(sibling,'tiny.png')
  const source=join(tmpdir(),'旧 图.PNG')
  const hash=createHash('sha256').update(source,'utf8').digest('hex')
  await writeFile(direct,bytes)
  await writeFile(other,bytes)
  await writeFile(join(directory,hash+'.png'),bytes)
  state.items=[
    {type:'agentMessage',id:'progress',phase:'commentary',text:'![](<'+direct+'>)'},
    {type:'agentMessage',id:'answer',phase:'final_answer',text:[
      '[标题](<'+source+'>)',
      '[同名](<'+other+'>)',
      '[其他目录](<'+join(directory,'nested','旧 图.PNG')+'>)',
      '[缺失](<'+join(directory,'missing.png')+'>)'
    ].join('\n')}
  ]
  const detail=async(shared,enabled)=>(await session.detail(id,shared,enabled)).turns[0].items
  for(const flags of [[true,false],[false,true],[false,false]]){
    for(const entry of await detail(...flags))assert.equal(entry.assistantPreviews,undefined)
  }
  const entries=await detail(true,true)
  assert.deepEqual(entries.map(entry=>entry.kind),['progress','answer'])
  for(const [index,path,name] of [[0,direct,'tiny.png'],[1,source,'旧 图.PNG']]){
    const previews=entries[index].assistantPreviews
    const {token}=previews[0]
    assert.match(token,/^[\w-]{32}$/)
    assert.deepEqual(previews,[{name,source:path,token}])
    assert.deepEqual(await session.image(id,token),{mime:'image/png',bytes})
  }
  state.items[1].text='[标题]('+source.replaceAll(' ','%20')+')'
  assert.equal((await detail(true,true))[1].assistantPreviews[0].source,source)
  await rm(join(directory,hash+'.png'))
  await assert.rejects(session.image(id,entries[1].assistantPreviews[0].token),{statusCode:404})
  assert.equal((await detail(true,true))[1].assistantPreviews,undefined)
})

test('assistant preview tokens require current visible membership and owner identity',async t=>{
  const {id,state,session,options}=await fixture(t)
  const directory=await previewDirectory(t,id)
  const path=join(directory,'tiny.png')
  await writeFile(path,Buffer.from(await picture.arrayBuffer()))
  const item={type:'agentMessage',id:'answer',phase:'final_answer',text:'[图](<'+path+'>)'}
  state.items=[item]
  const detail=async()=>(await session.detail(id,true,true)).turns[0].items
  const {token}=(await detail())[0].assistantPreviews[0]
  await assert.rejects(session.image(id,'z'.repeat(32)),{statusCode:404})
  await assert.rejects(session.image(randomUUID(),token),{statusCode:404})
  const other=createOwnerSession(options)
  t.after(()=>other.dispose())
  await assert.rejects(other.image(id,token),{statusCode:404})
  for(const items of [
    [{...item,text:'removed'}],
    [{...item,moderation:{display:{mode:'hide'}}}],
    [item,{...item,text:'duplicate'}],
    [{type:'userMessage',id:item.id,content:[{type:'text',text:item.text}]}]
  ]){
    state.items=items
    for(const entry of await detail())assert.equal(entry.assistantPreviews,undefined)
    await assert.rejects(session.image(id,token),{statusCode:404})
  }
  state.items=[item]
  state.account={...state.account,userId:'other'}
  await assert.rejects(detail(),/账号/)
  await assert.rejects(session.image(id,token),/账号/)
})

test('assistant previews reject non-images and links to another directory',async t=>{
  const {id,state,session}=await fixture(t)
  const directory=await previewDirectory(t,id)
  const sibling=await previewDirectory(t,randomUUID())
  const bytes=Buffer.from(await picture.arrayBuffer())
  const path=join(directory,'tiny.png')
  const target=join(sibling,'tiny.png')
  await writeFile(target,bytes)
  await writeFile(path,bytes)
  await writeFile(join(directory,'fake.png'),'not an image')
  await writeFile(join(directory,'image.txt'),bytes)
  state.items=[{type:'agentMessage',id:'answer',phase:'final_answer',
    text:['tiny.png','fake.png','image.txt'].map(name=>'[图](<'+join(directory,name)+'>)').join('\n')}]
  const previews=async()=>(await session.detail(id,true,true)).turns[0].items[0].assistantPreviews
  // Membership is checked during projection. Bytes are checked on GET.
  const [preview,fake]=await previews()
  assert.equal(preview.source,path)
  assert.equal(fake.source,join(directory,'fake.png'))
  assert.equal((await previews()).length,2)
  await assert.rejects(session.image(id,fake.token),{statusCode:404})
  await rm(fake.source)
  await assert.rejects(readLocalImage({threadId:id,path,projectRoot:installRoot}))
  await assert.rejects(readLocalImage({threadId:id,path:target,assistant:true}))
  await writeFile(path,Buffer.alloc(8*1024*1024+1))
  assert.equal(await previews(),undefined)
  await assert.rejects(session.image(id,preview.token),{statusCode:404})
  await rm(path)
  await link(target,path)
  assert.equal(await previews(),undefined)
  await assert.rejects(session.image(id,preview.token),{statusCode:404})
  await rm(path)
  try{await symlink(target,path,'file')}
  catch(error){
    if(process.platform!=='win32'||error.code!=='EPERM')throw error
    t.diagnostic('Windows denied symlink creation')
    return
  }
  assert.equal(await previews(),undefined)
  await assert.rejects(session.image(id,preview.token),{statusCode:404})
})
