import test from 'node:test'
import assert from 'node:assert/strict'
import {createOwnerMode,readHistoryPolicy} from '../src/owner-mode.mjs'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

function fixture(platform='win32',currentAccountOnly,platforms){
  const f={running:true,reopened:0,quitRequests:0,events:[],account:{userId:'a',accountId:'b',sessionId:'c'}}
  const desktop={local:true},phone={local:false,principal:{key:'owner',recheck:async()=>true},setTicket(v){this.token=v}}
  const owner=createOwnerMode({
    currentAccountOnly,
    host:{platform,inspect:async()=>({running:f.running,executable:'fake'}),writersReleased:async()=>true,
      requestQuit:async()=>{f.events.push('quit');f.quitRequests++;f.running=false;return {requested:true}},owners:async()=>[],reopen:async()=>{f.reopened++}},
    gateway:{checkHandoff(){if(f.pending)throw Error('pending')},ownerIdentity:async()=>f.account},
    verify:async()=>f.account,
    makeClient:opts=>f.client={alive:true,start:async()=>{},async close(){this.alive=false;opts.onExit()}},
    platforms:platforms??{busy:()=>false,close:async()=>{},request:async(path,data,principal)=>({principal})},
    makeSession:({currentAccountOnly})=>({currentAccountOnly,loaded:new Set(),active:new Map(),get activityRevision(){return f.revision},
      image:(id,key)=>f.image(id,key),markRead:async(id,key)=>f.markRead(id,key),list:async()=>['ok'],dispose(){},
      action:async(...args)=>f.action(...args),listen:async(...args)=>f.listen(...args),
      canRelease:async()=>{if(f.active)throw Error('active')}})
  })
  const status=(ctx=phone)=>owner.request('/status',undefined,ctx)
  const post=async(path,body={},ctx=phone)=>owner.request(path,{generation:(await status(ctx)).generation,...body},ctx)
  const claim=async()=>post('/claim')
  return Object.assign(f,{owner,status,post,claim,desktop,phone})
}

test('a platform shutdown timeout leaves Codex available for a maintenance retry',async()=>{
  let attempts=0
  const f=fixture('win32',undefined,{busy:()=>false,async close(){
    if(++attempts===1)throw Error('platform timeout')
  }})
  await assert.rejects(f.owner.close({maintenance:true}),e=>!e.cleanupFailed&&e.message==='platform timeout')
  assert.equal((await f.status()).mode,'desktop')
  await f.owner.close({maintenance:true})
  assert.equal(attempts,2)
})

test('history defaults to all accounts and invalid settings fall back to current account',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'history-config-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'web-history.json')
  assert.equal(await readHistoryPolicy(file),false)
  for(const value of [true,false]){
    await writeFile(file,'\uFEFF'+JSON.stringify({currentAccountOnly:value}))
    assert.equal(await readHistoryPolicy(file),value)
  }
  for(const invalid of ['{','{"currentAccountOnly":"false"}']){
    await writeFile(file,invalid)
    assert.equal(await readHistoryPolicy(file),true)
  }
})

for(const [platform,policy] of [['darwin',undefined],['win32',true]])
test(platform+' uses host history policy across takeovers regardless of browser options',async t=>{
  const f=fixture(platform,policy)
  t.after(()=>f.owner.close())
  f.running=false
  for(const option of [{currentAccountOnly:!policy},{}]){
    if(!(await f.status()).paired)await f.claim()
    await f.post('/take',{automatic:true,...option})
    for(let n=0;n<30&&(await f.status()).mode==='waiting';n++)await new Promise(r=>setTimeout(r,5))
    const status=await f.status()
    assert.equal(status.mode,'phone')
    assert.equal(status.currentAccountOnly,policy??false)
    await f.post('/release')
  }
})

test('a claim requires a verified identity and a current generation and can be revoked',async()=>{
  const f=fixture()
  await assert.rejects(f.post('/claim',{},{}),{statusCode:403})
  const {generation}=await f.status()
  await f.claim()
  await assert.rejects(f.post('/claim',{generation}),{statusCode:409})
  assert.equal((await f.status()).paired,true)
  assert.equal((await f.status()).claimed,true)
  await assert.rejects(f.post('/unpair',{},{token:f.phone.token}),{statusCode:403})
  await f.post('/unpair',{},f.desktop)
  assert.equal((await f.status()).paired,false)
  assert.equal((await f.status()).claimed,false)
  await assert.rejects(f.post('/take'),{statusCode:403})
})

