import {test} from 'node:test'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {createPlatforms as createRelayPlatforms} from '../src/platforms.mjs'
import {createPlatforms as createCompanionPlatforms} from '../platform-companion/src/platforms.mjs'
import {createCompanion} from '../platform-companion/src/server.mjs'

test('Hermes desktop preview binds displayed history to the owner and session',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'hermes-preview-'))
  const api=createRelayPlatforms({workspace,discover:async()=>({hermes:{desktop:{}}}),
    makeClient:()=>({start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method){
        if(method==='catalog')return {rows:[{sessionId:'native',title:'Demo'}]}
        const file=method==='older'?'old':'new'
        return {sessionId:'native',revision:1,messages:[{role:'answer',text:'[file](/'+file+'.md)'}]}
      }})})
  t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
  const base='/platforms/hermes'
  const {epoch,rows:[{id}]}=await api.request(base,{action:'connect'},'owner')
  const preview=(path,owner='owner')=>api.filePreview({platform:'hermes',threadId:id,path},owner)
  await api.request(base+'/'+id,{action:'open',epoch},'owner')
  await assert.rejects(preview('/old.md'))
  await api.request(base+'/'+id,{action:'older',cursor:'page',epoch},'owner')
  for(const path of ['/new.md','/old.md'])assert.deepEqual(await preview(path),{confirm:true,path})
  await assert.rejects(preview('/old.md','other'))
})

test('companion routes authenticated platform overview GETs without an HTTP body',async()=>{
  const host='desktop.example.ts.net:10444'
  const calls=[]
  const {server}=createCompanion({host,identify:async()=>({key:'owner'}),platforms:{
    async request(...args){
      calls.push(args)
      return args[0].endsWith('/activity')?{epoch:'epoch',rows:[]}:{connected:false,scope:'scope',rows:[]}
    }
  }})
  const [handle]=server.listeners('request')
  const url='/api/platforms/hermes'
  const response={
    setHeader(){},
    writeHead(status){this.status=status},
    end(body){this.body=JSON.parse(body)}
  }
  const headers={host,'x-mobile-request':'1'}
  const headersDistinct={host:[host]}
  for(const path of [url,url+'/activity']){
    await handle({method:'GET',url:path,headers:{host},headersDistinct},response)
    assert.equal(response.status,403)
    await handle({method:'GET',url:path,headers,headersDistinct},response)
    assert.equal(response.status,200)
    assert.deepEqual(response.body,path===url?{connected:false,scope:'scope',rows:[]}:{epoch:'epoch',rows:[]})
  }
  const post=Object.assign(Readable.from([Buffer.from('{"action":"connect"}')]),{
    method:'POST',url:url+'/activity',headers:{...headers,origin:'https://'+host,'content-type':'application/json'},headersDistinct
  })
  await handle(post,response)
  assert.ok(response.status>=400)
  assert.deepEqual(calls.map(args=>args.slice(0,3)),[['/platforms/hermes',undefined,'owner'],['/platforms/hermes/activity',undefined,'owner']])
  const answer={action:'answer',epoch:'epoch',questionId:'token',answer:'yes'}
  for(const platform of ['hermes','deepseek']){
    const path='/api/platforms/'+platform+'/'+('x'.repeat(43))
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(answer))]),{
      method:'POST',url:path,headers:{...headers,origin:'https://'+host,'content-type':'application/json'},headersDistinct
    })
    await handle(req,response)
    assert.equal(response.status,platform==='hermes'?200:403)
  }
  assert.equal(calls.length,3)
  assert.deepEqual(calls[2].slice(0,3),[url.slice(4)+'/'+('x'.repeat(43)),answer,'owner'])
  await calls[2][4].authorize()
})

test('relay quarantines a slow platform until exit and then completes the drain',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'platform-drain-'))
  t.after(()=>rm(workspace,{recursive:true,force:true}))
  let exit,starts=0
  const platforms=createRelayPlatforms({workspace,discover:async()=>({deepseek:{}}),
    makeClient({onExit}){
      exit=onExit
      return {
        async start(){starts++;return {protocolVersion:1,agentCapabilities:{sessionCapabilities:{list:{},resume:{}}}}},
        async request(){return {sessions:[]}},
        async close(){throw Error('shutdown timeout')}
      }
    }
  })
  const connect=()=>platforms.request('/platforms/deepseek',{action:'connect'},'owner')
  await connect()
  await assert.rejects(platforms.close(),/shutdown timeout/)
  await assert.rejects(connect(),{statusCode:503})
  assert.equal(starts,1)
  exit()
  await platforms.close()
})

