import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {createTakeover,sessionAlive,displayTools} from '../src/remote-takeover.mjs'
import {createRemoteWorkspace} from '../src/remote-workspace.mjs'

const virtual=id=>({id,displayId:'virtual'})
const snapshot=(...sessions)=>({connections:sessions.length,sessions,screenRecording:true,accessibility:true})

const origin='https://mac.test.ts.net:7443'
const adaptive={action:'landscape',width:852,height:393}
const display={primary:true,isVirtual:false,width:3440,height:1440,id:'11111111-aaaa-bbbb-cccc-123456789012'}
function setup(t,wide=false){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000})
  const state={url:'https://mac.test.ts.net:7443/display/virtual'}
  const mock={status:snapshot(),permission:{available:true},allowed:true,closed:false,
    starts:0,stops:0,touches:0,prompts:0,operations:[],revoked:new Set(),reads:[],cleanups:0}
  const helper={
    check:async()=>mock.permission,
    authorize:async()=>{mock.prompts++},
    landscape:async()=>mock.mode,
    async start(signal,desktop,adaptive){
      mock.desktop=desktop
      mock.adaptive=adaptive
      mock.starts++
      if(mock.startFailure) throw mock.startFailure
      const done=new Promise(resolve=>{mock.exit=resolve})
      await mock.delay
      return {done,touch:async()=>{mock.touches++},stop:async()=>{
        mock.stops++
        await mock.restoring
        mock.exit('restored\n')
        return done
      }}
    }
  }
  const mac={
    desktopOrigin:async()=>origin,
    async prepareLandscape(size,check){
      await check()
      mock.operations.push(size)
      await mock.preparing
      mock.afterPrepare?.()
      return {status:{...state,display:size,url:mock.destination??state.url},cleanup:async()=>{
        mock.cleanups++
        await mock.cleaning
        if(mock.cleanupFailure) throw mock.cleanupFailure
      }}
    },
    status:async()=>wide?{running:true,installed:true}:state,
    async run({action},authorize){
      await authorize()
      mock.operations.push(action)
      return state
    }
  }
  const grants={
    list:async()=>[],
    set:async(id,revoke)=>revoke?mock.revoked.add(id):mock.revoked.delete(id),
    async check(ip){
      if(mock.revoked.has(ip)) throw Object.assign(Error('revoked'),{statusCode:403})
      return {id:mock.identity??ip}
    }
  }
  const takeover=createTakeover({helper,read:async url=>{
    mock.reads.push(url)
    if(wide) assert.ok([origin,origin+'/display/'+display.id,state.url].includes(url))
    else assert.equal(url,state.url)
    return mock.status
  },interval:1000})
  const workspace=createRemoteWorkspace({mac,grants,takeover})
  const call=(action,ip='phone',id)=>workspace(typeof action==='string'?{action,id}:action,{
    ip,local:ip==='local',cancelled:()=>mock.closed,
    principal:{key:'owner',recheck:async()=>mock.allowed}
  })
  const tick=async(ms=1000)=>{
    t.mock.timers.tick(ms)
    await setImmediate()
  }
  return {call,mock,takeover,tick}
}

test('only a single identified virtual session may bind before the deadline',()=>{
  for(const status of [
    {},{connections:0,sessions:''},{...snapshot(),connections:1},
    snapshot(null),snapshot({id:1,displayId:'physical'}),snapshot(virtual(1),virtual(2)),
    ...[undefined,null,'',{},false].map(id=>snapshot(virtual(id)))
  ]) assert.equal(sessionAlive({deadline:100},status,1),false)
  const job={deadline:100}
  assert.equal(sessionAlive(job,snapshot(virtual(0)),99),true)
  assert.equal(sessionAlive(job,snapshot(virtual(0)),101),true)
  assert.equal(sessionAlive(job,snapshot(virtual('0')),102),false)
  assert.equal(sessionAlive({deadline:100},snapshot(virtual(1)),100),false)
})

