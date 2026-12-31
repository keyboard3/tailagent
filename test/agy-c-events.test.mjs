import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,rm} from 'node:fs/promises'
import {resolve} from 'node:path'
import {setImmediate as flush} from 'node:timers/promises'

for(const [platform,base] of [['main','../src'],['companion','../platform-companion/src']]){
  const {createPlatforms}=await import(base+'/platforms.mjs')
  async function fixture(t){
    await mkdir('.tmp',{recursive:true})
    const workspace=await mkdtemp(resolve('.tmp/agy-events-'))
    let client,finish,checks=0
    const api=createPlatforms({workspace,discover:async()=>({antigravity:{}}),
      makeClient:opts=>{
        client=opts
        return {
          async start(){return {protocolVersion:1}},async close(){},async cancelSession(){},
          async request(method){
            if(method==='session/new')return {sessionId:'sid'}
            if(method==='session/prompt')return new Promise(resolve=>{finish=()=>resolve({stopReason:'end_turn'})})
            throw Error(method)
          }
        }
      }})
    t.after(async()=>{finish?.();await flush();await api.close();await rm(workspace,{recursive:true,force:true})})
    const access={authorize:async()=>{checks++}}
    const call=(suffix,data,auth=access)=>api.request('/platforms/antigravity'+suffix,data,'device',undefined,auth)
    const {epoch,capabilities}=await call('',{action:'connect'})
    assert.equal(capabilities.liveUpdates,true)
    const proxy={...access,proxy:true}
    assert.equal((await call('',{action:'connect',reuse:true},proxy)).capabilities.liveUpdates,undefined)
    const {id,revision}=await call('',{action:'new',epoch})
    const act=data=>call('/'+id,{epoch,...data})
    const view=await act({action:'send',revision,text:'test'})
    const read=(rev=view.revision,auth)=>call('/'+id+'/'+rev,undefined,auth)
    const emit=update=>client.onEvent('session/update',{sessionId:'sid',update})
    return {view,act,read,emit,proxy,client,finish:()=>finish(),checks:()=>checks}
  }
  test(platform+' waits only on current direct revision and fans out ACP updates',async t=>{
    const {read,view,emit,proxy,checks,finish}=await fixture(t)
    assert.deepEqual(await read(undefined,proxy),{unchanged:true})
    assert.equal((await read(0)).revision,view.revision)
    const reads=[read(),read()]
    await flush()
    assert.equal(checks(),0)
    emit({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'hello'}})
    await flush()
    assert.equal(checks(),2)
    for(const v of await Promise.all(reads))assert.equal(v.messages.at(-1).text,'hello')
    const next=read(view.revision+1)
    await flush()
    emit({sessionUpdate:'usage_update',used:12,size:100})
    assert.equal((await next).info.contextUsed,12)
    const done=read(view.revision+2)
    await flush()
    finish()
    assert.equal((await done).running,false)
    assert.deepEqual(await read(view.revision+3),{unchanged:true})
    assert.equal(checks(),4)
  })
  test(platform+' waiting does not block permission or cancel',async t=>{
    const {view:{runId},act,read,client}=await fixture(t)
    let waiting=read()
    await flush()
    const permission=client.onRequest('session/request_permission',{sessionId:'sid',
      options:[{kind:'allow_once',optionId:'one'}],toolCall:{toolCallId:'a',title:'tool'}})
    const v=await waiting
    if(platform==='main'){
      waiting=read(v.revision)
      await flush()
      await act({action:'permission',runId,requestId:v.permission.id,allow:false})
      assert.equal((await waiting).permission,undefined)
    }
    assert.equal((await permission).outcome.outcome,'cancelled')
    waiting=read((await read(0)).revision)
    await flush()
    await act({action:'cancel',runId})
    assert.equal((await waiting).phase,'正在停止')
  })
  test(platform+' unchanged timeout releases readers and rechecks authorization',async t=>{
    const {read,checks}=await fixture(t)
    const start=performance.now()
    assert.deepEqual(await read(),{unchanged:true})
    assert.ok(performance.now()-start>=380)
    assert.equal(checks(),1)
  })
  test(platform+' rejects a new turn started during authorization',async t=>{
    const {read,finish,act}=await fixture(t)
    let release
    const gate=new Promise(resolve=>{release=resolve})
    const old=assert.rejects(read(undefined,{authorize:()=>gate}),{statusCode:409})
    await flush()
    finish()
    await flush()
    const {revision}=await read(0)
    await act({action:'send',revision,text:'next'})
    release()
    await old
  })
  test(platform+' rejects revoked access and a dead connection after wake',async t=>{
    const {read,client,emit}=await fixture(t)
    const denied=assert.rejects(read(undefined,{authorize:async()=>{throw Error('revoked')}}),/revoked/)
    await flush()
    emit({sessionUpdate:'agent_thought_chunk'})
    await denied
    const disconnected=assert.rejects(read((await read(0)).revision),{statusCode:409})
    await flush()
    client.onExit()
    await disconnected
  })
}