for(const [label,createPlatforms] of [['relay',createRelayPlatforms],['companion',createCompanionPlatforms]]){
  test(`${label} restores a Hermes desktop session by exact id within three extra pages`,async t=>{
    const workspace=await mkdtemp(join(tmpdir(),'hermes-restore-'))
    const calls=[]
    const target=n=>createHash('sha256').update(JSON.stringify(['hermes','gateway',String(n)])).digest('base64url')
    let failure
    const api=createPlatforms({workspace,discover:async()=>({hermes:{desktop:{}}}),
      makeClient:()=>({
        start:async()=>({protocolVersion:1}),close:async()=>{},
        async request(method,{cursor}){
          assert.equal(method,'catalog')
          calls.push(cursor)
          if(failure==='error')throw new Error('catalog unavailable')
          const n=Number(cursor??0)
          return {rows:[{sessionId:String(n),title:'Same title'}],
            cursor:failure==='repeat'?cursor:n<9?String(n+1):undefined}
        }
      })})
    t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
    const base='/platforms/hermes'
    const connect=(n,options={},access={},owner='owner')=>api.request(base,
      {action:'connect',target:target(n),...options},owner,undefined,access)
    const {epoch,rows,more}=await connect(2,{recover:true})
    assert.deepEqual(calls,[undefined,'1','2'])
    assert.deepEqual(rows.map(row=>row.id),[target(0),target(1),target(2)])
    assert.equal(more,true)
    await connect(1)
    await connect(4,{reuse:true},{proxy:true})
    await assert.rejects(connect(4,{}, {},'other'),{statusCode:403})
    assert.equal(calls.length,3)
    const bounded=await connect(6,{reuse:true})
    assert.deepEqual(calls.slice(3),['3','4','5'])
    assert.equal(bounded.more,true)
    assert.deepEqual(bounded.rows.slice(0,3),rows)
    const manual=()=>api.request(base,{action:'more',epoch},'owner')
    assert.equal((await manual()).rows.at(-1).id,target(6))
    failure='error'
    const failed=await connect(9)
    assert.equal(failed.epoch,epoch)
    assert.equal(failed.more,true)
    assert.equal(failed.rows.at(-1).id,target(6))
    failure='repeat'
    const repeated=await connect(9)
    assert.deepEqual(calls.slice(6),['6','7','7'])
    assert.equal(repeated.rows.at(-1).id,target(7))
    assert.equal(repeated.more,true)
    failure=undefined
    assert.equal((await manual()).rows.at(-1).id,target(7))
    const last=await connect(9)
    assert.deepEqual(calls.slice(-3),['7','8','9'])
    assert.equal(last.rows.length,10)
    assert.equal(last.more,false)
  })

  test(`${label} confines Hermes questions to direct gateway details and rechecks answers`,async t=>{
    const workspace=await mkdtemp(join(tmpdir(),'hermes-question-'))
    const calls=[]
    let holdRead,notify,exit,revision=1,waiting=true,waitKind='clarify'
    let question={id:'token',text:'private prompt',choices:['private choice'],native:'private data'}
    let reply=async()=>({answerStatus:'resolved',raw:'private receipt'})
    const api=createPlatforms({workspace,discover:async()=>({hermes:{desktop:{}}}),
      makeClient({onEvent,onExit}){
        notify=onEvent
        exit=onExit
        return {start:async()=>({protocolVersion:1}),close:async()=>{},
          async request(method,params){
            if(method==='catalog')return {rows:[{sessionId:'sid'},{sessionId:'other'},{sessionId:'channel',channel:'chat'}]}
            if(method==='answer'){
              calls.push(params)
              return reply()
            }
            if(method==='read'&&holdRead)await holdRead()
            if(method==='read'&&params.revision===revision)return {unchanged:true,question}
            return {sessionId:params.sid,revision,running:true,owned:false,messages:[],waiting,waitKind,question}
          }}
      }})
    t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
    const base='/platforms/hermes'
    const {epoch,rows:[{id},{id:other},{id:channel}]}=await api.request(base,{action:'connect'},'owner')
    const path=base+'/'+id
    const direct={authorize:async()=>{}}
    const request=(data,access=direct,target=path)=>api.request(target,data,'owner',undefined,access)
    const open={action:'open',epoch}
    const answer={action:'answer',epoch,questionId:question.id,answer:'  yes  '}
    const stale={answerStatus:'stale'}
    assert.deepEqual(await request(answer),stale)
    assert.equal((await request(open,{...direct,proxy:true})).question,undefined)
    assert.equal((await request(open,{},path)).question,undefined)
    assert.equal((await request(open,direct,base+'/'+channel)).question,undefined)
    assert.deepEqual((await request(open)).question,{id:'token',text:'private prompt',choices:['private choice']})
    assert.deepEqual(await request(undefined,direct,path+'/1'),{unchanged:true})
    assert.equal((await request(undefined,{proxy:true})).question,undefined)
    for(const suffix of ['', '/activity']){
      assert.doesNotMatch(JSON.stringify(await request(undefined,direct,base+suffix)),/private|token|question/)
    }
    for(const access of [{...direct,proxy:true},{}]){
      await assert.rejects(request(answer,access),{statusCode:403})
    }
    await assert.rejects(request(answer,direct,base+'/'+channel),{statusCode:403})
    assert.deepEqual(await request(answer,direct,base+'/'+other),stale)
    assert.deepEqual(await request({...answer,epoch:'old'}),stale)
    assert.deepEqual(await request({...answer,questionId:'old'}),stale)
    for(const value of ['', '  ', 123, 'a'.repeat(16385), 'a\0', '\ud800']){
      await assert.rejects(request({...answer,answer:value}),{statusCode:400})
    }
    await assert.rejects(request({...answer,extra:true}),{statusCode:400})
    await assert.rejects(request(answer,{authorize:async()=>{throw Object.assign(Error('denied'),{publicMessage:'denied',statusCode:403})}}),{statusCode:403})
    assert.deepEqual(await request(answer,{authorize:async()=>{
      notify('session/activity',{sessionId:'sid',revision:++revision,running:true,waiting:false})
    }}),stale)
    assert.deepEqual(calls,[])
    for(waitKind of ['approval','mixed','unknown','clarify']){
      waiting=waitKind!=='clarify'
      assert.equal((await request(open)).question,undefined)
    }
    waiting=true
    assert.equal((await request(open)).question.id,question.id)
    const pending=Promise.withResolvers()
    const started=Promise.withResolvers()
    const reading=Promise.withResolvers(),release=Promise.withResolvers()
    holdRead=async()=>{reading.resolve();await release.promise}
    const poll=request(undefined,direct,path+'/'+revision)
    await reading.promise
    assert.deepEqual(await request(answer),{answerStatus:'busy'})
    release.resolve()
    await poll
    holdRead=undefined
    notify('session/activity',{sessionId:'sid',revision:++revision,running:true,waiting:true,waitKind:'clarify'})
    assert.deepEqual(await request(answer),{answerStatus:'busy'})
    assert.equal((await request(undefined,direct,path+'/'+revision)).question.id,question.id)
    assert.deepEqual(calls,[])
    const first=request(answer,{authorize:async()=>{started.resolve();await pending.promise}})
    await started.promise
    assert.deepEqual(await request(answer),{answerStatus:'unknown'})
    pending.resolve()
    assert.deepEqual(await first,{answerStatus:'resolved'})
    assert.deepEqual(calls,[{sid:'sid',questionId:'token',answer:'  yes  '}])
    // An unchanged revision must still force a full read after a receipt.
    assert.equal((await request(undefined,direct,path+'/'+revision)).question.id,question.id)
    assert.deepEqual(await request(answer),stale)
    for(const status of ['already_resolved','stale','unknown','invalid','lost']){
      question={...question,id:status}
      revision++
      await request(open)
      reply=async()=>{
        if(status==='lost')throw Error('lost receipt')
        return {answerStatus:status,raw:'private receipt'}
      }
      const data={...answer,questionId:status,answer:'a'.repeat(16384)}
      assert.deepEqual(await request(data),{answerStatus:['lost','invalid'].includes(status)?'unknown':status})
      await request(undefined,direct,path+'/'+revision)
      assert.deepEqual(await request(data),stale)
    }
    assert.equal(calls.length,6)
    question={...question,id:'last'}
    revision++
    await request(open)
    assert.deepEqual(await request({...answer,questionId:'last'},{authorize:async()=>exit()}),stale)
    assert.equal(calls.length,6)
  })

  test(`${label} rejects Hermes answers on ACP connections`,async t=>{
    const workspace=await mkdtemp(join(tmpdir(),'hermes-acp-answer-'))
    const api=createPlatforms({workspace,discover:async()=>({hermes:{}}),
      makeClient:()=>({
        start:async()=>({protocolVersion:1,agentCapabilities:{sessionCapabilities:{list:{}}}}),
        close:async()=>{},
        async request(method){
          assert.equal(method,'session/list')
          return {sessions:[{sessionId:'sid',cwd:workspace}]}
        }
      })})
    t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
    const base='/platforms/hermes'
    const {epoch,rows:[{id}]}=await api.request(base,{action:'connect'},'owner')
    await assert.rejects(api.request(base+'/'+id,{action:'answer',epoch,questionId:'token',answer:'yes'},
      'owner',undefined,{authorize:async()=>{}}),{statusCode:403})
  })

  test(`${label} reports cached DeepSeek list and live ACP progress within the connected scope`,async t=>{
    const workspace=await mkdtemp(join(tmpdir(),'platform-overview-'))
    t.after(()=>rm(workspace,{recursive:true,force:true}))
    const cwd=join(workspace,'project')
    const calls=[]
    let exit,complete
    const platforms=createPlatforms({workspace,
      async discover(){calls.push('discover');return {deepseek:{env:{DSH_HOME:workspace}}}},
      makeHistory(){return {
        async metadata(rows){
          calls.push('metadata')
          return new Map(rows.map(row=>[row.sessionId,{title:'Historical session',updatedAt:42}]))
        },
        async read(){calls.push('history read');return {messages:[{role:'user',text:'private history'}]}}
      }},
      makeClient({onEvent,onExit}){
        exit=onExit
        return {
          async start(){calls.push('start');return {protocolVersion:1,agentCapabilities:{sessionCapabilities:{list:{},resume:{}}}}},
          async request(method,params){
            calls.push([method,params.cursor])
            if(method==='session/list')return params.cursor
              ? {sessions:[{sessionId:'second-native-id',cwd,title:'Second page'}]}
              : {sessions:[{sessionId:'native-id',cwd,title:'First page'}],nextCursor:'cursor-two'}
            if(method==='session/resume')return {}
            assert.equal(method,'session/prompt')
            onEvent('session/update',{sessionId:'native-id',update:{sessionUpdate:'tool_call',toolCallId:'private-tool-id',rawInput:'private arguments'}})
            return new Promise(resolve=>{complete=resolve})
          },
          async close(){}
        }
      }
    })
    const path='/platforms/deepseek'
    const request=(data)=>platforms.request(path,data,'owner')
    const disconnected=await request()
    assert.deepEqual(disconnected,{connected:false,scope:disconnected.scope,rows:[]})
    assert.deepEqual(calls,[])

    const {epoch,rows}=await request({action:'connect'})
    const [{id}]=rows
    const ownerActivity=JSON.parse(JSON.stringify(await request()))
    assert.deepEqual(ownerActivity,{connected:true,scope:disconnected.scope,rows:[{
      id,title:'Historical session',project:'project',updatedAt:42,running:false
    }]})
    const foreign=await platforms.request(path,undefined,'someone else')
    assert.deepEqual(foreign,{connected:false,scope:foreign.scope,rows:[]})
    assert.notEqual(foreign.scope,disconnected.scope)
    assert.deepEqual(calls,['discover','start',['session/list',undefined],'metadata'])
    await assert.rejects(platforms.request(path+'/activity',undefined,'someone else'),{statusCode:403})
    const poll=()=>platforms.request(path+'/activity',undefined,'owner')
    const live=await poll()
    assert.equal(live.epoch,epoch)
    assert.equal(live.more,true)

    const paged=await request({action:'more',epoch})
    assert.equal(paged.rows.length,2)
    assert.deepEqual(calls.at(-2),['session/list','cursor-two'])
    if(label==='relay'){
      const jump=await request({action:'connect',target:paged.rows[1].id})
      assert.deepEqual(jump.rows,paged.rows)
      assert.deepEqual(calls.at(-2),['session/list','cursor-two'])
    }
    const sessionPath=`${path}/${id}`
    const opened=await platforms.request(sessionPath,{action:'open',epoch},'owner')
    await platforms.request(sessionPath,{action:'send',epoch,revision:opened.revision,text:'private request'},'owner')
    const count=calls.length
    const running=JSON.parse(JSON.stringify(await request()))
    assert.equal((await poll()).rows.find(row=>row.id===id).running,true)
    assert.equal(running.rows.length,2)
    const {updatedAt,...activity}=running.rows.find(row=>row.id===id)
    assert.ok(Number.isFinite(updatedAt)&&updatedAt>42)
    assert.deepEqual(activity,{
      id,title:'Historical session',project:'project',running:true,phase:'正在使用工具',tools:1
    })
    assert.doesNotMatch(JSON.stringify(running),/private|native-id|workspace|sessionId|messages|runId/)
    complete({stopReason:'end_turn'})
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal((await request()).rows.find(row=>row.id===id).running,false)
    assert.equal((await poll()).rows.find(row=>row.id===id).running,false)
    exit()
    assert.deepEqual(await request(),disconnected)
    assert.equal(calls.length,count)
    await platforms.close()
  })

  test(`${label} Hermes gateway detail and overview agree across resolution and reconnect`,async t=>{
    const workspace=await mkdtemp(join(tmpdir(),'hermes-wait-'))
    let revision=0,waiting=true,kind,notify
    const api=createPlatforms({workspace,discover:async()=>({hermes:{desktop:{}}}),
      makeClient({onEvent}){
        notify=onEvent
        return {
          start:async()=>({protocolVersion:1}),close:async()=>{},
          async request(method){
            if(method==='catalog')return {rows:[{sessionId:'private-sid',title:'Demo',running:true}]}
            assert.ok(['open','read'].includes(method))
            return {sessionId:'private-sid',running:true,owned:false,messages:[],
              revision:++revision,waiting,waitKind:kind}
          }
        }
      }})
    t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
    const base='/platforms/hermes'
    const request=(data)=>api.request(base,data,'owner')
    const {epoch,rows:[{id}]}=await request({action:'connect'})
    const path=base+'/'+id
    const view=await api.request(path,{action:'open',epoch},'owner')
    assert.equal(view.waitKind,'unknown')
    for(const [name,label] of [['clarify','回答问题'],['approval','处理审批'],['mixed','回答问题并处理审批'],['private-type','核对待处理事项']]){
      kind=name
      const detail=await api.request(path,undefined,'owner')
      assert.equal(detail.notice,'请在 Hermes 中'+label+'。')
      assert.equal((await request()).rows[0].waitKind,detail.waitKind)
      assert.equal(detail.runId,undefined)
      assert.doesNotMatch(JSON.stringify(detail),/private-/)
    }
    waiting=false
    const settled=await api.request(path,undefined,'owner')
    assert.equal(settled.waitKind,undefined)
    assert.equal(settled.notice,'')
    const stale=notify
    await request({action:'disconnect',epoch})
    await request({action:'connect'})
    stale('session/activity',{sessionId:'private-sid',revision:99,running:true,waiting:true,waitKind:'clarify'})
    assert.equal((await request()).rows[0].attention,undefined)
  })

  test(`${label} reports only public cached Hermes Desktop activity`,async t=>{
    const workspace=await mkdtemp(join(tmpdir(),'platform-overview-'))
    t.after(()=>rm(workspace,{recursive:true,force:true}))
    const calls=[]
    let emit
    const platforms=createPlatforms({workspace,
      async discover(){return {hermes:{desktop:{}}}},
      makeClient({onEvent}){
        emit=onEvent
        return {
          async start(){return {protocolVersion:1}},
          async request(method,params){
            calls.push([method,params.cursor])
            if(method==='catalog')return {rows:[{sessionId:'native-hermes-id',title:'Pinned Hermes session',
              project:'Hermes project',pinned:true,ts:123,running:true}],cursor:params.cursor?undefined:'next'}
            if(method==='open'||method==='read')return {sessionId:'native-hermes-id',running:true,owned:false,
              revision:1,phase:'private phase with absolute path',tools:2,messages:[{role:'answer',text:'private answer'}]}
            assert.fail(`Unexpected gateway call ${method}`)
          },
          async close(){}
        }
      }
    })
    const path='/platforms/hermes'
    const request=(data)=>platforms.request(path,data,'owner')
    const {epoch,rows}=await request({action:'connect'})
    const [{id}]=rows
    assert.deepEqual(JSON.parse(JSON.stringify((await request()).rows)),[{
      id,title:'Pinned Hermes session',project:'Hermes project',updatedAt:123,running:true,pinned:true,phase:'正在处理'
    }])
    const sessionPath=`${path}/${id}`
    await platforms.request(sessionPath,{action:'open',epoch},'owner')
    assert.deepEqual(calls,[['catalog',undefined],['open',undefined]])
    assert.equal((await request()).rows[0].phase,'正在处理')
    const phase='正在读取文件'
    emit('session/activity',{sessionId:'native-hermes-id',revision:2,running:true,phase,tools:2})
    const activity=(await request()).rows[0]
    assert.equal(activity.phase,phase)
    assert.equal(activity.tools,2)
    assert.doesNotMatch(JSON.stringify(activity),/private|native-hermes-id|messages/)
    for(const waitKind of ['clarify','approval','mixed','private',undefined]){
      emit('session/activity',{sessionId:'native-hermes-id',revision:3,running:true,waiting:true,waitKind,question:'private'})
      const pending=(await request()).rows[0]
      assert.equal(pending.attention,'waitingHermes')
      assert.equal(pending.waitKind,!waitKind||waitKind==='private'?'unknown':waitKind)
      assert.doesNotMatch(JSON.stringify(pending),/private|question/)
    }
    await assert.rejects(platforms.request(sessionPath,{action:'send',epoch,text:'stale',revision:1},'owner'),/待办/)
    emit('session/activity',{sessionId:'native-hermes-id',revision:4,running:true,waiting:false})
    emit('session/activity',{sessionId:'native-hermes-id',revision:3,running:true,waiting:true})
    assert.equal((await request()).rows[0].attention,undefined)
    assert.equal((await request()).rows[0].waitKind,undefined)
    emit('session/activity',{sessionId:'native-hermes-id',revision:5,running:false,phase:'',tools:2})
    assert.equal((await request()).rows[0].running,false)
    assert.deepEqual(calls,[['catalog',undefined],['open',undefined]])
    await platforms.request(sessionPath,undefined,'owner')
    assert.equal((await request()).rows[0].running,false)
    await request({action:'more',epoch})
    assert.deepEqual(calls,[['catalog',undefined],['open',undefined],['read',undefined],['catalog','next']])
    await request({action:'disconnect',epoch})
    assert.equal((await request()).connected,false)
    await platforms.close()
  })
}