for(const [reason,next] of [
  ['disconnect',snapshot()],['replacement',snapshot(virtual('b'))],
  ['extra connection',snapshot(virtual('a'),virtual('b'))],['unknown status',null]
]) test('monitor restores on '+reason,async t=>{
  const {call,mock,takeover,tick}=setup(t)
  const result=await call('takeover')
  assert.equal(result.takeover.active,true)
  assert.deepEqual(mock.operations,['prepare'])
  mock.closed=true // Navigation ends the request, while the lease remains on the Mac.
  await tick()
  mock.status=snapshot(virtual('a'))
  await tick()
  await tick(30000)
  assert.equal(mock.touches,3)
  mock.status=next
  await tick()
  assert.equal(takeover.active,false)
  assert.equal(mock.stops,1)
  assert.equal(mock.touches,3)
})

test('no connection within 30 seconds restores the desktop',async t=>{
  const {call,mock,tick}=setup(t)
  await call('takeover')
  await tick(29000)
  assert.equal(mock.touches,1)
  await tick()
  assert.equal(mock.stops,1)
})

test('preflight rejects unavailable permissions and busy or unknown sessions before starting',async t=>{
  const {call,mock,takeover}=setup(t)
  mock.permission={available:false,needsPermission:true,reason:'denied'}
  assert.equal((await call()).takeover.needsPermission,true)
  await assert.rejects(call('authorizeTakeover'),{statusCode:403})
  await assert.rejects(call('takeover'),{statusCode:403})
  assert.equal(mock.prompts,0)
  assert.deepEqual(mock.operations,[])
  await call('authorizeTakeover','local')
  assert.equal(mock.prompts,1)
  mock.permission={available:true}
  for(const patch of [{screenRecording:false},{accessibility:false},snapshot(virtual(1)),
    {sessions:undefined},{sessions:''},{connections:1}]){
    mock.status={...snapshot(),...patch}
    await assert.rejects(call('takeover'),{statusCode:409})
    assert.equal(takeover.active,false)
  }
  assert.equal(mock.starts,0)
})

test('concurrent takeover and workspace operations are blocked, only owner or local can restore',async t=>{
  const {call,mock}=setup(t)
  const attempts=await Promise.allSettled([call('takeover'),call('takeover','other')])
  assert.equal(attempts[0].status,'fulfilled')
  assert.equal(attempts[1].reason.statusCode,409)
  assert.equal(mock.starts,1)
  for(const action of ['windows','prepare','open','move']) await assert.rejects(call(action),{statusCode:409})
  assert.equal((await call(undefined,'other')).takeover.canStop,false)
  await assert.rejects(call('release','other'),{statusCode:403})
  await assert.rejects(call('revoke','other','phone'),{statusCode:403})
  await call('revoke','local','other')
  assert.equal(mock.stops,0)
  await Promise.all([call('release'),call('release','local')])
  assert.equal(mock.stops,1)
})

test('local host can authorize and restore but cannot initiate takeover',async t=>{
  const {call,mock}=setup(t)
  await assert.rejects(call('takeover','local'),{statusCode:403})
  assert.equal(mock.starts,0)
  await call('takeover')
  await call('release','local')
  assert.equal(mock.stops,1)
})

for(const action of ['release','revoke']) test(action+' waits for a pending start to restore',async t=>{
  const {call,mock,takeover}=setup(t)
  let ready,restored
  mock.delay=new Promise(resolve=>{ready=resolve})
  mock.restoring=new Promise(resolve=>{restored=resolve})
  const pending=call('takeover')
  await setImmediate()
  assert.equal(mock.starts,1)
  let finished=false
  const restore=call(action,'local','phone').then(()=>{finished=true})
  await setImmediate()
  assert.equal(finished,false)
  ready()
  const rejected=assert.rejects(pending,{statusCode:action==='revoke'?403:409})
  await setImmediate()
  assert.equal(mock.stops,1)
  assert.equal(finished,false)
  restored()
  await rejected
  await restore
  assert.equal(mock.stops,1)
  assert.equal(takeover.active,false)
})

for(const change of ['revoke','account','identity']) test('lease ends after access changes via '+change,async t=>{
  const {call,mock,tick}=setup(t)
  await call('takeover')
  mock.status=snapshot(virtual('a'))
  await tick()
  if(change==='revoke') await call('revoke','local','phone')
  if(change==='account') mock.allowed=false
  if(change==='identity') mock.identity='other'
  if(change==='revoke') assert.equal(mock.stops,1)
  await tick()
  assert.equal(mock.touches,1)
  assert.equal(mock.stops,1)
})

