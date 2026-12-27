import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate as tick} from 'node:timers/promises'
import {createPlatforms as main} from '../src/platforms.mjs'
import {createPlatforms as companion} from '../platform-companion/src/platforms.mjs'

for(const [name,createPlatforms] of Object.entries({main,companion})){
  async function setup(t,platform,client){
    const workspace=await mkdtemp(join(tmpdir(),'platform-mock-'))
    const entry=platform==='hermes'?{desktop:{}}:{}
    const api=createPlatforms({workspace,home:workspace,discover:async()=>({[platform]:entry}),
      makeClient:options=>client(options,workspace)})
    t.after(async()=>{
      try{await api.close()}finally{await rm(workspace,{recursive:true,force:true})}
    })
    const base='/platforms/'+platform
    const call=(path='/activity',data,owner='owner')=>api.request(base+path,data,owner)
    await assert.rejects(call(),{statusCode:403})
    const list=await call('',{action:'connect'})
    const {epoch}=list
    const path='/'+list.rows[0].id
    const act=(action,body={})=>call(path,{action,epoch,...body})
    return {call,act,path,list,epoch,api}
  }

  test(name+' ACP replay, activity, shared reply tokens, cancellation and uncertain outcomes',async t=>{
    let emit,finish,cancels=0,sends=0
    const {call,act,path,epoch}=await setup(t,'deepseek',({onEvent},cwd)=>{
      emit=update=>onEvent('session/update',{sessionId:'one',update})
      return {
        start:async()=>({protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}}),
        close:async()=>{},cancelSession:async()=>{cancels++},
        async request(method){
          if(method==='session/list')return {sessions:[{sessionId:'one',cwd}]}
          if(method==='session/load')return emit({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'old'}})
          if(method==='session/prompt'){
            sends++
            return new Promise(resolve=>{finish=resolve})
          }
          assert.fail(method)
        }
      }
    })
    const answer=text=>emit({sessionUpdate:'agent_message_chunk',content:{type:'text',text}})
    const send=async()=>act('send',{revision:(await call(path)).revision,text:'question'})
    const end=async(stopReason='end_turn')=>{finish({stopReason});await tick()}
    assert.equal((await act('open')).unreadReply,undefined)
    await send()
    emit({sessionUpdate:'tool_call',toolCallId:'private',title:'secret'})
    emit({sessionUpdate:'tool_call',toolCallId:'two'})
    emit({sessionUpdate:'tool_call_update',toolCallId:'two',status:'failed'})
    const progress=await call(path)
    assert.equal(progress.phase,'正在使用工具')
    assert.equal((await call()).rows[0].running,true)
    assert.equal((await call('')).rows[0].running,true)
    assert.deepEqual(progress.activity.map(t=>t.state),['running','failed'])
    assert.ok(!JSON.stringify(progress).includes('secret'))
    answer('   ')
    await end()
    assert.equal((await call()).rows[0].unreadReply,undefined)
    assert.deepEqual((await call(path)).activity.map(t=>t.state),['failed','failed'])
    await send()
    answer('interim')
    emit({sessionUpdate:'tool_call',toolCallId:'interim-tool'})
    emit({sessionUpdate:'tool_call_update',toolCallId:'interim-tool',status:'completed'})
    await end()
    assert.equal((await call()).rows[0].unreadReply,undefined)
    await send()
    answer('first')
    assert.equal((await call()).rows[0].unreadReply,undefined)
    await end()
    const first=(await call()).rows[0].unreadReply
    assert.ok(first)
    assert.equal((await call('')).rows[0].running,false)
    assert.equal((await call(path)).unreadReply,first)
    await send()
    answer('second')
    await end()
    const {unreadReply:next,revision}=await call(path)
    assert.notEqual(next,first)
    await assert.rejects(call(path,{action:'read',epoch:'wrong',reply:next}))
    await assert.rejects(call(path,{action:'read',epoch,reply:next},'other'),{statusCode:403})
    assert.deepEqual(await act('read',{reply:first}),{ok:true})
    assert.equal((await call()).rows[0].unreadReply,next)
    for(let i=0;i<2;i++)assert.deepEqual(await act('read',{reply:next}),{ok:true})
    assert.equal((await call(path+'/'+revision)).unreadReply,undefined)
    const {runId}=await send()
    await assert.rejects(act('cancel',{runId:'stale'}))
    const cancelled=await act('cancel',{runId})
    assert.equal(cancelled.phase,'正在停止')
    assert.equal(cancelled.runId,undefined)
    await assert.rejects(act('cancel',{runId}))
    answer('partial')
    await end()
    assert.equal(cancels,1)
    assert.equal((await call()).rows[0].unreadReply,undefined)
    await send()
    answer('uncertain')
    await end('max_tokens')
    assert.equal((await call()).rows[0].unreadReply,undefined)
    await send()
    answer('uncertain')
    finish({})
    await tick()
    assert.equal((await call()).rows[0].unreadReply,undefined)
    await assert.rejects(send())
    assert.equal(sends,7)
  })

  test(name+' Hermes completion is tied to a local submit and a visible answer, including off-screen runs',async t=>{
    let now=10000
    t.mock.method(Date,'now',()=>now)
    let current,reads=0,opens=0,cancels=0
    const history=[{role:'answer',text:'old'}]
    const {call,act,path,epoch}=await setup(t,'hermes',()=>({
      start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,{sid,cursor,expected,revision}){
        if(method==='catalog')return cursor?{rows:[{sessionId:'second'}]}:{rows:[{sessionId:'first'}],cursor:'page2'}
        if(method==='activity')return {rows:[{sessionId:'second',running:true}]}
        if(method==='open'){
          opens++
          current={sessionId:sid,completedAdmission:'old',messages:history,revision:1}
        }
        if(method==='send'){
          current={sessionId:sid,submittedAdmission:'local',admission:'local',owned:true,running:true,revision:2,messages:history}
        }
        if(method==='read'){
          reads++
          if(revision===current.revision)return {unchanged:true}
        }
        if(method==='cancel'){
          assert.equal(expected,'local')
          cancels++
          return {...current,cancelAccepted:true}
        }
        return current
      }
    }))
    assert.equal((await act('open')).unreadReply,undefined)
    const started=await act('send',{text:'question',revision:1})
    assert.ok(started.runId)
    assert.ok(!JSON.stringify(started).includes('local'))
    assert.equal((await call()).more,true)
    assert.equal((await call('',{action:'more',epoch})).rows.length,2)
    now+=20000
    const completed={sessionId:'first',revision:3,owned:false,running:false,
      messages:[...history,{role:'answer',text:'new'}],completedAdmission:'local',terminalAdmission:'local'}
    current=completed
    // The preceding workspace poll and pagination have already read the session.
    await tick()
    const beforeOverview=reads
    assert.equal((await call('')).rows[0].running,true)
    await tick()
    assert.equal(reads,beforeOverview)
    await call()
    await tick()
    assert.ok(reads>beforeOverview)
    const updated=await call()
    assert.equal(updated.rows.length,2)
    assert.equal(updated.rows[1].running,true)
    assert.equal(updated.rows[0].running,false)
    assert.deepEqual((await call('')).rows.map(row=>row.running),[false,true])
    const token=updated.rows[0].unreadReply
    assert.ok(token)
    assert.equal((await call(path)).unreadReply,token)
    current={...completed,messages:history,completedAdmission:undefined}
    assert.equal((await call(path)).unreadReply,undefined)
    current=completed
    assert.equal((await call(path)).unreadReply,undefined)
    await act('read',{reply:token})
    assert.equal((await call(path+'/3')).unreadReply,undefined)
    assert.equal((await call()).rows[0].unreadReply,undefined)
    const next=await act('send',{text:'another',revision:3})
    await assert.rejects(act('cancel',{runId:started.runId}))
    assert.equal((await act('cancel',{runId:next.runId})).phase,'正在停止')
    await assert.rejects(act('cancel',{runId:next.runId}))
    current={...completed,stop:'cancelled'}
    assert.equal((await call(path)).unreadReply,undefined)
    assert.equal(cancels,1)
    assert.equal(opens,1)
    assert.ok(reads>0)
  })

  test(name+' a detail GET does not starve slower Hermes catalog updates',async t=>{
    let release,now=1000
    t.mock.method(Date,'now',()=>now)
    const {act,call,path}=await setup(t,'hermes',()=>({
      start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,{sid}){
        if(method==='catalog'){
          if(now>1000)await new Promise(resolve=>{release=resolve})
          return {rows:[{sessionId:'first'},{sessionId:'other',running:now>1000}]}
        }
        if(method==='open'||method==='read')return {sessionId:sid,revision:1,running:false}
        assert.fail(method)
      }
    }))
    await act('open')
    now+=12000
    await call()
    await call(path+'/1')
    release()
    await tick()
    assert.equal((await call()).rows[1].running,true)
  })

  test(name+' only the activity GET refreshes unpaged metadata without opening external sessions',async t=>{
    let now=10000,catalogs=0
    t.mock.method(Date,'now',()=>now)
    const {call}=await setup(t,'hermes',()=>({
      start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method){
        assert.equal(method,'catalog')
        const active=++catalogs>1
        return {rows:[{sessionId:'first',pinned:active,running:active}]}
      }
    }))
    await call()
    assert.equal(catalogs,1)
    now+=12000
    assert.equal((await call('')).rows[0].running,false)
    await assert.rejects(call('/activity',undefined,'other'),{statusCode:403})
    await assert.rejects(call('/activity',{action:'connect'}))
    await tick()
    assert.equal(catalogs,1)
    await call()
    await tick()
    const row=(await call()).rows[0]
    assert.equal(row.running,true)
    assert.equal(row.pinned,true)
    assert.equal(row.unreadReply,undefined)
    assert.equal(catalogs,2)
  })

  test(name+' Hermes handles immediate terminal receipts and requires matching visible completion',async t=>{
    let current
    const {call,act,path}=await setup(t,'hermes',()=>({
      start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,{sid}){
        if(method==='catalog')return {rows:[{sessionId:'first'}]}
        if(method==='open')return {sessionId:sid,revision:1}
        if(method==='send')return {sessionId:sid,revision:2,submittedAdmission:'local',running:false}
        if(method==='read')return current
        assert.fail(method)
      }
    }))
    await act('open')
    await act('send',{text:'question',revision:1})
    current={sessionId:'first',revision:3,messages:[{role:'answer',text:'old'}],completedAdmission:'other'}
    assert.equal((await call(path)).unreadReply,undefined)
    current={...current,completedAdmission:'local',messages:[{role:'answer',text:'  '}]}
    assert.equal((await call(path)).unreadReply,undefined)
    current={...current,messages:[{role:'answer',text:'new'}],terminalAdmission:'local'}
    const result=await call(path)
    assert.ok(result.unreadReply)
    assert.ok(!JSON.stringify(result).includes('local'))
    await act('read',{reply:result.unreadReply})
    assert.equal((await call(path)).unreadReply,undefined)
  })

  test(name+' Hermes rejects duplicate stops and restores permission after a manual check',async t=>{
    let current,cancels=0
    const {call,act,path}=await setup(t,'hermes',()=>({
      start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,{sid,expected}){
        if(method==='catalog')return {rows:[{sessionId:'first'}]}
        if(method==='open'&&!current)return {sessionId:sid,revision:1}
        if(method==='send')current={sessionId:sid,revision:2,admission:'local',running:true,owned:true}
        if(method==='cancel'){
          assert.equal(expected,'local')
          if(++cancels===1)return {refusal:'permission_denied'}
          if(cancels===2)throw Error('timeout')
          current={sessionId:sid,revision:3,completedAdmission:'local',messages:[{role:'answer',text:'finished'}]}
          return {conflict:true}
        }
        return current
      }
    }))
    await act('open')
    const {runId}=await act('send',{text:'question',revision:1})
    await assert.rejects(act('cancel',{runId}))
    assert.equal((await call(path)).runId,runId)
    await assert.rejects(act('cancel',{runId}))
    assert.equal((await call(path)).runId,undefined)
    await assert.rejects(act('cancel',{runId}))
    assert.equal(cancels,2)
    assert.equal((await act('open')).runId,runId)
    await assert.rejects(act('cancel',{runId}))
    assert.ok((await call(path)).unreadReply)
    assert.equal(cancels,3)
  })

  test(name+' Hermes alias shares run, stop and unread state, and a new turn supersedes an old token',async t=>{
    let current,turn=0,cancels=0
    const {call,act,path,epoch,list}=await setup(t,'hermes',()=>({
      start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,{sid,expected}){
        if(method==='catalog')return {rows:[{sessionId:'one',title:'one'},{sessionId:'two',title:'two'}]}
        if(method==='send')current={revision:++turn+1,admission:'turn'+turn,owned:true,running:true}
        if(method==='cancel'){
          assert.equal(expected,'turn2')
          cancels++
          current={revision:4,stop:'cancelled',running:false,activity:[{name:'工具',state:'running'}]}
        }
        return {sessionId:sid,canonicalSessionId:'canonical',revision:1,...current}
      }
    }))
    const alias='/'+list.rows[1].id
    await act('open')
    const first=await act('send',{text:'first',revision:1})
    const other=await call(alias,{action:'open',epoch})
    assert.equal(other.title,'two')
    assert.equal(other.runId,first.runId)
    assert.ok(!JSON.stringify(other).includes('canonical'))
    current={revision:3,completedAdmission:'turn1',messages:[{role:'answer',text:'reply'}]}
    const completed=await call(alias)
    assert.ok(completed.unreadReply)
    assert.equal((await call(path)).unreadReply,completed.unreadReply)
    assert.equal((await call()).rows[0].unreadReply,completed.unreadReply)
    const next=await act('send',{text:'next',revision:3})
    assert.notEqual(next.runId,first.runId)
    await assert.rejects(call(alias,{action:'cancel',epoch,runId:first.runId}))
    const final=await call(alias,{action:'cancel',epoch,runId:next.runId})
    assert.equal(final.activity[0].state,'failed')
    assert.equal(cancels,1)
    assert.equal((await call(path)).unreadReply,undefined)
    assert.equal((await call()).rows.some(r=>r.unreadReply),false)
  })

  test(name+' Hermes GET preserves foreground requests and ignores stale background results',async t=>{
    let resolveRead,resolveCancel,reads=0
    const {call,act,path,api}=await setup(t,'hermes',()=>({
      start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,{sid}){
        if(method==='catalog')return {rows:[{sessionId:'first'}]}
        if(method==='open')return {sessionId:sid,revision:1}
        if(method==='send')return {sessionId:sid,revision:2,owned:true,running:true,admission:'first'}
        if(method==='read'){
          reads++
          return new Promise(resolve=>{resolveRead=resolve})
        }
        if(method==='cancel')return new Promise(resolve=>{resolveCancel=resolve})
        assert.fail(method)
      }
    }))
    await act('open')
    const {runId}=await act('send',{revision:1,text:'question'})
    await Promise.all([call(),call()])
    assert.equal(reads,1)
    const stopping=act('cancel',{runId})
    await tick()
    assert.equal((await call()).rows[0].running,true)
    resolveRead({sessionId:'first',revision:3,completedAdmission:'first',messages:[{role:'answer',text:'stale'}]})
    await tick()
    assert.equal(api.busy(),true)
    resolveCancel({sessionId:'first',revision:4,stop:'cancelled',running:false})
    await stopping
    assert.equal((await call()).rows[0].unreadReply,undefined)
    assert.equal(api.busy(),false)
    assert.equal((await call()).rows[0].running,false)
  })
}
