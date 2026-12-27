import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {createOwnerSession} from '../src/owner-session.mjs'

async function fixture(t){
  const id=randomUUID(),other=randomUUID(),head=randomUUID()
  const directory=await mkdtemp(join(tmpdir(),'owner-handoff-'))
  const account={userId:'u',accountId:'a',sessionId:'s'}
  const f={id,other,head,directory,account,writer:'web',running:false,opens:0,queues:[],calls:[],
    login:account,queue:[],last:head,status:'completed',goal:null}
  const client={alive:true,pid:7,async request(method,p){
    const a=p.threadId===id
    f.calls.push([method,p.threadId])
    if(method==='thread/read')return {thread:{id:p.threadId,status:{type:!a||f.writer==='web'?'idle':'notLoaded'}}}
    if(method==='thread/turns/list')return {data:[{id:a?f.last:head,status:a?f.status:'completed',items:f.items??[]}]}
    if(method==='thread/queue/list')return {data:a?f.queue:[]}
    if(method==='thread/goal/get')return {goal:f.goal}
    if(method==='thread/unsubscribe'){
      assert.ok(a)
      if(!f.retain){f.writer='free';session.event('thread/closed',{threadId:id})}
      return {status:'unsubscribed'}
    }
    if(method==='thread/resume'){
      assert.ok(a&&f.writer==='free')
      f.writer='web'
      return {thread:{id}}
    }
    if(method==='turn/start')return {turn:{id:randomUUID()}}
    throw Error(method)
  }}
  const host={platform:'win32',inspect:async()=>({running:f.running}),running:async()=>f.running,
    async reopen(){f.running=true;f.onLaunch?.()},
    owners:async target=>target===other||f.writer==='web'?[7]:f.writer==='free'?[]:[8]}
  const desktopGateway={async ownerThreadDesktop(confirm,target){
    assert.equal(target,id)
    return {
      async check(){
        if(!confirm(f.login))throw Object.assign(Error('changed'),{scopeChanged:true})
        return true
      },
      async writer(){await this.check();return f.writer},
      async open(){
        assert.equal(f.writer,'free')
        f.opens++
        if(!f.noOpen)f.writer='desktop'
        return {state:f.noOpen?'unknown':'requested'}
      },
      async history(){return {turns:[{id:f.last}],writable:!f.queue.length}},
      async send(p){
        f.queues.push(p)
        f.queue=[{clientUserMessageId:p.clientId}]
        return {state:f.unknown?'unknown':'accepted'}
      }
    }
  }}
  const session=createOwnerSession({client,host,account,desktopGateway,directory,legacy:join(directory,'legacy'),
    verify:async()=>account,lookup:async()=>[{id},{id:other}]})
  session.loaded.add(id);session.loaded.add(other)
  t.after(async()=>{session.dispose();await rm(directory,{force:true,recursive:true})})
  const action=(action,extra={},target=id)=>session.action(target,{action,expectedTurnId:head,...extra})
  return Object.assign(f,{session,action,detail:()=>session.detail(id),send:()=>action('send',{text:'next',desktop:true,clientId:randomUUID()})})
}

test('handoff opens exactly the selected idle thread, Web can send to a sibling and cannot commandeer desktop',async t=>{
  const f=await fixture(t)
  assert.equal((await f.action('desktop')).state,'requested')
  assert.equal(f.opens,1)
  assert.equal(f.queues.length,0)
  assert.equal(f.session.loaded.has(f.other),true)
  assert.equal(f.session.loaded.has(f.id),false)
  assert.equal((await f.detail()).desktop.canSend,true)
  assert.equal((await f.action('send',{text:'ok',clientId:randomUUID()},f.other)).state,'accepted')
  for(const name of ['settings','interrupt','answer','steer','desktop'])await assert.rejects(f.action(name))
  assert.equal((await f.action('reclaim')).state,'waiting')
  assert.equal(f.calls.filter(([m])=>m==='thread/resume').length,0)
  assert.deepEqual(f.calls.filter(([m])=>m==='turn/start'),[['turn/start',f.other]])
  f.writer='free'
  assert.equal((await f.action('reclaim')).state,'confirmed')
  assert.equal(f.session.loaded.has(f.id),true)
  assert.equal((await f.detail()).desktop,undefined)
  assert.equal((await f.send()).state,'rejected')
})

