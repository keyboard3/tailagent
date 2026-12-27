import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {createPlatforms as main} from '../src/platforms.mjs'
import {createPlatforms as companion} from '../platform-companion/src/platforms.mjs'

for(const [name,createPlatforms] of Object.entries({main,companion})){
  async function setup(t,platform,{makeHistory,request,replay=false}){
    const dir=await mkdtemp(join(tmpdir(),'platform-history-'))
    const entry=platform==='hermes'?{desktop:{}}:{env:{DSH_HOME:join(dir,'store')}}
    const client={
      start:async()=>({protocolVersion:1,agentCapabilities:{loadSession:replay,sessionCapabilities:{list:{},resume:{}}}}),
      request,close:async()=>{}
    }
    const api=createPlatforms({discover:async()=>({[platform]:entry}),makeHistory,
      makeClient:()=>client,workspace:dir,home:dir})
    t.after(async()=>{await api.close();await rm(dir,{recursive:true,force:true})})
    const call=(path,data,user='owner')=>api.request('/platforms/'+platform+path,data,user)
    return {dir,call}
  }
  test(name+' enriches only ACP rows, isolates project keys and keeps history separate from live sends',async t=>{
    const calls=[],reads=[]
    let release
    const {dir,call}=await setup(t,'deepseek',{
      makeHistory:root=>{
        assert.equal(root,join(dir,'store'))
        return {
          metadata:async batch=>{
            assert.deepEqual(batch.map(r=>r.sessionId),['one','two'])
            return new Map([['one',{title:'原始标题',updatedAt:12}],['extra',{title:'不可见'}]])
          },
          read:async row=>{
            reads.push(row.sessionId)
            assert.equal(row.cwd,join(dir,'a','demo'))
            return {messages:[{role:'user',text:'旧提问'},{role:'answer',text:'旧回复'}],partial:false}
          }
        }
      },
      request:async(method,args)=>{
        calls.push(method)
        if(method==='session/list')return {sessions:[
          {sessionId:'one',cwd:join(dir,'a','demo')},{sessionId:'two',cwd:join(dir,'b','demo')},
          {sessionId:'relative',cwd:'relative'}]}
        if(method==='session/resume')return {}
        if(method==='session/prompt')return new Promise(resolve=>{release=resolve})
        assert.fail(method)
      }
    })
    const {epoch,rows}=await call('',{action:'connect'})
    assert.equal(rows.length,2)
    assert.equal(rows[0].title,'原始标题')
    assert.equal(rows[0].updatedAt,12)
    assert.equal(rows[0].project,rows[1].project)
    assert.notEqual(rows[0].projectKey,rows[1].projectKey)
    assert.ok(!JSON.stringify(rows).includes('platform-history-'))
    const path='/'+rows[0].id,open={action:'open',epoch,sessionId:'two',cwd:'/untrusted'}
    await assert.rejects(call(path,open,'peer'),{statusCode:403})
    await assert.rejects(call(path,{...open,epoch:'bad'}))
    assert.equal(reads.length,0)
    const result=await call(path,open)
    assert.equal(result.partial,false)
    assert.deepEqual(result.messages.map(m=>m.text),['旧提问','旧回复'])
    assert.deepEqual((await call(path,open)).messages,result.messages)
    assert.deepEqual(reads,['one','one'])
    assert.deepEqual(calls,['session/list'])
    const sent=await call(path,{action:'send',text:'追加',epoch,revision:result.revision})
    assert.deepEqual(sent.messages.map(m=>m.text),['旧提问','旧回复','追加'])
    release({stopReason:'end_turn'})
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(calls,['session/list','session/resume','session/prompt'])
  })

  test(name+' missing local history does not break resume or duplicate native replay',async t=>{
    for(const replay of [false,true]){
      const calls=[]
      let accessed=false
      const {call,dir}=await setup(t,'deepseek',{replay,
        makeHistory:()=>{accessed=true;return {metadata:async()=>{throw Error()},read:async()=>{throw Error()}}},
        request:async method=>{
          calls.push(method)
          if(method==='session/list')return {sessions:[{sessionId:'test',cwd:dir,title:'保留标题'}]}
          return {}
        }
      })
      const {epoch,rows}=await call('',{action:'connect'})
      const view=await call('/'+rows[0].id,{action:'open',epoch})
      assert.equal(view.title,'保留标题')
      assert.equal(view.partial,!replay)
      assert.equal(accessed,!replay)
      assert.deepEqual(calls,['session/list',replay?'session/load':'session/resume'])
    }
  })

  test(name+' rechecks previews before send and drops revoked entries on refresh',async t=>{
    let visible=true,body='old'
    const calls=[]
    const {dir,call}=await setup(t,'deepseek',{
      makeHistory:()=>({metadata:async()=>new Map(),read:async()=>({messages:[{role:'answer',text:body}],partial:false})}),
      request:async method=>{
        calls.push(method)
        assert.equal(method,'session/list')
        return {sessions:visible?Array.from({length:22},(_,i)=>({sessionId:'s'+i,cwd:dir})):[]}
      }
    })
    const {rows,epoch}=await call('',{action:'connect'})
    assert.equal(rows.length,22)
    for(const row of rows)await call('/'+row.id,{action:'open',epoch})
    const path='/'+rows[0].id
    const view=await call(path)
    body='new'
    await assert.rejects(call(path,{action:'send',epoch,text:'never',revision:view.revision}),/历史记录已变化/)
    assert.equal((await call(path)).messages[0].text,'new')
    visible=false
    assert.equal((await call('',{action:'connect'})).rows.length,0)
    await assert.rejects(call(path),{statusCode:404})
    assert.deepEqual(calls,['session/list','session/list'])
  })

  test(name+' older pages require the current view and principal, do not alter live task ownership',async t=>{
    const calls=[]
    const {call}=await setup(t,'hermes',{request:async(method,p)=>{
      calls.push(method)
      if(method==='catalog')return {rows:[{sessionId:'secret',title:'work',project:'demo',ts:80}]}
      if(method==='open')return {sessionId:p.sid,running:true,owned:false,messages:[],revision:2,historyCursor:'edge'}
      if(method==='older'){
        assert.equal(p.sid,'secret')
        return p.cursor==='edge'?{sessionId:p.sid,messages:[{role:'tool',text:'读取文件'}],owned:true,admission:'secret',partial:false}:
          p.cursor==='wrong'?{sessionId:'other',messages:[]}:{conflict:true}
      }
      assert.fail(method)
    }})
    const {epoch,rows}=await call('',{action:'connect'})
    assert.equal(rows[0].updatedAt,80)
    const path='/'+rows[0].id
    const older={action:'older',cursor:'edge',epoch}
    await assert.rejects(call(path,older))
    const first=await call(path,{action:'open',epoch})
    assert.equal(first.historyCursor,'edge')
    await assert.rejects(call(path,older,'other'),{statusCode:403})
    await assert.rejects(call(path,{...older,epoch:'stale'}))
    await assert.rejects(call(path,{...older,cursor:''}))
    assert.deepEqual(calls,['catalog','open'])
    const page=await call(path,older)
    assert.equal(page.id,rows[0].id)
    assert.equal(page.messages[0].text,'读取文件')
    assert.ok(!JSON.stringify(page).includes('secret'))
    await assert.rejects(call(path,{...older,cursor:'wrong'}))
    await assert.rejects(call(path,{...older,cursor:'expired'}))
    await assert.rejects(call(path,{action:'cancel',epoch}))
    assert.deepEqual(calls,['catalog','open','older','older','older'])
  })
}
