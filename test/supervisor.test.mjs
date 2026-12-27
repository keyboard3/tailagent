import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {fork} from 'node:child_process'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {supervise,attachServe} from '../src/supervisor.mjs'

function fixture(){
  const children=[]
  const control=supervise({report:()=>{},retry:20,stable:1500,backoff:3,limit:2,launch(){
    const c=new EventEmitter()
    c.sent=[]
    c.send=packet=>c.sent.push(packet)
    c.pid=children.push(c)
    return c
  }})
  return {control,children,first:children[0]}
}
test('busy worker remains online, restart can be cancelled and happens only after confirmed close',async()=>{
  const {control,children,first}=fixture()
  first.emit('message',{type:'listening'})
  control.request('restart')
  first.emit('message',{type:'busy'})
  assert.equal(control.state().phase,'waiting')
  assert.equal(children.length,1)
  assert.ok(control.request('cancel'))
  await sleep(45)
  assert.equal(first.sent.length,1)
  control.request('restart')
  first.emit('message',{type:'draining'})
  assert.equal(children.length,1)
  first.emit('close',0)
  await sleep(35)
  assert.equal(children.length,2)
  assert.equal(control.state().intent,'')
  children[1].emit('message',{type:'listening'})
  control.request('stop')
  children[1].emit('message',{type:'draining'})
  children[1].emit('close',0)
  assert.equal(await control.done,'stopped')
})
test('startup conflicts and incomplete cleanup do not spawn a second instance',async()=>{
  for(const type of ['listen-failed','blocked','draining']){
    const {control,children,first}=fixture()
    first.emit('message',{type})
    first.emit('close',1)
    assert.equal(await control.done,'failed')
    assert.equal(children.length,1)
  }
})
test('bounded restart after repeated crashes',async()=>{
  let count=0
  const c=supervise({launch(){count++;throw Error('unavailable')},backoff:2,limit:2,report:()=>{}})
  assert.equal(await c.done,'failed')
  assert.equal(count,3)
})
test('real IPC child handles busy, graceful upgrade, crash recovery and stop',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'relay-guard-'))
  const file=join(dir,'service.mjs')
  await writeFile(file,`
    process.on('message',m=>{
      if(m.type==='crash')process.exit(1)
      if(m.type!=='drain')return
      if(process.argv[2]==='first'&&!globalThis.tried){globalThis.tried=true;process.send({type:'busy'});return}
      process.send({type:'draining'},()=>process.exit(0))
    })
    process.send({type:'listening'})
  `)
  let child,boots=0
  const log=[]
  const c=supervise({report:s=>log.push(s.phase),retry:35,backoff:10,launch(){
    child=fork(file,[++boots===1?'first':'next'],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']})
    return child
  }})
  t.after(async()=>{if(child?.connected)child.disconnect();await rm(dir,{force:true,recursive:true})})
  const ready=async()=>{for(let i=0;i<300;i++){if(c.state().phase==='listening')return;await sleep(20)}throw Error('readiness timeout')}
  await ready()
  c.request('restart')
  await ready()
  assert.ok(log.includes('waiting'))
  assert.equal(boots,2)
  const exited=once(child,'close')
  child.send({type:'crash'})
  await exited
  await ready()
  assert.equal(boots,3)
  c.request('stop')
  assert.equal(await c.done,'stopped')
})

test('Serve belongs to one listening worker and closes even on unexpected exit',()=>{
  for(const ready of [false,true]){
    const worker=new EventEmitter()
    const events=[]
    attachServe(worker,{start(){events.push('start')},stop(){events.push('stop')}})
    worker.emit('message',{type:'busy'})
    assert.deepEqual(events,[])
    if(ready){
      worker.emit('message',{type:'listening'})
      worker.emit('message',{type:'listening'})
      assert.deepEqual(events,['start'])
    }
    worker.emit('exit',1)
    worker.emit('message',{type:'listening'})
    worker.emit('close',1)
    assert.deepEqual(events,ready?['start','stop']:[])
  }
})
