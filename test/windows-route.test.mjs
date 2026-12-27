import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {setImmediate as tick} from 'node:timers/promises'
import {attachServe} from '../src/supervisor.mjs'
import {tailnetHost} from '../src/windows-tailnet.mjs'
import {managedRoute,tailnetOrigin} from '../scripts/windows-route.mjs'

const status={BackendState:'Running',Self:{Online:true,DNSName:'Host.Example.ts.net.'}}
const host='host.example.ts.net:10443'
const executable=()=>'C:/Program Files/Tailscale/tailscale.exe'

test('HTTP probe checks only local Tailscale identity and rejects invalid status',async()=>{
  const run=value=>async(exe,args,options)=>{
    assert.match(exe,/Tailscale[\\/]tailscale.exe$/)
    assert.deepEqual(args,['status','--json'])
    assert.equal(options.timeout,10000)
    return {stdout:JSON.stringify(value)}
  }
  const probe=value=>tailnetOrigin(run(value),executable)
  assert.equal(await probe(status),'https://'+host)
  for(const Self of [{Online:false},{Online:true,DNSName:'bad.example.com'},{Online:'true'}]){
    await assert.rejects(probe({...status,Self}),/MagicDNS/)
  }
  await assert.rejects(probe({...status,BackendState:'Stopped'}),/MagicDNS/)
})

function fixture(options={}){
  const events=new EventEmitter()
  const logs=[]
  const children=[]
  const route=managedRoute((event,details)=>{
    logs.push({event,details})
    events.emit(event,details)
  },{
    backoff:1,
    exe:executable,
    prepare:async()=>({host}),
    launch(exe,args,options){
      assert.match(exe,/Tailscale[\\/]tailscale.exe$/)
      assert.deepEqual(args,['serve','--https=10443','http://127.0.0.1:4327'])
      assert.deepEqual(options,{stdio:'ignore',windowsHide:true})
      const child=Object.assign(new EventEmitter(),{
        pid:123,exitCode:null,signalCode:null,kills:0,
        kill(){this.kills++;return true}
      })
      children.push(child)
      events.emit('launch')
      return child
    },
    ...options
  })
  return {events,logs,children,route}
}

test('worker exit stops only its own Serve and the next worker waits for close',async()=>{
  const first=fixture()
  const worker=new EventEmitter()
  attachServe(worker,first.route)
  worker.emit('message',{type:'listening'})
  worker.emit('message',{type:'listening'})
  await tick()
  const [child]=first.children
  child.emit('spawn')
  assert.equal(await first.route.ready(),true)
  worker.emit('exit',1)
  worker.emit('close',1)
  assert.equal(child.kills,1)
  const next=fixture()
  next.route.start()
  await tick()
  assert.equal(next.children.length,0)
  child.emit('exit',1)
  child.emit('close',1)
  await tick()
  assert.equal(first.children.length,1)
  assert.equal(next.children.length,1)
  next.children[0].emit('spawn')
  assert.equal(await next.route.ready(),true)
  const stopped=next.route.stop()
  next.children[0].emit('close')
  await stopped
})

test('exit retries once, then rechecks conflicts and pins the original host',async()=>{
  let calls=0
  const {route,events,logs,children}=fixture({
    limit:3,
    prepare:async()=>{
      calls++
      if(calls===3)tailnetHost(status,{Foreground:{existing:{TCP:{10443:{}}}}})
      return {host:calls===4?'other.example.ts.net:10443':host}
    }
  })
  const exhausted=once(events,'serve-exhausted')
  route.start()
  await tick()
  children[0].emit('spawn')
  const launched=once(events,'launch')
  children[0].emit('exit',0)
  children[0].emit('close',0)
  await launched
  children[1].pid=undefined
  children[1].emit('error',Error('private stdout'))
  children[1].emit('close',-1)
  assert.deepEqual(await exhausted,[{reason:'identity-changed',failures:4}])
  assert.equal(await route.ready(),true)
  assert.equal(children.length,2)
  assert.equal(calls,4)
  assert.deepEqual(logs.filter(x=>x.event==='serve-retry').map(x=>x.details),[
    {reason:'exit',attempt:1,delayMs:1},
    {reason:'process-error',attempt:2,delayMs:2},
    {reason:'preflight',attempt:3,delayMs:4}
  ])
  assert.doesNotMatch(JSON.stringify(logs),/private|example/)
  await route.stop()
})

