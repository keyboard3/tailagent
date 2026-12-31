import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

for(const [name,base] of [['main','../src'],['companion','../platform-companion/src']]){
  const {discoverPlatforms}=await import(base+'/platform-discovery.mjs')
  const {createPlatforms}=await import(base+'/platforms.mjs')
  const path='/platforms/antigravity'
  const home=tmpdir()
  const agy=join(home,'.local','bin','agy')
  const options={platform:'darwin',home,env:{HOME:home,PATH:'/workspace',SECRET:'private'}}
  const discover=()=>discoverPlatforms({...options,available:async file=>file===agy})
  test(name+' discovers only the installed agy CLI and runs ACP with telemetry disabled',async()=>{
    const {antigravity}=await discover()
    assert.equal(antigravity.executable,agy)
    assert.deepEqual(antigravity.acpArgs,['acp','--disable-telemetry'])
    assert.equal(antigravity.env.SECRET,undefined)
    const other=await discoverPlatforms({...options,available:async file=>file==='/workspace/agy'})
    assert.equal(other.antigravity,undefined)
  })
  test(name+' discovers the Windows agy executable in LocalAppData',async()=>{
    const local=join(home,'CustomLocal')
    const executable=join(local,'agy','bin','agy.exe')
    const found=await discoverPlatforms({platform:'win32',home,env:{LOCALAPPDATA:local},available:async file=>file===executable})
    assert.equal(found.antigravity.executable,executable)
    assert.deepEqual(found.antigravity.acpArgs,['acp','--disable-telemetry'])
  })
  async function fixture(t,agentCapabilities,load,prompt){
    const workspace=await mkdtemp(join(tmpdir(),'tailagent-agy-'))
    const calls=[]
    const sessionId='private-session'
    const makeClient=({onEvent,onRequest})=>({
      async start(){return {protocolVersion:1,agentCapabilities}},
      async close(){},
      async request(method,params){
        calls.push({method,params})
        if(method==='session/list')return {sessions:[{sessionId,cwd:workspace,title:'History',updatedAt:'2026-10-01T00:00:00Z'}]}
        if(method==='session/new')return {sessionId:'new-session'}
        if(method==='session/load'||method==='session/resume'){
          if(load)return load()
          for(const [role,text] of [['user','hello'],['agent','world']])
            onEvent('session/update',{sessionId,update:{sessionUpdate:role+'_message_chunk',content:{type:'text',text}}})
          return {}
        }
        if(method==='session/prompt'){
          if(prompt)return prompt(onRequest)
          const result=onRequest('session/request_permission',{sessionId,options:[{kind:'allow_once',optionId:'allow'}]})
          assert.deepEqual(result,{outcome:{outcome:'cancelled'}})
          return {stopReason:'end_turn'}
        }
        throw Error('unexpected '+method)
      }
    })
    const api=createPlatforms({workspace,discover,makeClient})
    t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
    assert.deepEqual((await api.request('/platforms',undefined,'device')).installed,['antigravity'])
    const call=(suffix,data,access)=>api.request(path+suffix,data,'device',undefined,access)
    const {epoch,rows}=await call('',{action:'connect'})
    return {call,calls,rows,epoch,workspace,sessionId}
  }
  test(name+' replays agy history and uses the same session for follow-up',async t=>{
    const {call,calls,rows,epoch,workspace,sessionId}=await fixture(t,{loadSession:true,sessionCapabilities:{list:{}}})
    assert.equal(rows[0].title,'History')
    assert.equal(rows[0].updatedAt,Date.parse('2026-10-01T00:00:00Z')/1000)
    assert.ok(!JSON.stringify(rows).includes(sessionId))
    assert.equal((await call('/activity')).rows[0].id,rows[0].id)
    const suffix='/'+rows[0].id
    const opened=await call(suffix,{action:'open',epoch,cwd:'/untrusted'})
    assert.deepEqual(opened.messages,[{role:'user',text:'hello'},{role:'answer',text:'world'}])
    assert.deepEqual(calls[1].params,{sessionId,cwd:workspace,mcpServers:[]})
    await call(suffix,{action:'send',epoch,revision:opened.revision,text:'again'})
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(calls.map(c=>c.method),['session/list','session/load','session/prompt'])
    assert.equal(calls[2].params.sessionId,sessionId)
    assert.equal((await call(suffix)).stop,'end_turn')
  })
  test(name+' refuses failed or redirected agy restoration without creating a new session',async t=>{
    for(const [load,message] of [
      [()=>{throw Object.assign(Error('unknown session'),{rpcCode:-32002})},/Antigravity CLI 无法恢复/],
      [()=>({sessionId:'different'}),/不同的会话/]
    ]){
      const {call,calls,rows,epoch}=await fixture(t,{loadSession:true,sessionCapabilities:{list:{}}},load)
      const suffix='/'+rows[0].id
      await assert.rejects(call(suffix,{action:'open',epoch}),message)
      await assert.rejects(call(suffix,{action:'send',epoch,revision:1,text:'again'}))
      assert.deepEqual(calls.map(c=>c.method),['session/list','session/load'])
    }
  })
  test(name+' enforces the agy approval boundary',async t=>{
    let request,finish
    const {call,epoch}=await fixture(t,{},undefined,onRequest=>{
      request=onRequest
      return new Promise(resolve=>{finish=resolve})
    })
    const created=await call('',{action:'new',epoch})
    const suffix='/'+created.id
    const {runId}=await call(suffix,{action:'send',epoch,revision:created.revision,text:'check'})
    const ask=options=>request('session/request_permission',{
      sessionId:'new-session',toolCall:{toolCallId:'tool',title:'Check project'},options})
    const cancelled={outcome:{outcome:'cancelled'}}
    try{
      assert.deepEqual(await ask([{optionId:'allow-once'}]),cancelled)
      assert.deepEqual(await ask([{kind:'allow_always',optionId:'always'}]),cancelled)
      assert.deepEqual(await ask([{kind:'allow_once',optionId:' '},{kind:'allow_always',optionId:'always'}]),cancelled)
      const once=[{kind:'allow_once',optionId:'specific'}]
      const pending=ask(once)
      const view=await call(suffix)
      if(name==='companion'){
        assert.deepEqual(await pending,cancelled)
        assert.equal(view.permission,undefined)
        return
      }
      const choice={epoch,action:'permission',runId,requestId:view.permission.id,allow:true}
      await assert.rejects(call(suffix,choice,{proxy:true}),{statusCode:403})
      await assert.rejects(call(suffix,{...choice,runId:'stale'}))
      await call(suffix,{...choice,optionId:'forged'})
      assert.deepEqual(await pending,{outcome:{outcome:'selected',optionId:'specific'}})
      const next=ask(once)
      await assert.rejects(call(suffix,choice))
      finish({stopReason:'end_turn'})
      assert.deepEqual(await next,cancelled)
    }finally{
      finish({stopReason:'end_turn'})
      await new Promise(resolve=>setImmediate(resolve))
    }
  })
  test(name+' supports explicit agy session creation without advertising history',async t=>{
    const {call,calls,rows,epoch}=await fixture(t,{})
    assert.deepEqual(rows,[])
    const created=await call('',{action:'new',epoch})
    assert.deepEqual(created.messages,[])
    assert.deepEqual(calls.map(c=>c.method),['session/new'])
  })
}