for(const platform of ['win32','darwin'])test(platform+' handoff blocks old writers and rejects old generations',async()=>{
  const f=fixture(platform)
  await f.claim()
  const release=f.owner.legacy({method:'POST'})
  await assert.rejects(f.post('/take'),{statusCode:409})
  release()
  f.pending=true
  await assert.rejects(f.post('/take'),/pending/)
  assert.equal(f.owner.mode,'desktop')
  f.pending=false
  await f.post('/take')
  assert.equal(f.owner.mode,'waiting')
  assert.throws(()=>f.owner.legacy({method:'POST'}))
  const previous=(await f.status()).generation
  f.running=false
  await f.post('/take')
  assert.equal(f.owner.mode,'phone')
  assert.throws(()=>f.owner.legacy({method:'GET',url:'/api/threads'}))
  await assert.rejects(f.owner.request('/threads',undefined,{...f.phone,generation:previous}),{statusCode:409})
  await assert.rejects(f.owner.request('/threads',undefined,f.desktop),{statusCode:409})
  await assert.rejects(f.owner.request('/threads',undefined,{generation:(await f.status()).generation}),{statusCode:403})
  assert.deepEqual(await f.owner.request('/threads',undefined,{...f.phone,generation:(await f.status()).generation}),['ok'])
  f.active=true
  await assert.rejects(f.post('/release',{reopen:true}),/active/)
  assert.equal(f.client.alive,true)
  f.active=false
  await f.post('/release',{reopen:true})
  assert.equal(f.reopened,1)
  assert.equal(f.client.alive,false)
  assert.equal(f.owner.mode,'desktop')
  f.account={...f.account,userId:'other'}
  await assert.rejects(f.post('/take'),/账号/)
  assert.equal(f.client.alive,false)
  await f.claim()
  await f.post('/take')
  assert.equal(f.owner.mode,'phone')
  await f.post('/release',{},f.desktop)
  assert.equal(f.reopened,2)
})

test('automatic takeover requests a normal Desktop exit before starting Web ownership',async()=>{
  const f={running:true,reopened:0,quitRequests:0,events:[],account:{userId:'a',accountId:'b',sessionId:'c'}}
  f.phone={local:false,principal:{key:'owner',recheck:async()=>{f.events.push('identity');return true}},setTicket(v){this.token=v}}
  // Stub the idle evidence boundary; this test covers transition ordering only.
  f.owner = createOwnerMode({
    host:{platform:'darwin',inspect:async()=>({running:f.running,instance:'desktop',executable:'fake'}),writersReleased:async()=>true,
      requestQuit:async()=>{f.events.push('quit');f.quitRequests++;f.running=false;return {requested:true}},owners:async()=>[],reopen:async()=>{f.reopened++}},
    gateway:{checkHandoff(){f.events.push('ready');},ownerIdentity:async()=>f.account},verify:async()=>f.account,
    handoff:{idle:async()=>{f.events.push('idle');return {idle:true}},wait:async()=>{}},
    makeClient:opts=>f.client={alive:true,start:async()=>{f.events.push('client-start')},async close(){this.alive=false;opts.onExit?.()}},
    makeSession:()=>({loaded:new Set(),active:new Map(),list:async()=>['ok'],dispose(){},canRelease:async()=>{}}),
    platforms:{busy:()=>false,close:async()=>{},request:async()=>({})}
  })
  const status=()=>f.owner.request('/status',undefined,f.phone)
  const post=async(path,body={})=>f.owner.request(path,{generation:(await status()).generation,...body},f.phone)
  await post('/claim')
  await post('/take',{automatic:true})
  for(let n=0;n<100&&(await status()).mode!=='phone';n++)await new Promise(r=>setTimeout(r,5))
  assert.equal(f.quitRequests,1,JSON.stringify({status:await status(),events:f.events}))
  assert.equal((await status()).mode,'phone')
  assert.equal(f.client.alive,true)
  await f.owner.close()
})