test('Hermes handoff resolves only a current native target owned by this connection',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'hermes-webapp-'))
  const canonical='20270101_090102_abc123'
  let stamp='a'.repeat(64),revision=0
  const api=createRelayPlatforms({workspace,discover:async()=>({hermes:{desktop:{}}}),
    makeClient:()=>({start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,params){
        if(method==='catalog')return {rows:[{sessionId:'alias',title:'Example'}]}
        const webapp={port:9120,canonical,stamp}
        if(method==='webapp'){assert.equal(params.sid,'alias');return webapp}
        return {sessionId:'alias',canonicalSessionId:canonical,revision:++revision,messages:[],
          waiting:true,running:true,waitKind:'approval',webapp}
      }})})
  t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
  const base='/platforms/hermes'
  const {epoch,rows:[{id}]}=await api.request(base,{action:'connect'},'owner')
  const detail=await api.request(base+'/'+id,{action:'open',epoch},'owner')
  assert.equal(detail.hermesTarget,'session')
  assert.doesNotMatch(JSON.stringify(detail),/abc123|9120|alias|aaaaaaa/)
  const body={epoch,id,ticket:detail.hermesTicket}
  assert.equal(await api.hermesDestination(body,'owner'),'http://127.0.0.1:9120/#/'+canonical+'?profile=default')
  await assert.rejects(api.hermesDestination(body,'other'))
  await assert.rejects(api.hermesDestination({...body,epoch:'old'},'owner'))
  await assert.rejects(api.hermesDestination({...body,ticket:'old'},'owner'))
  stamp='b'.repeat(64)
  await assert.rejects(api.hermesDestination(body,'owner'))
})
