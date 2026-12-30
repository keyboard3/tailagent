import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createOwnerSession} from '../src/owner-session.mjs'

async function fixture(t,{cold=false,lock,change,queue=false,malformed=false,status='completed'}={}){
  const dir=await mkdtemp(join(tmpdir(),'relay-send-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const id=randomUUID(),head=randomUUID(),prior=randomUUID(),calls=[]
  const account={userId:'u',sessionId:'s',accountId:'a'}
  let loaded=!cold,checks=0,probes=0
  const client={alive:true,pid:71,async request(method,p){
    calls.push([method,p])
    if(method==='thread/read')return {thread:{id,ephemeral:false,status:{type:loaded?'idle':'notLoaded'}}}
    if(method==='thread/turns/list'){
      if(p.itemsView==='full')return {data:[{id:head,status:'completed',items:[{type:'userMessage',clientId:prior}]}]}
      if(malformed)return {data:[],nextCursor:'more'}
      if(change==='closed'&&checks===2)s.event('thread/closed',{threadId:id})
      if(change==='late'&&checks===2)await writeFile(join(dir,'pending-'+id),randomUUID())
      return {data:[{id:change==='head'&&checks===2?randomUUID():head,status,items:[]}]}
    }
    if(method==='thread/queue/list')return {data:queue&&checks===2?[{}]:[]}
    if(method==='thread/resume'){loaded=true;return {thread:{id}}}
    if(method==='turn/start')return {turn:{id:randomUUID()}}
    throw Error(method)
  }}
  const host={running:async()=>false,owners:async()=>{
    ++probes
    if(lock==='failed')throw Error('probe')
    if(lock==='closed')s.event('thread/closed',{threadId:id})
    return lock??(loaded?[71]:[])
  }}
  const s=createOwnerSession({client,account,host,directory:dir,legacy:join(dir,'legacy'),
    verify:async()=>++checks===2&&change==='account'?{...account,userId:'other'}:account,lookup:async()=>[{id}]})
  if(loaded)s.loaded.add(id)
  t.after(()=>s.dispose())
  const send=()=>s.action(id,{action:'send',text:'fixture',clientId:randomUUID(),expectedTurnId:head})
  return {send,calls,probes:()=>probes,checks:()=>checks,prior,marker:join(dir,'pending-'+id),s,id,head,client}
}

test('detail exposes only the context measurement for this thread and head turn',async t=>{
  const {s,id,head}=await fixture(t)
  const notification={threadId:id,turnId:head,tokenUsage:{last:{totalTokens:85},total:{totalTokens:777},modelContextWindow:200}}
  s.event('thread/tokenUsage/updated',{...notification,threadId:randomUUID()})
  assert.equal((await s.detail(id,false)).contextUsage,undefined)
  s.event('thread/tokenUsage/updated',notification)
  assert.deepEqual((await s.detail(id,false)).contextUsage,{used:85,size:200})
  s.event('thread/compacted',{threadId:id,turnId:head})
  assert.equal((await s.detail(id,false)).contextUsage,undefined)
})
test('resume starts an empty turn only for the latest interrupted idle Web session',async t=>{
  for(const cold of [true,false]){
    const f=await fixture(t,{cold,status:'interrupted'})
    const clientId=randomUUID()
    const data={action:'resume',clientId,expectedTurnId:f.head}
    assert.equal((await f.s.action(f.id,data)).state,'accepted')
    const starts=f.calls.filter(([method])=>method==='turn/start')
    assert.equal(starts.length,1)
    assert.deepEqual(starts[0][1],{threadId:f.id,clientUserMessageId:clientId,input:[]})
    await assert.rejects(f.s.action(f.id,data))
    assert.equal(f.calls.filter(([method])=>method==='turn/start').length,1)
  }
})
test('resume rejects other terminal states, stale heads, ownership changes and message content',async t=>{
  for(const options of [{status:'completed'},{status:'failed'},{status:'inProgress'},
    {status:'interrupted',change:'head'},{status:'interrupted',lock:[12]},
    {status:'interrupted',queue:true},{status:'interrupted',change:'account'}]){
    const f=await fixture(t,options)
    await assert.rejects(f.s.action(f.id,{action:'resume',clientId:randomUUID(),expectedTurnId:f.head}))
    assert.ok(!f.calls.some(([method])=>method==='turn/start'))
  }
  for(const extra of [{text:'continue'},{files:[]},{review:true},{desktop:true},{expectedTurnId:null},{clientId:'invalid'}]){
    const f=await fixture(t,{status:'interrupted'})
    await assert.rejects(f.s.action(f.id,{action:'resume',clientId:randomUUID(),expectedTurnId:f.head,...extra}))
    assert.ok(!f.calls.some(([method])=>method==='turn/start'))
  }
})
test('a lost resume acknowledgement retains the receipt and never starts another turn',async t=>{
  const f=await fixture(t,{status:'interrupted'})
  const request=f.client.request
  f.client.request=async(method,params)=>{
    const result=await request(method,params)
    if(method==='turn/start')throw Object.assign(new Error('lost acknowledgement'),{dispatched:true})
    return result
  }
  await assert.rejects(f.s.action(f.id,{action:'resume',clientId:randomUUID(),expectedTurnId:f.head}),{uncertain:true})
  await assert.rejects(f.s.action(f.id,{action:'resume',clientId:randomUUID(),expectedTurnId:f.head}))
  assert.equal(f.calls.filter(([method])=>method==='turn/start').length,1)
})

test('transcript reads older turns once, in order, without writing or returning progress',async t=>{
  const {s,id,client}=await fixture(t)
  const turn=text=>({id:text,status:'completed',items:[{type:'agentMessage',id:text,phase:'final_answer',text}]})
  client.request=async(method,p)=>{
    assert.equal(method,'thread/turns/list')
    return p.cursor ? {data:[turn('second'),turn('first')]} : {data:[turn('third'),turn('second')],nextCursor:'older'}
  }
  const result=await s.transcript(id)
  assert.equal(result.complete,true)
  assert.deepEqual(result.turns.flatMap(row=>row.items.map(item=>item.text)),['first','second','third'])
  await assert.rejects(s.transcript(id,()=>true))
  client.request=async()=>({data:[],nextCursor:'stuck'})
  await assert.rejects(s.transcript(id))
})
test('first resume checks both states and a loaded send only reads the final state',async t=>{
  for(const cold of [true,false]){
    const f=await fixture(t,{cold})
    assert.equal((await f.send()).state,'accepted')
    assert.equal(f.probes(),cold?2:1)
    assert.equal(f.checks(),2)
    const snapshot=['thread/read','thread/turns/list','thread/queue/list']
    assert.deepEqual(f.calls.map(([method])=>method),[...(cold?[...snapshot,'thread/resume']:[]),...snapshot,'turn/start'])
    for(const [method,params] of f.calls){
      if(method==='thread/turns/list')assert.deepEqual([params.limit,params.itemsView],[1,'summary'])
    }
  }
})
test('abort on a lost lock, disappearing session, stale head, pending queue or identity change',async t=>{
  for(const options of [{lock:[]},{lock:[12]},{lock:[71,12]},{lock:'failed'},{lock:'closed'},{change:'closed'},
    {change:'account'},{change:'head'},{change:'late'},{queue:true},{malformed:true},{cold:true,lock:[12]},
    {cold:true,change:'head'},{cold:true,change:'late'},{cold:true,queue:true}]){
    const f=await fixture(t,options)
    await assert.rejects(f.send())
    assert.ok(!f.calls.some(([m])=>m==='turn/start'))
  }
})
test('outstanding receipts need exact full history proof before another send',async t=>{
  for(const resolved of [false,true]){
    const f=await fixture(t)
    const key=resolved?f.prior:randomUUID()
    await writeFile(f.marker,key)
    if(resolved)assert.equal((await f.send()).state,'accepted')
    else {
      await assert.rejects(f.send())
      assert.equal(await readFile(f.marker,'utf8'),key)
      assert.ok(!f.calls.some(([m])=>m==='turn/start'))
    }
    assert.ok(f.calls.some(([m,p])=>m==='thread/turns/list'&&p.itemsView==='full'&&p.limit===12))
  }
})

test('active Web permissions are visible but only the idle direct writer can apply a confirmed change',async t=>{
  const {s,id,head,client,calls}=await fixture(t)
  const notify=threadSettings=>s.event('thread/settings/updated',{threadId:id,threadSettings})
  let effective={sandboxPolicy:{type:'workspaceWrite'},approvalPolicy:'on-request'}
  notify(effective)
  const detail=()=>s.detail(id)
  const initial=(await detail()).settings
  assert.equal(initial.canChangeAccess,true)
  const update=(data,allowed=true)=>s.action(id,{action:'settings',expectedTurnId:head,version:initial.version,
    access:'danger-full-access',approval:'never',confirmFull:true,...data},null,null,null,allowed)
  s.active.set(id,head)
  assert.equal((await detail()).settings.version,initial.version)
  assert.equal((await detail()).settings.canChangeAccess,true)
  await assert.rejects(update({}))
  s.event('turn/completed',{threadId:id,turn:{id:head,status:'completed',items:[]}})
  await assert.rejects(update({confirmFull:false}))
  await assert.rejects(update({version:'obsolete'}))
  await assert.rejects(update({},false))

  const request=client.request.bind(client)
  let sendNotification=true
  client.request=async (method,p)=>{
    if(method==='thread/resume'){
      calls.push([method,p])
      return {thread:{id},...effective}
    }
    if(method!=='thread/settings/update')return request(method,p)
    calls.push([method,p])
    effective={sandboxPolicy:p.sandboxPolicy,approvalPolicy:p.approvalPolicy}
    if(sendNotification)notify(effective)
    return {}
  }
  const result=await update({})
  assert.equal(result.state,'confirmed')
  assert.equal(result.settings.access,'danger-full-access')
  assert.equal(result.settings.approval,'never')
  assert.notEqual(result.settings.version,initial.version)
  assert.equal(s.fullAccess.has(id),true)
  assert.equal(calls.filter(([method])=>method==='thread/settings/update').length,1)
  assert.equal(calls.filter(([method])=>method==='thread/resume').length,0)
  sendNotification=false
  const downgrade=await update({version:result.settings.version,access:'workspace-write',approval:'on-request',confirmFull:false})
  assert.equal(downgrade.settings.access,'workspace-write')
  assert.equal(calls.filter(([method])=>method==='thread/resume').length,1)
  assert.equal(s.fullAccess.has(id),false)
})

test('model-only settings use one idle snapshot and return the applied model and unchanged permission version',async t=>{
  const {s,id,head,client,calls}=await fixture(t)
  const request=client.request.bind(client)
  const sandboxPolicy={type:'workspaceWrite'}
  s.event('thread/settings/updated',{threadId:id,threadSettings:{sandboxPolicy,approvalPolicy:'on-request'}})
  let model='old',effort='low'
  client.request=async (method,p)=>{
    if(method==='model/list')return {data:[{model:'new',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]}
    if(method==='thread/settings/update'){
      assert.deepEqual(p,{threadId:id,model:'new',effort:'high',sandboxPolicy:undefined,approvalPolicy:undefined})
      model=p.model
      effort=p.effort
      return {}
    }
    const result=await request(method,p)
    if(method==='thread/read')Object.assign(result.thread,{model,reasoningEffort:effort})
    return result
  }
  const initial=(await s.detail(id)).settings
  calls.length=0
  const result=await s.action(id,{action:'settings',expectedTurnId:head,model:'new',effort:'high',version:initial.version})
  assert.deepEqual(result.settings,{...initial,model:'new',reasoningEffort:'high'})
  assert.equal(calls.filter(([method])=>method==='thread/turns/list').length,1)
  assert.ok(!calls.some(([method])=>method==='thread/resume'))
})
