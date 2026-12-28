import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {createWindowsBrowser} from '../src/windows-browser.mjs'

const account={userId:'user',accountId:'work',sessionId:'session'}

async function fixture({platform='win32',hostReopen,gateway={},session={},timeoutMs=1000}={}){
  const state={running:false,opened:0}
  const host={
    platform,
    writersReleased:async()=>true,
    inspect:async()=>({running:state.running,instance:state.running?'desktop':null,executable:'official'}),
    owners:async()=>[],
    async reopen(){
      state.opened++
      if(hostReopen)await hostReopen(state)
      else state.running=true
    }
  }
  const ctx={local:true,setTicket(token){this.token=token}}
  const owner=createOwnerMode({
    host,gateway,verify:async()=>account,releaseReadiness:{timeoutMs,intervalMs:1},
    makeClient:()=>({
      alive:true,async start(){},async close(){this.alive=false}
    }),
    makeSession:()=>({
      loaded:new Set(),active:new Map(),list:async()=>({threads:[]}),dispose(){},async canRelease(){},
      ...session
    })
  })
  const status=()=>owner.request('/status',undefined,ctx)
  const transition=async(path,data={})=>owner.request(path,{generation:(await status()).generation,...data},ctx)
  const request=async(path,data)=>owner.request(path,data,{...ctx,generation:(await status()).generation})
  await transition('/claim')
  await transition('/take')
  state.running=true
  return {owner,state,status,transition,request,ctx}
}

test('release waits for the same desktop account and list, then returns the new scope',async()=>{
  let reads=0
  const gateway={async ownerDesktopReady(sameAccount){
    assert.equal(sameAccount(account),true)
    if(++reads===1)throw Error('Desktop connection starting')
    return {ready:true,desktopScope:'scope'}
  }}
  const f=await fixture({gateway})
  const before=(await f.status()).generation
  assert.deepEqual(await f.transition('/release',{reopen:true}),{
    mode:'desktop',ready:true,sameAccount:true,desktopScope:'scope'
  })
  assert.notEqual((await f.status()).generation,before)
  assert.equal(f.state.opened,0)
  assert.equal(reads,2)
})

test('release keeps desktop ownership on timeout or verified account change',async()=>{
  const slow=await fixture({timeoutMs:20,gateway:{
    ownerDesktopReady:()=>new Promise(()=>{})
  }})
  const timedOut=await slow.transition('/release',{reopen:true})
  assert.equal(timedOut.mode,'desktop')
  assert.equal(timedOut.ready,false)
  assert.equal(timedOut.sameAccount,false)
  assert.equal((await slow.status()).changing,false)
  const switched=await fixture({gateway:{async ownerDesktopReady(sameAccount){
    assert.equal(sameAccount({...account,accountId:'other'}),false)
    return {accountChanged:true}
  }}})
  const changed=await switched.transition('/release',{reopen:true})
  assert.equal(changed.mode,'desktop')
  assert.equal(changed.ready,false)
  assert.equal(changed.sameAccount,false)
  assert.match(changed.message,/账号或工作区已变化/)
  assert.equal(changed.desktopScope,undefined)
})

test('failed reopen preserves desktop ownership and does not report readiness',async()=>{
  const f=await fixture({
    timeoutMs:30,
    async hostReopen(){throw new Error('launch unavailable')},
    gateway:{async ownerDesktopReady(){assert.fail('A stopped desktop cannot be ready')}}
  })
  f.state.running=false
  const result=await f.transition('/release',{reopen:true})
  assert.equal(result.mode,'desktop')
  assert.equal(result.ready,false)
  assert.equal(f.state.opened,1)
  assert.equal(f.owner.mode,'desktop')
  assert.doesNotThrow(()=>f.owner.legacy({method:'GET',url:'/api/scope'}))
})

test('release reopens a stopped desktop and waits for the matching account and list',async()=>{
  let reads=0
  const f=await fixture({gateway:{async ownerDesktopReady(sameAccount){
    assert.equal(sameAccount(account),true)
    reads++
    return {ready:true,desktopScope:'scope'}
  }}})
  f.state.running=false
  const result=await f.transition('/release',{reopen:true})
  assert.deepEqual(result,{mode:'desktop',ready:true,sameAccount:true,desktopScope:'scope'})
  assert.equal(f.state.opened,1)
  assert.equal(f.state.running,true)
  assert.equal(reads,1)
})

test('Mac release checks the current installation, account and list without a Windows scope',async()=>{
  let reads=0
  const f=await fixture({platform:'darwin',gateway:{async list(){reads++;return {threads:[]}}}})
  assert.deepEqual(await f.transition('/release',{reopen:true}),{
    mode:'desktop',ready:true,sameAccount:true
  })
  assert.equal(reads,1)
})

test('Windows readiness uses the normal list, including scope confirmation and an empty result',async()=>{
  let accountId=account.accountId,lists=0,changeBeforeConfirmation=false
  const client={async request(method){
    if(method==='accountSession/list')return {activeSessionId:account.sessionId,sessions:[{
      sessionId:account.sessionId,userId:account.userId,isActive:true,selectedWorkspaceAccountId:accountId
    }]}
    if(method==='thread/list'){lists++;return {data:[],nextCursor:null}}
    throw new Error('Unexpected method: '+method)
  }}
  const browser=createWindowsBrowser({
    read:async operation=>operation(client,{home:'C:\\stub',generation:'new'},async()=>{
      if(changeBeforeConfirmation)accountId='other'
      return client
    })
  },{readIndex:async()=>new Map()})
  const {scope}=await browser.scope()
  const expected=value=>value.accountId===account.accountId
  assert.deepEqual(await browser.ownerDesktopReady(expected),{ready:true,desktopScope:scope})
  assert.ok(lists>0)
  const count=lists
  accountId='other'
  assert.deepEqual(await browser.ownerDesktopReady(expected),{accountChanged:true})
  assert.equal(lists,count)
  accountId=account.accountId
  changeBeforeConfirmation=true
  await assert.rejects(browser.ownerDesktopReady(expected),{statusCode:409,scopeChanged:true})
})

test('creation routes require phone ownership, and serialize new submissions against release',async()=>{
  const key=randomUUID()
  let finish
  const pending=new Promise(resolve=>{finish=resolve})
  const f=await fixture({session:{
    projects:async()=>({projects:['p']}),
    create:async data=>{await pending;return {key:data.key}},
    creation:async key=>({key})
  }})
  assert.deepEqual(await f.request('/projects'),{projects:['p']})
  assert.deepEqual(await f.request('/creations/'+key),{key})
  await assert.rejects(f.request('/creations/'+'x'.repeat(36)),{statusCode:404})
  await assert.rejects(f.owner.request('/projects',undefined,{generation:(await f.status()).generation}),{statusCode:403})
  const creating=f.request('/threads',{key})
  try{
    await assert.rejects(f.request('/threads',{key}),{statusCode:409})
    await assert.rejects(f.transition('/release'),{statusCode:409})
  }finally{finish()}
  assert.deepEqual(await creating,{key})
})