test('direct browsers share a phone workspace and a single writer, without acquiring a ticket',async()=>{
  const f=fixture()
  f.running=false
  let valid=true
  const principal={key:'owner',recheck:async()=>valid}
  const remote={principal}
  f.phone.principal=principal
  await f.post('/claim')
  assert.equal((await f.status(remote)).workspace,false)
  await assert.rejects(f.post('/take',{},remote),{statusCode:403})
  await f.post('/take')
  const {generation,scope}=await f.status()
  const request=(ctx,path,data)=>f.owner.request(path,data,{...ctx,generation})
  const route='/threads/00000000-0000-4000-8000-000000000000'
  for(const ctx of [f.desktop,remote]){
    const status=await f.status(ctx)
    assert.equal(status.workspace,true)
    assert.equal(status.paired,false)
    assert.equal(status.scope,scope)
    assert.equal(status.platforms,true)
    assert.deepEqual(await request(ctx,'/threads'),['ok'])
    assert.equal((await request(ctx,'/platforms')).principal,ctx.local?'local':'owner')
    assert.throws(()=>f.owner.grantDevice({...ctx,generation},'control',()=>true),{statusCode:403})
    await assert.rejects(f.post('/claim',{},ctx),{statusCode:403})
  }
  const {promise,resolve}=Promise.withResolvers()
  const entered=Promise.withResolvers()
  f.action=async()=>{entered.resolve();await promise}
  const write=request(remote,route,{action:'send'})
  await entered.promise
  try{
    await assert.rejects(request(f.desktop,route,{action:'send'}),{statusCode:409,uncertain:true})
    await assert.rejects(f.post('/release',{},f.desktop),{statusCode:409})
  }finally{resolve()}
  await write
  let revalidate
  f.listen=async(id,stream,check)=>{revalidate=check}
  await request({...remote,stream:{}},route+'/live')
  await revalidate()
  valid=false
  await assert.rejects(revalidate(),{statusCode:403})
  for(const ctx of [remote,{principal:{...principal,key:'other'},token:f.phone.token},{local:false}]){
    const status=await f.status(ctx)
    assert.equal(status.workspace,false)
    assert.equal(status.scope,undefined)
    assert.equal(status.platforms,false)
    await assert.rejects(request(ctx,'/threads'),{statusCode:403})
    await assert.rejects(request(ctx,'/platforms'),{statusCode:403})
  }
  valid=true
  await f.post('/release',{},f.desktop)
  assert.equal((await f.status(remote)).workspace,false)
  await f.post('/take')
  await assert.rejects(request(remote,route,{action:'send'}),{statusCode:409})
  await assert.rejects(request(f.desktop,'/platforms'),{statusCode:409})
  await assert.rejects(revalidate(),{statusCode:409})
})

test('a delegated browser cannot use direct workspace access after revocation',async()=>{
  const f=fixture()
  f.running=false
  const principal={key:'owner',recheck:async()=>true}
  f.phone.principal=principal
  await f.post('/claim')
  await f.post('/take')
  const {generation}=await f.status()
  let valid=true
  const handle=f.owner.grantDevice({...f.phone,generation},'control',()=>valid)
  const peer={principal,generation,stream:{}}
  const status=await handle('/status',undefined,peer)
  assert.equal(status.delegated,true)
  assert.equal(status.canChooseAccess,false)
  assert.equal((await f.status()).canChooseAccess,true)
  await assert.rejects(handle('/threads',{accessMode:'full'},peer),{statusCode:403})
  await assert.rejects(handle('/threads/00000000-0000-4000-8000-000000000000',
    {action:'answer',accept:true,forSession:true},peer),{statusCode:403})
  assert.equal(status.workspace,false)
  assert.equal(status.paired,false)
  let revalidate
  f.listen=async(id,stream,check)=>{revalidate=check}
  await handle('/threads/00000000-0000-4000-8000-000000000000/live',undefined,peer)
  await revalidate()
  valid=false
  await assert.rejects(revalidate(),{statusCode:403})
  await assert.rejects(handle('/status',undefined,peer),{statusCode:403})
  await assert.rejects(handle('/threads',undefined,peer),{statusCode:403})
})

