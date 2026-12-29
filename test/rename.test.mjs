import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createGateway } from '../src/gateway.mjs'
import { createOwnerSession } from '../src/owner-session.mjs'
import { createWindowsBrowser } from '../src/windows-browser.mjs'

function fixture() {
  const id = randomUUID()
  const account = {userId:'user',accountId:'account',sessionId:'session'}
  const row = {id,name:'Before',preview:'Preview',source:'vscode',ephemeral:false,
    archived:false,parentThreadId:null,attachedToThreadId:null,section:null,
    path:'C:\\Users\\Tester\\session.jsonl',status:{type:'notLoaded'}}
  const state = {writes:0,visible:true,persist:true,owners:[],lost:false}
  async function dispatch(method,params) {
    assert.equal(method,'thread/name/set')
    assert.deepEqual(params,{threadId:id,name:'After'})
    state.writes++
    if (state.persist) row.name=params.name
    if (state.lost) throw Object.assign(Error('lost reply'),{dispatched:true})
    return {}
  }
  const client = {alive:true,pid:7,close(){},dispatch,
    async request(method,params) {
      if (method==='thread/name/set') return dispatch(method,params)
      if (method==='thread/list') return {data:state.visible?[{...row}]:[],nextCursor:null}
      if (method==='thread/read') return {thread:{...row}}
      if (method==='accountSession/list') return {activeSessionId:account.sessionId,sessions:[{
        sessionId:account.sessionId,userId:account.userId,selectedWorkspaceAccountId:account.accountId,isActive:true
      }]}
      assert.fail('Unexpected RPC '+method)
    }
  }
  return {row,id,account,state,client}
}

test('rename verifies metadata after a lost reply and never replays',async t=>{
  const {client,id,state}=fixture()
  const gateway=createGateway({transport:client,guard:async()=>({ok:true})})
  t.after(()=>gateway.close())
  for (const name of ['bad\nname','  ','x'.repeat(241)]) await assert.rejects(gateway.rename(id,name),{statusCode:400})
  state.visible=false
  await assert.rejects(gateway.rename(id,'After'),{statusCode:404})
  assert.equal(state.writes,0)
  state.visible=true
  state.lost=true
  assert.deepEqual(await gateway.rename(id,' After '),{state:'confirmed',name:'After'})
  assert.equal((await gateway.rename(id,'After')).state,'confirmed')
  assert.equal(state.writes,1)
})

test('owner rejects foreign writers and checks persisted name',async t=>{
  const {client,id,row,account,state}=fixture()
  const session=createOwnerSession({client,account,verify:async()=>account,
    host:{platform:'win32',running:async()=>false,owners:async()=>state.owners},
    lookup:async()=>state.visible?[{...row}]:[]})
  t.after(()=>session.dispose())
  const rename=()=>session.action(id,{action:'rename',name:'After'})
  state.owners=[8]
  await assert.rejects(rename(),{statusCode:409})
  assert.equal(state.writes,0)
  state.owners=[]
  state.persist=false
  assert.equal((await rename()).state,'unknown')
  state.persist=true
  assert.equal((await rename()).state,'confirmed')
  assert.equal((await session.list()).threads[0].title,'After')
})

test('Windows requires current account membership and an unowned thread',async()=>{
  const {client,id,row,account,state}=fixture()
  const desktop={home:'C:\\Users\\Tester',generation:'test'}
  const browser=createWindowsBrowser({read:callback=>callback(client,desktop,async()=>client)}, {
    readIndex:async()=>new Map(state.visible?[[id,{id,path:row.path,source:row.source}]]:[]),
    readHeader:async()=>account,guard:async()=>({ok:true,loaded:state.owners.length!==0})
  })
  const api=browser.forScope((await browser.scope()).scope)
  state.visible=false
  await assert.rejects(api.rename(id,'After'),{statusCode:404})
  state.visible=true
  state.owners=[8]
  await assert.rejects(api.rename(id,'After'),{statusCode:409})
  assert.equal(state.writes,0)
  state.owners=[]
  assert.equal((await api.rename(id,'After')).state,'confirmed')
  assert.equal(state.writes,1)
})

test('shared rename verifies idle native threads and rejects running or unguarded writes',async t=>{
  const {client,id,state,row}=fixture()
  let ok=false
  const gateway=createGateway({transport:client,sharedGuard:async()=>({ok})})
  t.after(()=>gateway.close())
  const verify=async()=>{}
  row.status={type:'idle'}
  await assert.rejects(gateway.rename(id,'After',verify),{statusCode:409})
  ok=true
  row.status={type:'active'}
  await assert.rejects(gateway.rename(id,'After',verify),{statusCode:409})
  assert.equal(state.writes,0)
  row.status={type:'idle'}
  assert.deepEqual(await gateway.rename(id,'After',verify),{state:'confirmed',name:'After'})
  assert.equal(state.writes,1)
})
