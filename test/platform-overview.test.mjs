import {test} from 'node:test'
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
    if(label==='relay'){
      emit('session/activity',{sessionId:'native-hermes-id',revision:3,running:true,waiting:true,question:'private'})
      const pending=(await request()).rows[0]
      assert.equal(pending.attention,'waitingHermes')
      assert.doesNotMatch(JSON.stringify(pending),/private|question/)
      emit('session/activity',{sessionId:'native-hermes-id',revision:4,running:true,waiting:false})
      emit('session/activity',{sessionId:'native-hermes-id',revision:3,running:true,waiting:true})
      assert.equal((await request()).rows[0].attention,undefined)
    }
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
