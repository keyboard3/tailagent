import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {createOwnerSession} from '../src/owner-session.mjs'

const revision={repo:'a'.repeat(43),head:'b'.repeat(40),clean:true}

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
      const permissions=state.verification?{sandbox:'read-only',approvalPolicy:'never'}:
        state.full?{sandbox:'danger-full-access',approvalPolicy:'never'}:{}
      assert.deepEqual(p,{cwd,projectId:row.projectId,ephemeral:false,...permissions})
      if(state.change)state.account={...account,userId:'changed'}
      if(state.verification)return {thread:created,...state.verification}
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
    lookup:async()=>state.visible?[row,created]:[row],verify:async()=>state.account,
    async inspectCollaborationRevision(path){
      assert.equal(path,cwd)
      return state.inspectRevision?state.inspectRevision():revision
    }}
  const session=createOwnerSession(options)
  const {projects}=await session.projects()
  assert.equal(projects.length,1)
  assert.ok(!('cwd' in projects[0]))
  const body={clientId:randomUUID(),text:'第一条',projectKey:projects[0].key}
  return {session,state,body,options,created}
}

test('the first message can opt into review without creating an additional turn',async t=>{
  const {session,state,created,body}=await fixture(t)
  assert.equal((await session.projects()).reviewSupported,true)
  const result=await session.create({...body,review:true})
  assert.equal(result.state,'accepted')
  session.event('turn/completed',{threadId:created.id,turn:{id:result.turnId,status:'completed',items:[
    {type:'agentMessage',id:randomUUID(),phase:'final_answer',text:'可以检查了。'}
  ]}})
  const {threads}=await session.list()
  assert.deepEqual(threads.filter(row=>row.reviewPending).map(row=>row.id),[created.id])
  assert.equal(state.submissions,1)
})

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

test('Mac verification accepts only the delegated project and exact request fields',async t=>{
  const {session,state,body}=await fixture(t,'darwin')
  const {projects:[project]}=await session.projects(true)
  const data={...body,projectKey:project.key,verification:revision}
  assert.deepEqual(await session.verification(project.key),revision)
  for(const extra of [{files:[]},{accessMode:'full'},{model:'any',effort:'low'},{sandbox:'read-only'},{review:true},
    {verification:{...revision,extra:true}},{verification:{...revision,head:'invalid'}},{verification:null}]){
    const result=await session.create({...data,...extra,clientId:randomUUID()},undefined,true)
    assert.equal(result.state,'rejected')
  }
  assert.equal((await session.create({...data,projectKey:body.projectKey})).state,'rejected')
  state.inspectRevision=()=>({...revision,clean:false})
  assert.equal((await session.create(data,undefined,true)).state,'rejected')
  assert.equal(state.attempts,0)
  assert.equal(state.submissions,0)
})

test('Mac verification starts only under a confirmed read-only sandbox',async t=>{
  for(const [verification,accepted] of [
    [{sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:'never'},true],
    [{sandbox:{type:'readOnly',networkAccess:true},approvalPolicy:'never'},false],
    [{sandbox:{type:'workspaceWrite'},approvalPolicy:'never'},false],
    [{sandbox:{type:'readOnly'},approvalPolicy:'on-request'},false]
  ]){
    const {session,state,body}=await fixture(t,'darwin')
    const {projects:[project]}=await session.projects(true)
    state.verification=verification
    const result=await session.create({...body,projectKey:project.key,verification:revision},undefined,true)
    assert.equal(result.state,accepted?'accepted':'rejected')
    assert.equal(state.attempts,1)
    assert.equal(state.submissions,Number(accepted))
  }
})

test('the direct owner cannot change a Mac verification thread’s permissions',async t=>{
  const {session,state,body,options,created}=await fixture(t,'darwin')
  const {projects:[project]}=await session.projects(true)
  state.verification={sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:'never'}
  const createdTurn=await session.create({...body,projectKey:project.key,verification:revision},undefined,true)
  assert.equal(createdTurn.state,'accepted')
  session.event('turn/completed',{threadId:created.id,turn:{id:createdTurn.turnId,status:'completed',items:[]}})
  const request=options.client.request.bind(options.client)
  options.client.request=async(method,p)=>{
    if(method==='thread/read')return {thread:created}
    if(method==='thread/queue/list')return {data:[]}
    if(method==='thread/turns/list')return {data:[{id:createdTurn.turnId,status:'completed',items:[]}]}
    if(method==='thread/settings/update')assert.fail('verification policy cannot be updated')
    return request(method,p)
  }
  const {settings}=await session.detail(created.id)
  assert.equal(settings.access,'read-only')
  assert.equal(settings.canChangeAccess,false)
  await assert.rejects(session.action(created.id,{action:'settings',expectedTurnId:createdTurn.turnId,
    version:settings.version,access:'danger-full-access',confirmFull:true}),{statusCode:409})
})

test('Mac verification rejects version drift after reserving the turn and clears the reservation',async t=>{
  const {session,state,body,options,created}=await fixture(t,'darwin')
  const {projects:[project]}=await session.projects(true)
  const pending=join(options.directory,'pending-'+created.id)
  let reserved=false,rechecked=false
  state.verification={sandbox:{type:'readOnly'},approvalPolicy:'never'}
  state.inspectRevision=async()=>{
    if(!reserved)return revision
    assert.equal(await readFile(pending,'utf8'),body.clientId)
    rechecked=true
    return {...revision,head:'c'.repeat(40)}
  }
  const result=await session.create({...body,projectKey:project.key,verification:revision},undefined,true,undefined,stage=>{
    if(stage==='reserve')reserved=true
  })
  assert.equal(result.state,'rejected')
  assert.equal(rechecked,true)
  assert.equal(state.submissions,0)
  assert.deepEqual(await session.creation(body.clientId),{state:'rejected'})
  await assert.rejects(readFile(pending),{code:'ENOENT'})
})

for(const platform of ['win32','darwin'])test(platform+' first send uses a known working directory and cannot be replayed',async t=>{
  const {session,body,state,options,created}=await fixture(t,platform)
  const [first,other]=await Promise.all([session.create(body),session.create(body)])
  assert.equal(first.state,'accepted')
  assert.equal(other.state,'unknown')
  assert.equal(first.threadId,created.id)
  assert.deepEqual(await session.verificationResult(body.clientId),{state:'unconfirmed'})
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
