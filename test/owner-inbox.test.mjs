import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {createOwnerSession} from '../src/owner-session.mjs'
import {macTools} from '../src/collaboration.mjs'

test('shared thread summaries reflect only live Web requests and clear when handled',async t=>{
  const id=randomUUID(),other=randomUUID(),turnId=randomUUID()
  const account={userId:'u',sessionId:'s',accountId:'a'}
  const directory=join(tmpdir(),'relay-inbox-'+randomUUID())
  const cwd=process.cwd()
  const rows=[{id,cwd,status:{type:'active'}},
    {id:other,cwd,status:{type:'active',activeFlags:['waitingOnApproval','waitingOnUserInput']}}]
  const client={alive:true,pid:7,async request(method,p){
    if(method==='thread/read')return {thread:{id:p.threadId,status:{type:'active'}}}
    if(method==='thread/turns/list'||method==='thread/queue/list')return {data:[]}
    assert.fail(method)
  }}
  const options={client,account,verify:async()=>account,lookup:async()=>rows,
    host:{running:async()=>false,owners:async()=>[7]},directory,legacy:join(directory,'legacy')}
  const session=createOwnerSession(options)
  t.after(()=>session.dispose())
  session.loaded.add(id)
  session.event('turn/started',{threadId:id,turn:{id:turnId}})
  const list=()=>session.list()
  const question=()=>session.onRequest('item/tool/requestUserInput',{threadId:id,turnId,
    questions:[{id:'field',question:'private question'}]})
  const approval=()=>session.onRequest('item/commandExecution/requestApproval',{threadId:id,turnId,
    cwd,command:'private command'})
  const respond=async (requestId,fields)=>{
    const result=await session.action(id,{action:'answer',turnId,requestId,...fields})
    assert.deepEqual(result,{state:'accepted'})
  }
  const baseline=await list()
  const row=baseline.threads.find(row=>row.id===id)
  const expectAttention=async (attention,attentionTarget)=>{
    const result=await list()
    assert.deepEqual(result.threads,baseline.threads.map(thread=>thread.id===id&&attention?{...row,attention,attentionTarget}:thread))
    assert.equal(result.activityRevision,baseline.activityRevision)
  }

  assert.equal('attention' in row,false)
  assert.equal('attention' in baseline.threads.find(row=>row.id===other),false)
  assert.throws(()=>session.onRequest('item/tool/requestUserInput',{threadId:id,turnId:'stale'}))
  await expectAttention(undefined)
  assert.deepEqual(session.pushRequests(),[])

  const answer=question()
  const questionId=(await session.detail(id)).requests[0].id
  assert.match(questionId,/^[\da-f-]{36}$/)
  await expectAttention('waitingAnswer',questionId)
  const decision=approval()
  const approvalId=(await session.detail(id)).requests.find(request=>request.kind==='approval').id
  await expectAttention('waitingBoth',questionId)
  assert.deepEqual(session.pushRequests(),[
    {key:questionId,kind:'waitingAnswer'},
    {key:approvalId,kind:'waitingApproval'}
  ])
  const readOnly=(await session.list(true,{canAnswer:false})).threads.find(row=>row.id===id)
  assert.equal(readOnly.attentionAccess,'view')
  assert.equal(readOnly.attentionTarget,undefined)
  session.fullAccess.add(id)
  const delegated={canUseFullAccess:false}
  await expectAttention('waitingBoth',questionId)
  const restricted=(await session.list(true,delegated)).threads.find(row=>row.id===id)
  assert.equal(restricted.attentionAccess,'view')
  assert.equal(restricted.attentionTarget,undefined)
  assert.ok((await session.detail(id,true,false,false,delegated)).requests.every(request=>request.attentionAccess==='view'))
  session.fullAccess.delete(id)
  assert.ok((await session.list(false)).threads.every(row=>!('attention' in row)))
  const fresh=createOwnerSession(options)
  t.after(()=>fresh.dispose())
  assert.ok((await fresh.list()).threads.every(row=>!('attention' in row)))

  await respond(questionId,{answers:{field:'user answer'}})
  assert.deepEqual((await answer).answers.field,{answers:['user answer']})
  await assert.rejects(respond(questionId,{answers:{field:'duplicate'}}),{statusCode:409})
  await expectAttention('waitingApproval',approvalId)
  assert.deepEqual(session.pushRequests(),[{key:approvalId,kind:'waitingApproval'}])
  await respond(approvalId,{accept:false})
  assert.deepEqual(await decision,{decision:'decline'})
  await expectAttention(undefined)

  const pending=[question(),approval()]
  const rejected=pending.map(request=>assert.rejects(request,{statusCode:409}))
  const oldRequest=(await session.detail(id)).requests[0]
  session.active.delete(id)
  session.active.set(id,randomUUID())
  assert.deepEqual((await session.detail(id)).requests,[])
  assert.deepEqual(session.pushRequests(),[])
  assert.ok((await list()).threads.every(row=>!('attentionTarget' in row)))
  await assert.rejects(respond(oldRequest.id,{answers:{field:'stale'}}),{statusCode:409})
  session.event('turn/completed',{threadId:id,turn:{id:turnId,status:'interrupted'}})
  await Promise.all(rejected)
  assert.ok((await list()).threads.every(row=>!('attention' in row)))
})