test('stop is final before start, during preflight and during backoff',async()=>{
  const early=fixture()
  await early.route.stop()
  early.route.start()
  let release
  const pending=fixture({prepare:()=>new Promise(resolve=>{release=resolve})})
  pending.route.start()
  await tick()
  await pending.route.stop()
  release({host})
  let calls=0
  const waiting=fixture({prepare:async()=>{calls++;throw Error('private')}})
  const retry=once(waiting.events,'serve-retry')
  waiting.route.start()
  await retry
  await waiting.route.stop()
  for(const {route} of [early,pending,waiting])assert.equal(await route.ready(),false)
  await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(calls,1)
  assert.equal(early.children.length+pending.children.length+waiting.children.length,0)
})

test('failed spawn and synchronous kill error stay contained',async()=>{
  let calls=0
  const failed=fixture({limit:0,launch(){calls++;throw Error('private')}})
  failed.route.start()
  await tick()
  assert.equal(calls,1)
  assert.equal(await failed.route.ready(),false)
  assert.deepEqual(failed.logs,[{event:'serve-exhausted',details:{reason:'spawn',failures:1}}])
  const {route,children,logs}=fixture()
  route.start()
  await tick()
  const [child]=children
  child.kill=()=>{
    child.kills++
    child.emit('error',Error('private'))
    return false
  }
  child.emit('error',Error('private'))
  assert.equal(child.kills,1)
  const stopped=route.stop()
  child.emit('close')
  await stopped
  assert.ok(logs.some(x=>x.event==='serve-stop-failed'))
  assert.doesNotMatch(JSON.stringify(logs),/private/)
})

test('first successful spawn resolves readiness and later recovery triggers a new check',async()=>{
  let calls=0,recovered=0
  const {route,events,children,logs}=fixture({
    prepare:async()=>{
      if(++calls===1)throw Error('temporary')
      return {host}
    },
    async onRecovered(){
      recovered++
      throw Error('private')
    }
  })
  const first=once(events,'launch')
  route.start()
  await first
  children[0].emit('spawn')
  assert.equal(await route.ready(),true)
  assert.equal(recovered,0)
  const next=once(events,'launch')
  children[0].emit('exit',1)
  children[0].emit('close',1)
  await next
  const failed=once(events,'serve-recovery-check-failed')
  children[1].emit('spawn')
  await failed
  assert.equal(recovered,1)
  assert.doesNotMatch(JSON.stringify(logs),/private/)
  const stopped=route.stop()
  children[1].emit('close')
  assert.equal(await stopped,true)
})

test('close timeout bounds shutdown and refuses subsequent launches until actual close',async()=>{
  const old=fixture({closeTimeout:5})
  old.route.start()
  await tick()
  const [child]=old.children
  child.emit('spawn')
  const stopped=old.route.stop()
  assert.equal(old.route.stop(),stopped)
  const next=fixture({closeTimeout:5})
  next.route.start()
  assert.equal(await stopped,false)
  assert.equal(await next.route.ready(),false)
  assert.equal(child.kills,1)
  assert.equal(next.children.length,0)
  for(const [item,phase] of [[old,'stop'],[next,'start']]){
    assert.deepEqual(item.logs.at(-1),{event:'serve-close-timeout',details:{phase,timeoutMs:5}})
  }
  child.emit('close')
  next.route.start()
  await tick()
  assert.equal(next.children.length,0)
  await next.route.stop()
  const fresh=fixture()
  fresh.route.start()
  await tick()
  assert.equal(fresh.children.length,1)
  const done=fresh.route.stop()
  fresh.children[0].emit('close')
  await done
})
