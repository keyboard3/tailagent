import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {mkdtemp,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {createOwnerSession} from '../src/owner-session.mjs'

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
      if(state.scratch){
        assert.equal(p.projectId,undefined)
        assert.ok(p.cwd.startsWith(state.scratch+'\\')||p.cwd.startsWith(state.scratch+'/'))
        created.cwd=p.cwd
        created.projectId=null
        return {thread:created}
      }
      assert.deepEqual(p,{cwd,projectId:row.projectId,ephemeral:false,...(state.full?{sandbox:'danger-full-access',approvalPolicy:'never'}:{})})
      if(state.change)state.account={...account,userId:'changed'}
      return {thread:created,...(state.full&&!state.denied?{sandbox:{type:'dangerFullAccess'},approvalPolicy:'never'}:{})}
    }
    if(method==='turn/start'){
      ++state.submissions
      assert.equal(p.threadId,created.id)
      state.sent=p.clientUserMessageId
      if(state.lost)throw Object.assign(Error('reply lost'),{dispatched:true})
      return {turn:{id:turnId}}
    }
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

test('scratch first send requires the same verified desktop as project creation',async t=>{
  for(const allowed of [false,true]){
    const {state,options,body,created}=await fixture(t)
    state.running=true
    state.scratch=join(created.cwd,'scratch')
    options.projectOptions={scratchBase:state.scratch}
    options.host.inspect=async()=>({running:true,instance:'desktop'})
    options.desktopInstance='desktop'
    options.desktopGateway={ownerDesktopCompanion:async()=>allowed}
    const session=createOwnerSession(options)
    const {temporary}=await session.projects()
    const result=await session.create({...body,projectKey:temporary.key})
    assert.equal(result.state,allowed?'accepted':'rejected')
    assert.equal(state.attempts,Number(allowed))
    assert.equal(state.submissions,Number(allowed))
  }
})

test('full access requires explicit direct selection and confirmation before the first turn',async t=>{
  for(const scenario of ['full','denied','delegated']){
    const {session,state,body,created}=await fixture(t)
    state.full=true
    state.denied=scenario==='denied'
    const result=await session.create({...body,accessMode:'full'},undefined,scenario==='delegated')
    assert.equal(result.state,scenario==='full'?'accepted':'rejected')
    assert.equal(state.attempts,scenario==='delegated'?0:1)
    assert.equal(state.submissions,scenario==='full'?1:0)
    assert.equal(session.fullAccess.has(created.id),scenario==='full')
  }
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
