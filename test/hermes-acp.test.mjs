import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {setImmediate as flush} from 'node:timers/promises'
import {mkdtemp,rm} from 'node:fs/promises'
import {resolve} from 'node:path'

const content=text=>[{type:'content',content:{type:'text',text}}]
function question(count){
  const title='请选择'
  const choices=Array.from({length:count},(_,i)=>'choice '+i)
  return {
    toolCall:{toolCallId:'clarify-'+count,title,kind:'other',status:'pending',
      content:content(title),rawInput:{question:title,choices}},
    options:[...choices.map((name,i)=>({optionId:'choice-'+i,kind:'allow_once',name})),
      {optionId:'skip',kind:'reject_once',name:'Skip'}]
  }
}
function command(n=1){
  const description='确认命令',command='echo hello'
  return {
    toolCall:{toolCallId:'perm-check-'+n,kind:'execute',status:'pending',title:description+': '+command,
      content:content(description+'\n$ '+command),rawInput:{command,description}},
    options:[{optionId:'allow_once',kind:'allow_once',name:'Allow once'},
      {optionId:'allow_session',kind:'allow_always',name:'Allow for session'},
      {optionId:'allow_always',kind:'allow_always',name:'Allow always'},
      {optionId:'deny',kind:'reject_once',name:'Deny'},
      {optionId:'deny_always',kind:'reject_always',name:'Deny always'}]
  }
}
function declined(frame){
  assert.equal(frame?.error?.code,-32000)
  assert.equal(frame.result,undefined)
}

