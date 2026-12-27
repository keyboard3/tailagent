import test from 'node:test'
import assert from 'node:assert/strict'
import {createOwnerMode} from '../src/owner-mode.mjs'

function fixture(platform='win32'){
  const f={now:0,running:true,reopened:0,account:{userId:'a',accountId:'b',sessionId:'c'}}
  const desktop={local:true},phone={local:false,setTicket(v){this.token=v}}
  const owner=createOwnerMode({
    host:{platform,inspect:async()=>({running:f.running,executable:'fake'}),
      requestQuit:async()=>({reason:'wait'}),owners:async()=>[],reopen:async()=>{f.reopened++}},
    gateway:{checkHandoff(){if(f.pending)throw Error('pending')},ownerIdentity:async()=>f.account},
    verify:async()=>f.account,now:()=>f.now,
    makeClient:opts=>f.client={alive:true,start:async()=>{},async close(){this.alive=false;opts.onExit()}},
    makeSession:()=>({loaded:new Set(),active:new Map(),list:async()=>['ok'],dispose(){},
      canRelease:async()=>{if(f.active)throw Error('active')}})
  })
  const status=(ctx=phone)=>owner.request('/status',undefined,ctx)
  const post=async(path,body={},ctx=phone)=>owner.request(path,{generation:(await status(ctx)).generation,...body},ctx)
  const code=async()=>(await post('/code',{},desktop)).code
  const pair=async()=>post('/pair',{code:await code()})
  return Object.assign(f,{owner,status,post,code,pair,desktop,phone})
}

test('only local code generation, expiry, one use and revocation',async()=>{
  const f=fixture()
  await assert.rejects(f.post('/code'),{statusCode:403})
  const expired=await f.code()
  f.now+=300001
  await assert.rejects(f.post('/pair',{code:expired}),{statusCode:403})
  const code=await f.code()
  await f.post('/pair',{code})
  await assert.rejects(f.post('/pair',{code}),{statusCode:403})
  assert.equal((await f.status()).paired,true)
  await f.post('/unpair',{},f.desktop)
  assert.equal((await f.status()).paired,false)
  await assert.rejects(f.post('/take'),{statusCode:403})
})

for(const platform of ['win32','darwin'])test(platform+' handoff blocks old writers and rejects old generations',async()=>{
  const f=fixture(platform)
  await f.pair()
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
  await assert.rejects(f.owner.request('/threads',undefined,f.desktop),{statusCode:403})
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
  await f.pair()
  await f.post('/take')
  assert.equal(f.owner.mode,'phone')
  await f.post('/release',{},f.desktop)
  assert.equal(f.reopened,1)
})

test('account change while waiting requires a new pairing',async()=>{
  const f=fixture()
  await f.pair()
  await f.post('/take')
  f.running=false
  f.account={...f.account,sessionId:'other'}
  await assert.rejects(f.post('/take'),/账号/)
  assert.equal(f.owner.mode,'waiting')
  await f.post('/cancel')
  await assert.rejects(f.post('/take'),/账号/)
  assert.equal(f.owner.mode,'desktop')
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
  await f.pair()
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
