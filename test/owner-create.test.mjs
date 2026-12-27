import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {mkdtemp,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {createOwnerSession} from '../src/owner-session.mjs'
import {ownerControl} from '../src/owner-control.mjs'

async function fixture(t,platform='win32'){
  const cwd=await mkdtemp(join(await realpath(tmpdir()),'owner-first-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const account={userId:'user',sessionId:'s',accountId:'a'}
  const row={id:randomUUID(),cwd,projectId:'project-1',ephemeral:false,source:'vscode',parentThreadId:null}
  const created={...row,id:randomUUID(),status:{type:'idle'},turns:[]}
  const state={attempts:0,submissions:0,visible:true,account,running:false,pids:[7],sent:null}
  const turnId=randomUUID()
  const client={pid:7,alive:true,async request(method,p){
    if(method==='thread/start'){
      ++state.attempts
      if(state.tools)assert.deepEqual(p.dynamicTools,state.tools)
      assert.deepEqual(p,{cwd,projectId:row.projectId,ephemeral:false,...(state.tools?{dynamicTools:state.tools}:{})})
      if(state.change)state.account={...account,userId:'changed'}
      return {thread:created}
    }
    if(method==='turn/start'){
      ++state.submissions
      assert.equal(p.threadId,created.id)
      state.sent=p.clientUserMessageId
      if(state.lost)throw Object.assign(Error('reply lost'),{dispatched:true})
      return {turn:{id:turnId}}
    }
    if(method==='thread/read')return {thread:created}
    if(method==='thread/queue/list')return {data:[]}
    if(method==='thread/turns/list')return {data:state.sent?[{id:turnId,items:[{type:'userMessage',clientId:state.sent}]}]:[]}
    throw Error(method)
  }}
  const options={client,account,legacy:join(cwd,'legacy'),directory:join(cwd,'store'),
    host:{platform,running:async()=>state.running,owners:async()=>state.pids},
    lookup:async()=>state.visible?[row,created]:[row],verify:async()=>state.account}
  const session=createOwnerSession(options)
  const {projects}=await session.projects()
  assert.equal(projects.length,1)
  assert.ok(!('cwd' in projects[0]))
  const body={clientId:randomUUID(),text:'第一条',projectKey:projects[0].key}
  return {session,state,body,options,created}
}

test('computer calls require a direct, current approval and can only run once',async t=>{
  const {body,state,options}=await fixture(t)
  const presses=[]
  const control=ownerControl('win32',{press:async key=>{presses.push(key);return {value:'seven',identity:'one'}}})
  state.tools=control.tools
  const session=createOwnerSession({...options,control})
  t.after(()=>session.dispose())
  const {threadId,turnId}=await session.create({...body,computer:true})
  const params={threadId,turnId,callId:'press',namespace:null,tool:'mobidesk_calculator',arguments:{key:'7'}}
  const request=()=>session.onRequest('item/tool/call',params)
  const response=request()
  const view=await session.detail(threadId)
  assert.equal(view.computer,true)
  assert.match(view.requests[0].detail,/按键 7/)
  const data={action:'answer',requestId:view.requests[0].id,turnId,accept:true}
  await assert.rejects(session.action(threadId,data))
  await assert.rejects(session.action(threadId,data,null,async()=>{throw Error('revoked')}))
  assert.deepEqual(presses,[])
  await session.action(threadId,data,null,async()=>{})
  assert.equal((await response).contentItems[0].text,'seven')
  await assert.rejects(session.action(threadId,data,null,async()=>{}))
  assert.throws(request)
  params.callId='press2'
  const refused=request()
  const next=(await session.detail(threadId)).requests[0]
  await session.action(threadId,{...data,requestId:next.id,accept:false},null,async()=>{})
  assert.equal((await refused).success,false)
  assert.deepEqual(presses,['7'])
  session.event('turn/completed',{threadId,turn:{id:turnId,status:'completed'}})
  assert.throws(request)
})

for(const platform of ['win32','darwin'])test(platform+' first send uses a known working directory and cannot be replayed',async t=>{
  const {session,body,state,options,created}=await fixture(t,platform)
  const [first,other]=await Promise.all([session.create(body),session.create(body)])
  assert.equal(first.state,'accepted')
  assert.equal(other.state,'unknown')
  assert.equal(first.threadId,created.id)
  const resumed=createOwnerSession(options)
  assert.deepEqual(await resumed.create(body),first)
  assert.equal(state.attempts,1)
  assert.equal(state.submissions,1)
})
test('rejects path injection, missing choices, desktop and changed ownership before submitting',async t=>{
  const {session,state,body}=await fixture(t)
  await assert.rejects(session.create({...body,cwd:'/' }))
  assert.equal((await session.create({...body,projectKey:'A'.repeat(43)})).state,'rejected')
  state.running=true
  assert.equal((await session.create({...body,clientId:randomUUID()})).state,'rejected')
  assert.equal(state.attempts,0)
  state.running=false
  state.pids=[7,8]
  assert.equal((await session.create({...body,clientId:randomUUID()})).state,'rejected')
  state.pids=[7]
  state.change=true
  assert.equal((await session.create({...body,clientId:randomUUID()})).state,'rejected')
  assert.equal(state.submissions,0)
})
test('lost first-turn receipt is resolved by client ID, only after the official list confirms ownership',async t=>{
  const {session,state,body,created}=await fixture(t)
  state.lost=true
  const result=await session.create(body)
  assert.equal(result.state,'unknown')
  state.visible=false
  assert.equal((await session.creation(body.clientId)).state,'unknown')
  state.visible=true
  assert.equal((await session.creation(body.clientId)).threadId,created.id)
  assert.equal(state.submissions,1)
  assert.equal(state.attempts,1)
})
test('late indexing does not publish an unconfirmed thread or retry the first turn',async t=>{
  const {session,state,body,created}=await fixture(t)
  state.visible=false
  const p=session.create(body)
  const timer=setTimeout(()=>{state.visible=true},180)
  t.after(()=>clearTimeout(timer))
  const result=await p
  assert.equal(result.threadId,created.id)
  assert.equal(state.submissions,1)
})