test('desk messages require explicit route, last turn, same account, no queue and exact client echo',async t=>{
  const f=await fixture(t)
  await f.action('desktop')
  await assert.rejects(f.action('send',{text:'wrong',clientId:randomUUID()}))
  f.status='inProgress'
  assert.equal((await f.detail()).desktop.canSend,false)
  assert.equal((await f.send()).state,'rejected')
  f.status='completed'
  assert.equal((await f.action('send',{desktop:true,expectedTurnId:randomUUID(),clientId:randomUUID(),text:'stale'})).state,'rejected')
  assert.equal((await f.send()).state,'queued')
  assert.equal((await f.detail()).desktop.canSend,false)
  assert.equal((await f.send()).state,'rejected')
  await assert.rejects(f.session.canRelease())
  assert.equal(f.queues.length,1)
  f.queue=[]
  f.items=[{type:'userMessage',id:'text',clientId:f.queues[0].clientId,content:[{type:'text',text:'next'}]}]
  assert.equal((await f.detail()).turns[0].items[0].clientId,f.queues[0].clientId)
  f.login={...f.account,sessionId:'other'}
  assert.equal((await f.detail()).desktop.phase,'unknown')
  await assert.rejects(f.action('send',{clientId:randomUUID(),text:'no'},f.other))
  assert.equal(f.queues.length,1)
})

test('no launch or unsubscribe on a busy, stale, queued, uncertain or goal-controlled thread',async t=>{
  for(const which of ['active','queue','head','goal','receipt','other']){
    const f=await fixture(t)
    if(which==='active')f.session.active.set(f.id,f.head)
    if(which==='queue')f.queue=[{}]
    if(which==='head')f.last=randomUUID()
    if(which==='goal')f.goal={threadId:f.id,status:'active'}
    if(which==='receipt')await writeFile(join(f.directory,'pending-'+f.id),randomUUID())
    if(which==='other')f.writer='desktop'
    await assert.rejects(f.action('desktop'))
    assert.equal(f.running,false)
    assert.equal(f.calls.some(([m])=>m==='thread/unsubscribe'),false)
  }
})

test('identity or turn changes during startup never release the Web writer',async t=>{
  for(const which of ['account','turn']){
    const f=await fixture(t)
    f.onLaunch=()=>{if(which==='turn')f.last=randomUUID();else f.login={...f.account,sessionId:'other'}}
    await assert.rejects(f.action('desktop'))
    assert.equal(f.writer,'web')
    assert.equal(f.opens,0)
  }
})

test('unconfirmed launch stays visible and is never retried or reported as desktop ownership',async t=>{
  const f=await fixture(t)
  f.noOpen=true
  assert.equal((await f.action('desktop')).state,'waiting')
  assert.equal((await f.detail()).desktop.phase,'unknown')
  assert.equal((await f.send()).state,'rejected')
  assert.equal((await f.action('reclaim')).state,'confirmed')
  assert.equal(f.opens,1)
})

test('confirmed release returns automatically on refresh, takes the Web lock only on next write',async t=>{
  const f=await fixture(t)
  await f.action('desktop')
  await f.detail()
  f.writer='free'
  assert.equal((await f.detail()).desktop.phase,'waiting')
  await wait(1050)
  assert.equal((await f.detail()).desktop,undefined)
  assert.equal(f.writer,'free')
  assert.equal((await f.action('send',{text:'Web again',clientId:randomUUID()})).state,'accepted')
  assert.equal(f.writer,'web')
  assert.equal(f.queues.length,0)
})

test('an unconfirmed desktop receipt does not trigger fallback or a second submission',async t=>{
  const f=await fixture(t)
  await f.action('desktop')
  f.unknown=true
  await assert.rejects(f.send(),{uncertain:true})
  assert.equal(f.queues.length,1)
  assert.equal(f.calls.some(([m])=>m==='turn/start'),false)
})