test('collaboration requests mark the originating browser and prefer a request this browser can answer',async t=>{
  const cwd=process.cwd(),revision={repo:'r'.repeat(43),head:'a'.repeat(40),clean:true}
  const id=randomUUID(),turnId=randomUUID(),device='m'.repeat(43),project='p'.repeat(43),browser='b'.repeat(43)
  const account={userId:'u',sessionId:'s',accountId:'a'}
  const latest={id:turnId,status:'inProgress',items:[]}
  let started=false,reads=0
  const client={alive:true,pid:7,async request(method,p){
    if(method==='thread/read')return {thread:{id:p.threadId,status:{type:started?'active':'idle'}}}
    if(method==='thread/turns/list')return {data:started?[latest]:[]}
    if(method==='thread/queue/list')return {data:[]}
    if(method==='turn/start'){started=true;return {turn:latest}}
    assert.fail(method)
  }}
  const directory=await mkdtemp(join(tmpdir(),'relay-collaboration-inbox-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const session=createOwnerSession({client,account,verify:async()=>account,lookup:async()=>[{id,cwd}],
    host:{platform:'win32',running:async()=>false,owners:async()=>[7]},directory,legacy:join(directory,'legacy'),
    inspectCollaborationRevision:async path=>{
      assert.equal(path,cwd)
      return revision
    }})
  t.after(()=>session.dispose())
  session.loaded.add(id)
  const bridge={browser,async route(path){
    if(path==='/devices')return {devices:[{id:device,name:'Mac',os:'Mac',role:'control',online:true}]}
    if(path===`/via/${device}/status`)return {mode:'phone',delegated:true,role:'control',scope:'scope',generation:'generation'}
    if(path===`/via/${device}/projects`)return {projects:[{name:basename(cwd),key:project}]}
    if(path===`/via/${device}/verification/${project}`){reads++;return {...revision,reportVersion:1}}
    assert.fail(path)
  }}
  await session.action(id,{action:'send',text:'verify',clientId:randomUUID(),expectedTurnId:null},undefined,bridge)
  const call=(index,args)=>session.onRequest('item/tool/call',{threadId:id,turnId,tool:macTools[index].name,arguments:args})
  const [worker]=JSON.parse((await call(0,{})).contentItems[0].text).workers
  const approval=call(1,{worker:worker.worker,task:'private test task'})
  const row=async options=>(await session.list(true,options)).threads[0]
  const detail=options=>session.detail(id,true,false,false,options)
  const timer=AbortSignal.timeout(5000)
  let request
  while(!(request=(await detail()).requests[0])){
    timer.throwIfAborted()
    await new Promise(resolve=>setTimeout(resolve,20))
  }
  assert.equal(reads,1)
  assert.equal(request.attentionAccess,'origin')
  assert.deepEqual(session.pushRequests(),[{key:request.id,kind:'waitingApproval'}])
  assert.equal((await row()).attentionAccess,'origin')
  assert.equal((await row()).attentionTarget,request.id)
  assert.equal((await detail({browser})).requests[0].attentionAccess,undefined)
  assert.equal((await row({browser})).attentionAccess,undefined)
  assert.doesNotMatch(JSON.stringify(await row({browser})),new RegExp(`${browser}|private test task`))
  assert.doesNotMatch(JSON.stringify(await detail({browser})),new RegExp(browser))

  const question=session.onRequest('item/tool/requestUserInput',{threadId:id,turnId,
    questions:[{id:'field',question:'private question'}]})
  const questionId=(await detail()).requests.find(item=>item.kind==='question').id
  const waiting=await row()
  assert.equal(waiting.attention,'waitingBoth')
  assert.equal(waiting.attentionTarget,questionId)
  assert.equal(waiting.attentionAccess,undefined)
  assert.equal((await row({browser})).attentionTarget,request.id)
  const respond=fields=>session.action(id,{action:'answer',turnId,...fields})
  await assert.rejects(respond({requestId:request.id,accept:true}),{statusCode:409})
  assert.deepEqual(await respond({requestId:request.id,accept:false}),{state:'accepted'})
  assert.equal((await approval).success,false)
  await respond({requestId:questionId,answers:{field:'done'}})
  await question
  assert.deepEqual((await detail()).requests,[])
})
