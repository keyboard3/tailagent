import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createBrowserTools} from '../src/browser-tools.mjs'
import {createOwnerMode} from '../src/owner-mode.mjs'

const thread='00000000-0000-4000-8000-000000000000'
const second='00000000-0000-4000-8000-000000000001'
const unknown={state:'unknown',count:0}
function deferred(){
  let resolve
  const promise=new Promise(done=>{resolve=done})
  return {promise,resolve}
}
const server=(name,runtimeStatus,...names)=>({name,runtimeStatus,authStatus:'unsupported',
  tools:Object.fromEntries(names.map(name=>[name,{name,inputSchema:{}}]))})

test('browser inventory reports only connected operation tools from a loaded thread',async()=>{
  const loaded=new Set()
  const calls=[]
  let page={data:[server('playwright','connected','browser_navigate','browser_click','web_search'),
    server('chrome-devtools','connected','navigate_page','click'),server('search','connected','search','click'),
    server('other-browser','notStarted','browser_navigate')],nextCursor:null}
  const check=createBrowserTools({alive:true,async request(...args){calls.push(args);return page}},loaded,async()=>{})
  assert.deepEqual(await check(thread),unknown)
  assert.deepEqual(calls,[])
  loaded.add(thread)
  assert.deepEqual(await check(thread),{state:'available',count:4})
  assert.deepEqual(calls,[['mcpServerStatus/list',{threadId:thread,detail:'toolsAndAuthOnly',limit:16}]])
  page={data:[server('search','connected','web_search','search','click')],nextCursor:null}
  assert.deepEqual(await check(thread),{state:'missing',count:0})
  for(const value of [
    {...page,nextCursor:'next'},
    {data:[server('playwright','notStarted','browser_navigate')]},
    {data:[{...server('playwright','connected','browser_navigate'),authStatus:'notLoggedIn'}]},
    {data:[{...server('playwright','connected','browser_navigate'),toolsError:'private failure'}]},
    {data:[server('playwright',null,'browser_navigate')]},
    {data:Array(17).fill(server('search','connected','search'))},
    {data:[server('search','connected',...Array.from({length:257},(_,i)=>'search_'+i))]}
  ]){
    page=value
    assert.deepEqual(await check(thread),unknown)
  }
  assert.ok(calls.every(([method])=>method==='mcpServerStatus/list'))
})

test('slow or failed inventory is bounded and never retries a running RPC',async()=>{
  const loaded=new Set([thread,second])
  const pending=deferred()
  let calls=0
  const check=createBrowserTools({alive:true,async request(){
    if(++calls===1)return pending.promise
    throw Error('unsupported')
  }},loaded,async()=>{},{timeoutMs:10})
  assert.deepEqual(await Promise.all([check(thread),check(thread)]),[unknown,unknown])
  assert.deepEqual(await check(second),unknown)
  assert.equal(calls,1)
  pending.resolve({data:[server('playwright','connected','browser_click')]})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(await check(second),unknown)
  assert.equal(calls,2)
})

test('unverified or unloaded threads never disclose inventory',async()=>{
  const authorization=deferred()
  const pending=deferred()
  const loaded=new Set([thread])
  let calls=0
  const client={alive:true,async request(){calls++;return pending.promise}}
  const slowAuth=createBrowserTools(client,loaded,()=>authorization.promise,{timeoutMs:10})
  assert.deepEqual(await slowAuth(thread),unknown)
  authorization.resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,0)
  const check=createBrowserTools(client,loaded,async()=>{})
  const result=check(thread)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,1)
  loaded.delete(thread)
  pending.resolve({data:[server('playwright','connected','browser_click')]})
  assert.deepEqual(await result,unknown)
})

test('only direct or control-granted current owner sessions can read browser tool status',async t=>{
  const seen=[]
  const owner=createOwnerMode({
    host:{platform:'darwin',owners:async()=>[],writersReleased:async()=>true,inspect:async()=>({running:false,executable:'test'})},
    makeClient:()=>({alive:true,start:async()=>{},async close(){this.alive=false}}),
    verify:async()=>({userId:'test',accountId:'test',sessionId:'test'}),
    platforms:{busy:()=>false,close:async()=>{}},
    makeSession:()=>({active:new Map(),loaded:new Set([thread]),list:async()=>({threads:[]}),
      browserTools:async id=>{seen.push(id);return {state:'available',count:2}},dispose(){},canRelease:async()=>{}})
  })
  t.after(()=>owner.close())
  const principal={key:'test',recheck:async()=>true}
  const local={local:true,principal,setTicket(token){this.token=token}}
  const status=()=>owner.request('/status',undefined,local)
  await owner.request('/claim',{generation:(await status()).generation},local)
  await owner.request('/take',{generation:(await status()).generation},local)
  local.generation=(await status()).generation
  const peer={principal,generation:local.generation}
  const path='/threads/'+thread+'/browser-tools'
  const control=owner.grantDevice(local,'control',()=>true)
  const read=owner.grantDevice(local,'read',()=>true)
  await assert.rejects(read(path,undefined,peer),{statusCode:403})
  await assert.rejects(control(path,{},peer),{statusCode:403})
  await assert.rejects(control(path,undefined,{...peer,generation:'old'}),{statusCode:409})
  await assert.rejects(owner.request(path,undefined,{}),{statusCode:403})
  assert.deepEqual(seen,[])
  assert.deepEqual(await owner.request(path,undefined,local),{state:'available',count:2})
  assert.deepEqual(await control(path,undefined,peer),{state:'available',count:2})
  assert.deepEqual(seen,[thread,thread])
})