test('unexpected helper exit clears active state and reports the restoration failure',async t=>{
  const {call,mock,tick}=setup(t)
  await call('takeover')
  mock.exit('ready\nerror restore failed\n')
  await setImmediate()
  await tick()
  const {takeover}=await call()
  assert.equal(takeover.active,false)
  assert.equal(takeover.reason,'restore failed')
  assert.equal(mock.touches,0)
})

test('landscape uses the real main display without AX or virtual screen preparation',async t=>{
  const {call,mock,tick}=setup(t,true)
  mock.status={...snapshot(),displays:[display]}
  mock.mode=[1600,900,3440,1440]
  mock.permission={available:false,needsPermission:true}
  const {desktop}=await call()
  assert.equal(desktop.url,origin+'/display/'+display.id)
  assert.deepEqual(desktop.landscape,{width:1600,height:900})
  assert.equal(mock.starts,0)
  await assert.rejects(call('landscape','local'),{statusCode:403})
  const started=await call('landscape')
  assert.equal(started.url,desktop.url)
  assert.deepEqual(mock.desktop,desktop)
  assert.deepEqual(mock.operations,[])
  await assert.rejects(call('takeover'),{statusCode:409})
  mock.status=snapshot({id:1,displayId:display.id})
  await tick()
  assert.equal(mock.touches,1)
  mock.status=snapshot(virtual(1))
  await tick()
  assert.equal(mock.stops,1)
})

test('original desktop remains available without a compatible mode',async t=>{
  const {call,mock}=setup(t,true)
  mock.status={...snapshot(),displays:[display]}
  for(const mode of [undefined,[1600,900,1920,1080]]){
    mock.mode=mode
    const {desktop}=await call()
    assert.equal( desktop.url,origin+'/display/'+display.id)
    assert.equal(desktop.landscape,undefined)
    await assert.rejects(call('landscape'),{statusCode:409})
  }
  assert.equal(mock.starts,0)
})

test('adaptive landscape uses the virtual mirror even without a physical 16:9 mode',async t=>{
  const {call,mock,tick,takeover}=setup(t,true)
  mock.status={...snapshot(),displays:[display]}
  assert.equal((await call()).desktop.adaptive,undefined)
  mock.permission={available:true,adaptive:true}
  const {desktop}=await call()
  assert.equal(desktop.adaptive,true)
  assert.equal(desktop.landscape,undefined)
  mock.reads=[]
  const result=await call(adaptive)
  assert.equal(result.url,origin+'/display/virtual')
  assert.deepEqual(mock.operations,[{width:1952,height:900}])
  assert.deepEqual(mock.reads,[origin,result.url])
  assert.equal(mock.adaptive,true)
  assert.equal(mock.desktop,undefined)
  mock.status=snapshot(virtual('viewer'))
  await tick()
  assert.equal(mock.touches,1)
  mock.status=snapshot({id:'viewer',displayId:display.id})
  await tick()
  assert.equal(mock.stops,1)
  assert.equal(mock.cleanups,1)
  assert.equal(takeover.active,false)
})

test('sized requests never fall back to physical landscape or prepare before idle and permission checks',async t=>{
  const {call,mock,takeover}=setup(t,true)
  mock.mode=[1600,900,3440,1440]
  mock.status={...snapshot(),displays:[display]}
  await assert.rejects(call(adaptive),{statusCode:409})
  mock.permission={available:false,adaptive:true,reason:'denied'}
  assert.equal((await call()).desktop.adaptive,undefined)
  await assert.rejects(call(adaptive),{statusCode:403})
  mock.permission={available:true,adaptive:true}
  for(const patch of [{screenRecording:false},{accessibility:false},snapshot(virtual(1)),{sessions:undefined}]){
    mock.status={...snapshot(),...patch}
    await assert.rejects(call(adaptive),{statusCode:409})
  }
  assert.deepEqual(mock.operations,[])
  assert.equal(mock.starts,0)
  assert.equal(takeover.active,false)
})