test('account change while waiting requires a new claim',async()=>{
  const f=fixture()
  await f.claim()
  await f.post('/take')
  f.running=false
  f.account={...f.account,sessionId:'other'}
  await assert.rejects(f.post('/take'),/账号/)
  assert.equal(f.owner.mode,'waiting')
  await f.post('/cancel')
  await assert.rejects(f.post('/take'),/账号/)
  assert.equal(f.owner.mode,'desktop')
  await f.claim()
  await f.post('/take')
  assert.equal(f.owner.mode,'phone')
})

test('maintenance waits for desktop writes, reservations and phone turns, keeping a busy session usable',async()=>{
  const f=fixture()
  const drain=()=>f.owner.close({maintenance:true})
  const end=f.owner.legacy({method:'POST'})
  await assert.rejects(drain())
  end()
  f.pending=true
  await assert.rejects(drain())
  f.pending=false
  f.running=false
  await f.claim()
  await f.post('/take')
  f.active=true
  await assert.rejects(drain())
  assert.equal(f.client.alive,true)
  assert.equal((await f.status()).mode,'phone')
  f.active=false
  const closing=drain()
  await assert.rejects(f.owner.request('/threads',undefined,{...f.phone,generation:(await f.status()).generation}))
  await closing
  assert.equal(f.client.alive,false)
})

test('a current direct workspace or control grant acknowledges a reply independently of send',async()=>{
  const f=fixture()
  f.running=false
  f.revision=2
  let verified=true
  const principal={key:'owner',recheck:async()=>verified}
  f.phone.principal=principal
  await f.post('/claim')
  await f.post('/take')
  const {generation}=await f.status()
  const id='00000000-0000-4000-8000-000000000000'
  const route='/threads/'+id+'/read'
  const key={turnId:'turn',itemId:'answer'}
  const read=ctx=>f.owner.request(route,key,{generation,...ctx})
  const received=[]
  f.markRead=(thread,reply)=>{received.push([thread,reply]);f.revision++;return {cleared:true}}
  assert.equal((await f.status(f.desktop)).activityRevision,2)
  await assert.rejects(read({}),{statusCode:403})
  await assert.rejects(read({local:true,generation:'old'}),{statusCode:409})
  await assert.rejects(read({principal:{key:'other',recheck:async()=>true}}),{statusCode:403})
  verified=false
  await assert.rejects(read({principal}),{statusCode:403})
  verified=true
  const readOnly=f.owner.grantDevice({...f.phone,generation},'read',()=>true)
  await assert.rejects(readOnly(route,key,{principal,generation}),{statusCode:403})
  assert.deepEqual(received,[])
  assert.deepEqual(await read({principal}),{cleared:true})
  const control=f.owner.grantDevice({...f.phone,generation},'control',()=>true)
  await assert.rejects(control(route,key,{principal,generation:'old'}),{statusCode:409})
  assert.deepEqual(await control(route,key,{principal,generation}),{cleared:true})
  assert.equal((await f.status(f.desktop)).activityRevision,4)
  assert.deepEqual(received,[[id,key],[id,key]])
  await f.post('/release',{},f.desktop)
  await assert.rejects(read(f.desktop))
})

test('uploaded image bytes require direct workspace access before and after reading',async()=>{
  const f=fixture()
  f.running=false
  await f.claim()
  await f.post('/take')
  const {generation}=await f.status()
  const id='00000000-0000-4000-8000-000000000000',key='x'.repeat(32)
  const path='/threads/'+id+'/images/'+key
  const image={bytes:Buffer.from('fake'),mime:'image/png'}
  const read=ctx=>f.owner.request(path,undefined,{...ctx,generation})
  let valid=true,reads=0
  const principal={key:'owner',recheck:async()=>valid}
  const peer={generation,principal}
  f.image=(thread,token)=>{
    assert.equal(thread,id)
    assert.equal(token,key)
    reads++
    return image
  }
  assert.equal(await read(f.desktop),image)
  assert.equal(await read(peer),image)
  await assert.rejects(read({principal:{...principal,key:'foreign'}}),{statusCode:403})
  for(const role of ['read','control']){
    const grant=f.owner.grantDevice({...f.phone,generation},role,()=>true)
    await assert.rejects(grant(path,undefined,peer),{statusCode:403})
  }
  assert.equal(reads,2)
  f.image=()=>{valid=false;return image}
  await assert.rejects(read(peer),{statusCode:403})
})
