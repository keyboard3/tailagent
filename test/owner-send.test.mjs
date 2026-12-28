import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createOwnerSession} from '../src/owner-session.mjs'

async function fixture(t,{cold=false,lock,change,queue=false,malformed=false}={}){
  const dir=await mkdtemp(join(tmpdir(),'relay-send-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const id=randomUUID(),head=randomUUID(),prior=randomUUID(),calls=[]
  const account={userId:'u',sessionId:'s',accountId:'a'}
  let loaded=!cold,checks=0,reads=0,probes=0
  const client={alive:true,pid:71,async request(method,p){
    calls.push([method,p])
    if(method==='thread/read')return {thread:{id,ephemeral:false,status:{type:loaded?'idle':'notLoaded'}}}
    if(method==='thread/turns/list'){
      if(p.itemsView==='full')return {data:[{id:head,status:'completed',items:[{type:'userMessage',clientId:prior}]}]}
      if(malformed)return {data:[],nextCursor:'more'}
      ++reads
      if(change==='closed'&&reads===2)s.event('thread/closed',{threadId:id})
      if(change==='late'&&reads===2)await writeFile(join(dir,'pending-'+id),randomUUID())
      return {data:[{id:change==='head'&&reads===2?randomUUID():head,status:'completed',items:[]}]}
    }
    if(method==='thread/queue/list')return {data:queue&&reads===2?[{}]:[]}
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
  return {send,calls,probes:()=>probes,prior,marker:join(dir,'pending-'+id),s,id,client}
}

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
test('first resume probes before and after, loaded send verifies the unique writer once',async t=>{
  for(const cold of [true,false]){
    const f=await fixture(t,{cold})
    assert.equal((await f.send()).state,'accepted')
    assert.equal(f.probes(),cold?2:1)
    assert.deepEqual(f.calls.filter(([m])=>m==='thread/turns/list').map(([,p])=>[p.limit,p.itemsView]),[[1,'summary'],[1,'summary']])
    assert.equal(f.calls.filter(([m])=>m==='turn/start').length,1)
  }
})
test('abort on a lost lock, disappearing session, stale head, pending queue or identity change',async t=>{
  for(const options of [{lock:[]},{lock:[12]},{lock:[71,12]},{lock:'failed'},{lock:'closed'},{change:'closed'},
    {change:'account'},{change:'head'},{change:'late'},{queue:true},{malformed:true},{cold:true,lock:[12]}]){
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