for(const base of ['../src','../platform-companion/src']){
  const {createPlatforms}=await import(base+'/platforms.mjs')
  const {createOwnerClient}=await import(base+'/owner-client.mjs')
  async function fixture(t,replay){
    const workspace=await mkdtemp(resolve('.tmp/hermes-acp-'))
    const sessionId='sid'
    const child=Object.assign(new EventEmitter(),{
      pid:42,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()
    })
    const send=frame=>child.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n')
    const frames=new Map()
    let sequence=0,prompt
    function ask(params){
      const id='request-'+(++sequence)
      send({id,method:'session/request_permission',params:{sessionId,...params}})
      return ()=>frames.get(id)
    }
    function update(toolCallId,status){
      send({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId,status}}})
    }
    function finish(stopReason='end_turn'){
      send({id:prompt,result:{stopReason}})
      prompt=undefined
    }
    child.stdin.on('data',data=>{
      const {id,method,params,...response}=JSON.parse(data)
      if(!method)return frames.set(id,response)
      if(method==='session/prompt'){prompt=id;return}
      if(method==='session/cancel')return finish('cancelled')
      if(method==='session/load'&&replay)replay(ask)
      const result={
        initialize:{protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}},
        'session/list':{sessions:[{sessionId,cwd:workspace,title:'test'}]},
        'session/load':{}
      }[method]
      send({id,result})
    })
    child.stdin.once('end',()=>child.emit('exit',0,null))
    const api=createPlatforms({workspace,discover:async()=>({hermes:{executable:'mock',acpArgs:['acp']}}),
      makeClient:config=>createOwnerClient({...config,spawnProcess:()=>child})})
    t.after(async()=>{
      if(prompt!==undefined)finish()
      await flush()
      await api.close()
      await rm(workspace,{recursive:true,force:true})
    })
    const path='/platforms/hermes'
    const {rows,epoch}=await api.request(path,{action:'connect'},'device')
    const view=(data,access={})=>api.request(path+'/'+rows[0].id,data&&{epoch,...data},'device',undefined,access)
    const opened=await view({action:'open'})
    const start=async()=>{
      const {revision}=await view()
      return view({action:'send',text:'test',revision})
    }
    return {opened,view,start,ask,update,finish,child}
  }

  test(base+' Hermes open, single and multiple choice questions are never skipped or approved',async t=>{
    const replay=[]
    const {opened,view,start,ask}=await fixture(t,send=>{
      for(const count of [0,1,2])replay.push(send(question(count)))
    })
    assert.match(opened.notice,/提问.*原端/)
    assert.equal(opened.permission,undefined)
    const idle=ask(question(1))
    const missing=ask({...question(0),sessionId:'missing'})
    await flush()
    for(const reply of [...replay,idle,missing])declined(reply())
    await start()
    assert.match((await view()).notice,/提问.*原端/)
    for(const count of [0,1,2]){
      const reply=ask(question(count))
      await flush()
      declined(reply())
      const state=await view()
      assert.equal(state.permission,undefined)
      assert.match(state.notice,/提问.*原端/)
    }
  })

  test(base+' Hermes retires question hints at confirmed turn end without a card-close event',async t=>{
    const {view,start,ask,finish}=await fixture(t)
    await start()
    const reply=ask(question(2))
    await flush()
    declined(reply())
    assert.match((await view()).notice,/提问/)
    finish()
    await flush()
    assert.equal((await view()).notice,'')
    await start()
    assert.equal((await view()).notice,'')
  })

  test(base+' Hermes command approvals stay native for direct and proxy clients',async t=>{
    const {view,start,ask,update}=await fixture(t)
    const {runId}=await start()
    const reply=ask(command())
    await flush()
    declined(reply())
    for(const access of [{},{proxy:true}]){
      const state=await view(undefined,access)
      assert.equal(state.permission,undefined)
      assert.match(state.notice,access.proxy?/直连/:/待确认事项.*原端/)
      assert.doesNotMatch(JSON.stringify(state),/echo hello|确认命令|allow_once|等待工具审批/)
      for(const allow of [false,true]){
        await assert.rejects(view({action:'permission',requestId:'stale',runId,allow},access),
          {statusCode:access.proxy?403:409})
      }
    }
    update('perm-check-1','completed')
    assert.equal((await view()).tools,0)
    update('actual-tool','completed')
    assert.deepEqual((await view()).activity,[{name:'调用工具',state:'done'}])
  })

  test(base+' Hermes incomplete, ambiguous and unsupported requests stay at the source',async t=>{
    const {ask,start,view}=await fixture(t)
    const idle=ask(command(99))
    await start()
    const long=command()
    long.toolCall.rawInput.command='x'.repeat(4097)
    long.toolCall.title='确认命令: '+long.toolCall.rawInput.command
    long.toolCall.content=content('确认命令\n$ '+long.toolCall.rawInput.command)
    const requests=[
      long,
      {toolCall:{...command().toolCall,kind:'edit'},options:command().options},
      {...command(),options:command().options.filter(o=>o.optionId!=='deny')},
      {...command(),options:command().options.filter(o=>o.optionId!=='allow_once')},
      {...command(),options:[...command().options,{optionId:'choice-0',kind:'allow_once'}]},
      {...command(),toolCall:{...command().toolCall,title:'truncated'}},
      {...command(),toolCall:{...command().toolCall,content:content('different')}},
      {...command(),toolCall:{...command().toolCall,rawInput:{command:'hidden'}}}
    ]
    const replies=requests.map((request,i)=>ask({
      ...request,toolCall:{...request.toolCall,toolCallId:'perm-check-'+(i+1)}
    }))
    replies.push(ask({...command(),toolCall:{...command().toolCall,toolCallId:'unknown'}}))
    await flush()
    for(const reply of [idle,...replies])declined(reply())
    const state=await view()
    assert.equal(state.permission,undefined)
    assert.match(state.notice,/原端/)
  })

  test(base+' Hermes same-session requests close independently and block overlapping turns',async t=>{
    const {ask,view,start,update,finish}=await fixture(t)
    await start()
    const replies=[ask(command()),ask(question(2)),ask(command(2))]
    await flush()
    for(const reply of replies)declined(reply())
    assert.match((await view()).notice,/待确认事项和提问/)
    await assert.rejects(start(),{publicMessage:'会话状态已变化，请核对后再发送。'})
    update('perm-check-1','failed')
    assert.match((await view()).notice,/提问和待确认事项/)
    update('perm-check-2','completed')
    const state=await view()
    assert.equal(state.tools,0)
    assert.match(state.notice,/提问/)
    assert.doesNotMatch(state.notice,/待确认事项/)
    update('clarify-2','cancelled')
    assert.equal((await view()).notice,'')
    finish()
    await flush()
    await start()
  })

  test(base+' Hermes stopping the run never answers an approval',async t=>{
    const {ask,start,view}=await fixture(t)
    const {runId}=await start()
    const pending=ask(command())
    await view({action:'cancel',runId})
    await flush()
    declined(pending())
    const stopped=await view()
    assert.equal(stopped.permission,undefined)
    assert.equal(stopped.notice,'')
  })
}