for(const failure of ['session','cancel','host','helper']) test('adaptive preparation rolls back on '+failure,async t=>{
  const {call,mock,takeover}=setup(t,true)
  mock.permission={available:true,adaptive:true}
  mock.afterPrepare=()=>{
    if(failure==='session') mock.status=snapshot(virtual(1))
    if(failure==='cancel') mock.closed=true
    if(failure==='host') mock.destination=origin+'/display/'+display.id
    if(failure==='helper') mock.startFailure=Object.assign(Error('failed'),{statusCode:409})
  }
  await assert.rejects(call(adaptive),{statusCode:failure==='cancel'?403:409})
  assert.equal(mock.starts,failure==='helper'?1:0)
  assert.equal(mock.cleanups,1)
  assert.equal(takeover.active,false)
})

for(const phase of ['preparing','starting','active','exited']) test('adaptive cleanup retains exclusive ownership during '+phase,async t=>{
  const {call,mock,takeover}=setup(t,true)
  mock.permission={available:true,adaptive:true}
  let resume,clean
  const delay=new Promise(resolve=>{resume=resolve})
  if(phase==='preparing') mock.preparing=delay
  if(phase==='starting') mock.delay=delay
  mock.cleaning=new Promise(resolve=>{clean=resolve})
  const pending=call(adaptive)
  await setImmediate()
  const started=phase==='active'||phase==='exited'
  const start=started?pending:assert.rejects(pending,{statusCode:409})
  if(phase==='exited') mock.exit('error detached\n')
  let released=false
  const release=call('release','local').then(()=>{released=true})
  await setImmediate()
  resume()
  await setImmediate()
  assert.equal(mock.cleanups,1)
  assert.equal(released,false)
  assert.equal(takeover.active,true)
  await assert.rejects(call(adaptive,'other'),{statusCode:409})
  await assert.rejects(call('prepare'),{statusCode:409})
  clean()
  await Promise.all([start,release])
  assert.equal(takeover.active,false)
  assert.equal(mock.cleanups,1)
  if(phase==='exited') assert.equal((await call()).takeover.reason,'detached')
})

test('a failed cleanup is reported on release and subsequent status',async t=>{
  const {call,mock,takeover}=setup(t,true)
  mock.permission={available:true,adaptive:true}
  mock.cleanupFailure=Error('virtual display still present')
  await call(adaptive)
  await assert.rejects(call('release'),/virtual display still present/)
  assert.match((await call()).takeover.reason,/virtual display still present/)
  assert.equal(mock.cleanups,1)
  assert.equal(takeover.active,false)
})

test('revocation during adaptive startup still finishes cleanup without masking the denial',async t=>{
  const {call,mock,takeover}=setup(t,true)
  mock.permission={available:true,adaptive:true}
  let resume
  mock.delay=new Promise(resolve=>{resume=resolve})
  mock.cleanupFailure=Error('check the virtual display')
  const denied=assert.rejects(call(adaptive),{statusCode:403})
  await setImmediate()
  assert.equal(mock.starts,1)
  const revoked=call('revoke','local','phone')
  await setImmediate()
  resume()
  await denied
  assert.match((await revoked).takeover.reason,/check the virtual display/)
  assert.equal(mock.stops,1)
  assert.equal(mock.cleanups,1)
  assert.equal(takeover.active,false)
})

test('only the active Landscape host with protocol 1 replaces both legacy helpers',async()=>{
  const {normalize}=await import('node:path')
  const {landscape}=await import('../src/remote-mac.mjs')
  const official='/Applications/TailRemote.app/Contents/MacOS/TailRemote'
  const select=(running,version)=>displayTools(async(file,args)=>{
    if(file==='/bin/ps') return {stdout:running}
    assert.equal(file,'/usr/bin/plutil')
    assert.equal(args.at(-1),normalize(landscape.replace('/MacOS/TailRemote','/Info.plist')))
    return {stdout:JSON.stringify({TailRemoteWorkspaceDisplayVersion:version})}
  },()=>true)
  const old=await select(landscape)
  assert.match(old.bundle,/TailAgentTakeover\.app$/)
  assert.match(old.wide,/TailAgentLandscape$/)
  assert.deepEqual(await select(official,1),old)
  assert.deepEqual(await select(landscape,1),{
    bundle:landscape.split('/Contents/')[0],wide:landscape,
    portraitArgs:['workspace-display','portrait'],wideArgs:['workspace-display','landscape']
  })
  await assert.rejects(select(landscape,2),/不兼容/)
  await assert.rejects(select(landscape+'\n'+official,1),/同时运行/)
  await assert.rejects(select('',1),/请先/)
})
