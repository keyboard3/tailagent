import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {createOwnerSession} from '../src/owner-session.mjs'
import {createThreadDesktop} from '../src/owner-thread-desktop.mjs'

async function fixture(t,platform){
  const id=randomUUID(),other=randomUUID(),head=randomUUID()
  const directory=await mkdtemp(join(tmpdir(),'owner-handoff-'))
  const account={userId:'u',accountId:'a',sessionId:'s'}
  const f={id,other,head,directory,account,writer:'web',running:false,opens:0,queues:[],calls:[],
    login:account,queue:[],last:head,status:'completed',goal:null}
  if(platform)Object.assign(f,{running:true,instance:'original'})
  const client={alive:true,pid:7,async request(method,p){
    const a=p.threadId===id
    f.calls.push([method,p.threadId])
    if(method==='model/list')return {data:[{model:'m',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]}
    if(method==='thread/read')return {thread:{id:p.threadId,status:{type:!a||f.writer==='web'?'idle':'notLoaded'}}}
    if(method==='thread/turns/list'){
      ;(f.views??=[]).push(p.itemsView)
      return {data:[{id:a?f.last:head,status:a?f.status:f.otherStatus??'completed',items:f.items??[]}]}
    }
    if(method==='turn/steer')return {turnId:p.expectedTurnId}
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
  const host={platform:platform??'win32',running:async()=>f.running,
    async inspect(){f.inspections=(f.inspections??0)+1;return {running:f.running,instance:f.instance}},
    async reopen(){f.running=true;f.onLaunch?.()},
    owners:async target=>{
      await f.lockWait
      return target===other||f.writer==='web'?[7]:f.writer==='free'?[]:[8]
    }}
  const desktopGateway={async ownerDesktopCompanion(confirm){await f.onCompanion?.();return confirm(f.login)},async ownerThreadDesktop(confirm,target){
    assert.equal(target,id)
    const generation=f.generation
    return {
      async check(){
        if(!confirm(f.login)||generation!==f.generation)throw Object.assign(Error('changed'),{scopeChanged:true})
        return true
      },
      async canHandoff(){
        if(f.denied)throw Object.assign(Error('denied'),{statusCode:404})
        return true
      },
      async writer(){f.probes=(f.probes??0)+1;await this.check();return f.writer},
        async attention(){await this.check();return f.waitingStatus},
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
        if(f.lostAck)throw Object.assign(Error('lost'),{publicMessage:'连接中断',statusCode:409})
        return {state:f.unknown?'unknown':'accepted'}
      }
    }
  }}
  const session=createOwnerSession({client,host,account,desktopInstance:f.instance,
    desktopGateway:platform==='darwin'?undefined:desktopGateway,directory,legacy:join(directory,'legacy'),
    remember:ids=>{f.saved=ids},
    readEvent:async args=>{assert.equal(args.id,id);assert.equal(args.requireRecentStart,true);return f.event},
    verify:async()=>account,lookup:async()=>[{id,desktopIneligible:f.foreign},{id:other}]})
  session.loaded.add(id);session.loaded.add(other)
  t.after(async()=>{session.dispose();await rm(directory,{force:true,recursive:true})})
  const action=(action,extra={},target=id)=>session.action(target,{action,expectedTurnId:head,...extra})
  return Object.assign(f,{session,action,detail:()=>session.detail(id),send:()=>action('send',{text:'next',desktop:true,clientId:randomUUID()})})
}

async function existingDesktop(t){
  const f=await fixture(t,'win32')
  f.session.loaded.delete(f.id)
  f.writer='desktop'
  f.direct=()=>f.session.detail(f.id,true,true,true)
  return f
}

test('direct preview shows history before writer discovery and idle polling only returns a summary',async t=>{
  const f=await existingDesktop(t)
  const stages=[]
  const preview=knownTurn=>f.session.detail(f.id,true,true,true,{preview:true,knownTurn,stage:s=>stages.push(s)})
  const first=await preview()
  assert.equal(first.turns.at(-1).id,f.head)
  assert.equal(first.pendingControl,true)
  assert.equal(first.desktop.canSend,false)
  assert.ok(first.blocked)
  assert.equal(f.probes,undefined)
  assert.deepEqual(stages,['lookup','discover','history','render','control'])
  assert.equal((await f.direct()).desktop.canSend,true)
  const probes=f.probes
  assert.deepEqual(await preview(f.head),{unchanged:true})
  assert.equal(stages.at(-1),'summary')
  f.queue=[{}]
  assert.equal((await preview(f.head)).pendingControl,true)
  f.queue=[]
  f.last=randomUUID()
  assert.equal((await preview(f.head)).turns.at(-1).id,f.last)
  assert.equal(f.probes,probes)
  f.instance='new'
  assert.equal((await f.direct()).desktop.canSend,false)
})

test('a slow lock probe does not delay history or grant control',async t=>{
  const f=await existingDesktop(t)
  const lock=Promise.withResolvers()
  f.lockWait=lock.promise
  try{
    const first=await f.session.detail(f.id,true,true,true,{preview:true})
    assert.equal(first.turns.at(-1).id,f.head)
    assert.equal(first.pendingControl,true)
    assert.equal(first.desktop.canSend,false)
  }finally{lock.resolve()}
  assert.equal((await f.direct()).desktop.canSend,true)
})

test('handoff checks the latest summary at all three boundaries',async t=>{
  const f=await fixture(t)
  assert.equal((await f.action('desktop')).state,'requested')
  assert.deepEqual(f.views,['summary','summary','summary'])
})

test('deferred discovery reports an external writer candidate without opening the Desktop link',async()=>{
  const id=randomUUID()
  let owners=[],links=0
  const desktop=createThreadDesktop({
    client:{pid:7},host:{platform:'win32',owners:async()=>owners,inspect:async()=>({running:true,instance:'original'})},
    desktopInstance:'original',gateway:{async ownerThreadDesktop(){links++;return {writer:async()=>'desktop'}}},
    authorize:async()=>{},loaded:new Set(),active:new Set()
  })
  assert.equal(await desktop.discover(id,true),undefined)
  owners=[7,8]
  assert.match(await desktop.discover(id,true),/写入权/)
  owners=[8]
  assert.equal(await desktop.discover(id,true),'pending')
  assert.equal(desktop.has(id),false)
  assert.equal(links,0)
  assert.equal(await desktop.discover(id),undefined)
  assert.equal(desktop.has(id),true)
  assert.equal(links,1)
})

test('first direct read after Web takeover discovers an already open Desktop thread without reopening it',async t=>{
  const f=await existingDesktop(t)
  assert.equal((await f.detail()).desktop,undefined)
  assert.equal(f.probes,undefined)
  const detail=await f.direct()
  assert.equal(detail.desktop.phase,'desktop')
  assert.equal(detail.desktop.canSend,true)
  assert.equal(f.opens,0)
  assert.equal(f.saved,undefined)
  assert.equal(f.queues.length,0)
  assert.equal(f.session.loaded.has(f.id),false)
  assert.equal(f.session.loaded.has(f.other),true)
  assert.equal((await f.send()).state,'queued')
  assert.equal(f.queues.length,1)
  assert.equal(f.queues[0].expectedTurnId,f.head)
  assert.equal((await f.send()).state,'rejected')
  assert.equal(f.queues.length,1)
  assert.ok(!f.calls.some(([m])=>['thread/resume','thread/unsubscribe','turn/start'].includes(m)))
})

test('automatic Desktop routing fails closed on identity changes or an unknown writer',async t=>{
  for(const reason of ['account','instance','unknown']){
    const f=await existingDesktop(t)
    if(reason==='account')f.login={...f.account,userId:'other'}
    if(reason==='instance')f.instance='other'
    if(reason==='unknown')f.writer='unknown'
    const detail=await f.direct()
    assert.equal(detail.desktop,undefined)
    assert.match(detail.blocked,/写入权/)
    assert.equal((await f.send()).state,'rejected')
    assert.equal(f.queues.length,0)
  }
})

test('auto-detected Desktop sender rechecks instance and never retries an uncertain enqueue',async t=>{
  const f=await existingDesktop(t)
  await f.direct()
  f.instance='replacement'
  assert.equal((await f.send()).state,'rejected')
  assert.equal(f.queues.length,0)
  f.instance='original'
  f.unknown=true
  await assert.rejects(f.send(),{uncertain:true})
  assert.equal(f.queues.length,1)
  assert.ok(!f.calls.some(([m])=>m==='turn/start'))
})

test('a free thread at takeover still resumes on first Web send only',async t=>{
  const f=await existingDesktop(t)
  f.writer='free'
  assert.equal((await f.direct()).desktop,undefined)
  assert.ok(!f.calls.some(([m])=>m==='thread/resume'))
  assert.equal((await f.action('send',{clientId:randomUUID(),text:'Web'})).state,'accepted')
  assert.equal(f.queues.length,0)
})

test('a lost Desktop acknowledgement cannot be converted to a definitive refusal',async t=>{
  const f=await existingDesktop(t)
  await f.direct()
  f.lostAck=true
  await assert.rejects(f.send(),{uncertain:true})
  assert.equal((await f.send()).state,'rejected')
  assert.equal(f.queues.length,1)
})

test('a changed account disables the detected Desktop route before dispatch',async t=>{
  const f=await existingDesktop(t)
  await f.direct()
  f.login={...f.account,accountId:'other'}
  assert.equal((await f.direct()).desktop.canSend,false)
  assert.equal((await f.send()).state,'rejected')
  assert.equal(f.queues.length,0)
})

for(const platform of ['darwin','win32']){
  test(`${platform} first takeover allows only the verified desktop and Web writer`,async t=>{
    const f=await fixture(t,platform)
    const send=()=>f.action('send',{text:'next',clientId:randomUUID()})
    if(platform==='win32'){
      f.login={...f.account,userId:'other'}
      await assert.rejects(send())
      f.login=f.account
    }
    for(const instance of [null,'replacement']){
      f.instance=instance
      await assert.rejects(send())
    }
    f.instance='original'
    await assert.rejects(f.session.action(f.id,{action:'settings',model:'m',effort:'low',expectedTurnId:f.head},
      async()=>{f.writer='desktop'}))
    assert.ok(!f.calls.some(([method])=>['thread/settings/update','turn/start'].includes(method)))
    f.writer='web'
    await send()
    assert.equal(f.calls.filter(([method])=>method==='turn/start').length,1)
  })
}

test('a transient companion failure rechecks identity before dispatching exactly once',async t=>{
  const f=await fixture(t,'win32')
  let checks=0
  f.onCompanion=()=>{if(++checks===1)throw Object.assign(Error('busy'),{statusCode:503})}
  const result=await f.action('send',{text:'next',clientId:randomUUID()})
  assert.equal(result.state,'accepted')
  assert.equal(checks,2)
  assert.equal(f.calls.filter(([method])=>method==='turn/start').length,1)
})

test('identity rejection or a replacement during recovery never dispatches',async t=>{
  for(const statusCode of [403,409,503]){
    const f=await fixture(t,'win32')
    let checks=0
    f.onCompanion=()=>{
      checks++
      if(statusCode===503)f.instance='replacement'
      throw Object.assign(Error('blocked'),{statusCode})
    }
    await assert.rejects(f.action('send',{text:'next',clientId:randomUUID()}),/消息未发送/)
    assert.equal(checks,1)
    assert.ok(!f.calls.some(([method])=>method==='turn/start'))
  }
})

test('foreign history and Desktop access refusal preserve Web ownership and allow the next send',async t=>{
  for(const reason of ['foreign','denied']){
    const f=await fixture(t)
    f[reason]=true
    const view=await f.session.detail(f.id,true,true,true)
    assert.equal(!!view.desktopIneligible,reason==='foreign')
    await assert.rejects(f.action('desktop'),/当前账号/)
    if(f.foreign)assert.equal(f.running,false)
    assert.equal(f.opens,0)
    assert.equal(f.saved,undefined)
    assert.equal(f.session.loaded.has(f.id),true)
    assert.equal(f.writer,'web')
    assert.equal((await f.action('send',{text:'next',clientId:randomUUID()})).state,'accepted')
    assert.equal(f.calls.some(([m])=>m==='thread/unsubscribe'||m==='thread/resume'),false)
  }
})

test('handoff opens exactly the selected idle thread, Web can send to a sibling and cannot commandeer desktop',async t=>{
  const f=await fixture(t)
  assert.equal((await f.action('desktop')).state,'requested')
  assert.equal(f.opens,1)
  assert.equal(f.queues.length,0)
  assert.equal(f.session.loaded.has(f.other),true)
  assert.equal(f.session.loaded.has(f.id),false)
  assert.deepEqual(f.saved,[f.id])
  assert.equal((await f.detail()).desktop.canSend,true)
  assert.equal((await f.action('send',{text:'ok',clientId:randomUUID()},f.other)).state,'accepted')
  for(const name of ['settings','interrupt','answer','steer','desktop'])await assert.rejects(f.action(name))
  assert.equal((await f.action('reclaim')).state,'waiting')
  assert.equal(f.calls.filter(([m])=>m==='thread/resume').length,0)
  assert.deepEqual(f.calls.filter(([m])=>m==='turn/start'),[['turn/start',f.other]])
  f.writer='free'
  assert.equal((await f.action('reclaim')).state,'confirmed')
  assert.deepEqual(f.saved,[])
  assert.equal(f.session.loaded.has(f.id),true)
  assert.equal((await f.detail()).desktop,undefined)
  assert.equal((await f.send()).state,'rejected')
})

test('handoff reuses its initial Desktop inspection and checks the instance after companion verification',async t=>{
  const ready=await fixture(t,'win32')
  ready.onCompanion=()=>assert.equal(ready.inspections,1)
  assert.equal((await ready.action('desktop')).state,'requested')
  assert.equal(ready.inspections,2)
  const changed=await fixture(t,'win32')
  changed.onCompanion=()=>{changed.instance='replacement'}
  await assert.rejects(changed.action('desktop'),/桌面实例/)
  assert.equal(changed.inspections,2)
  assert.equal(changed.opens,0)
  assert.equal(changed.calls.some(([method])=>method==='thread/unsubscribe'),false)
})

test('desk messages require explicit route, last turn, same account, no queue and exact client echo',async t=>{
  const f=await fixture(t)
  await f.action('desktop')
  await assert.rejects(f.action('resume',{clientId:randomUUID()}),/桌面托管会话不支持继续执行/)
  await assert.rejects(f.action('send',{text:'wrong',clientId:randomUUID()}))
  f.status='inProgress'
  f.waitingStatus='waitingApproval'
  const waiting=await f.detail()
  assert.equal(waiting.desktop.canSend,false)
  assert.equal(waiting.waitingStatus,'waitingApproval')
  assert.deepEqual(waiting.requests,[])
  f.waitingStatus=undefined
  assert.equal((await f.detail()).waitingStatus,undefined)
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

test('Desktop progress uses the native turn, skips writer discovery and leaves sibling steer intact',async t=>{
  const f=await fixture(t)
  f.otherStatus='inProgress'
  f.session.active.set(f.other,f.head)
  await f.action('desktop')
  const probes=f.probes
  f.generation='new Desktop, same account'
  f.last=randomUUID()
  f.status='interrupted'
  f.event={type:'task_started',turnId:f.last}
  f.items=[{id:'tool',type:'mcpToolCall',status:'inProgress',arguments:'private'}]
  const d=await f.detail()
  assert.equal(d.turns.at(-1).status,'inProgress')
  assert.equal(d.turns.at(-1).activity.running,1)
  assert.equal(JSON.stringify(d).includes('private'),false)
  assert.equal(d.activeId,null)
  assert.equal(d.desktop.canSend,false)
  assert.equal(f.probes,probes)
  assert.equal((await f.session.detail(f.other)).desktop,undefined)
  assert.equal((await f.action('steer',{text:'continue',clientId:randomUUID(),turnId:f.head},f.other)).state,'accepted')
  assert.deepEqual(f.calls.filter(([m])=>m==='turn/steer'),[['turn/steer',f.other]])
  f.session.active.delete(f.other)
  await assert.rejects(f.session.canRelease(),/桌面仍有未完成/)
  await f.session.canRelease({preserveDesktop:true})
  f.writer='free'
  await assert.rejects(f.action('reclaim',{expectedTurnId:f.last}))
  assert.equal(f.calls.some(([m])=>m==='thread/resume'),false)
})

test('restart restores only desktop markers, no automatic open, resume or send',async t=>{
  const f=await fixture(t)
  f.session.loaded.delete(f.id)
  f.running=true
  f.writer='desktop'
  await f.session.restoreDesktop([f.id],true)
  assert.deepEqual(f.session.desktopIds(),[f.id])
  assert.equal(f.calls.length,0)
  assert.equal(f.opens,0)
  assert.equal((await f.detail()).desktop.canSend,true)
  f.generation='new instance'
  assert.equal((await f.detail()).desktop.canSend,true)
  assert.equal((await f.session.detail(f.other)).desktop,undefined)
  assert.equal((await f.action('reclaim')).state,'waiting')
  assert.equal(f.calls.some(([m])=>m==='thread/resume'||m.startsWith('turn/')),false)
  assert.equal(f.queues.length,0)
})

test('only a confirmed abort on the current Desktop turn is shown as stopped',async t=>{
  const f=await fixture(t)
  await f.action('desktop')
  f.status='interrupted'
  for(const event of [null,{type:'turn_aborted',turnId:randomUUID()},{type:'task_complete',turnId:f.head}]){
    f.event=event
    const d=await f.detail()
    assert.equal(d.turns.at(-1).status,'unknown')
    assert.equal(d.desktop.canSend,false)
    await assert.rejects(f.session.canRelease())
  }
  f.event={type:'turn_aborted',turnId:f.head}
  assert.equal((await f.detail()).turns.at(-1).status,'interrupted')
  f.status='completed'
  assert.equal((await f.detail()).desktop.canSend,true)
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
