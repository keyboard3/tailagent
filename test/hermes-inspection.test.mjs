import {strict as assert} from 'node:assert'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {test} from 'node:test'
import {createPlatforms as main} from '../src/platforms.mjs'
import {createPlatforms as companion} from '../platform-companion/src/platforms.mjs'

const root='/platforms/hermes',principal='a'.repeat(43)
const direct={authorize:async()=>{},notifyAuthorize:async()=>{}}
async function setup(t,create,push){
  const workspace=await mkdtemp(join(import.meta.dirname,'../.tmp/inspection-'))
  const calls=[]
  let callbacks
  const bridge={
    start:async()=>({protocolVersion:1}),
    close:async()=>{},
    async request(method,params){
      if(method==='catalog')return {rows:[{sessionId:'ordinary'},{sessionId:'channel',channel:'Telegram'}]}
      if(method==='open')return {sessionId:params.sid,revision:1,running:false,messages:[]}
      calls.push({method,params})
      return bridge.result
    }
  }
  const api=create({workspace,discover:async()=>({hermes:{desktop:{}}}),
    makeClient(options){callbacks=options;return bridge}})
  if(push)api.setHermesPush(push)
  t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
  const request=(path,data,access=direct,identity=principal)=>api.request(path,data,identity,undefined,access)
  const list=await request(root,{action:'connect'})
  const [path,channel]=list.rows.map(row=>root+'/'+row.id)
  return {request,path,channel,list,callbacks,bridge,calls}
}

for(const [name,create] of Object.entries({main,companion})){
  test(name+' only queries the opened direct Hermes session and filters the result',async t=>{
    const {request,path,channel,list:{epoch},calls,bridge,callbacks}=await setup(t,create)
    const usage={action:'accountUsage',epoch},agents={action:'subagents',epoch}
    await assert.rejects(request(path,agents))
    await request(channel,{action:'open',epoch})
    await assert.rejects(request(channel,usage))
    await request(path,{action:'open',epoch})
    for(const data of [usage,agents]){
      await assert.rejects(request(root,data))
      await assert.rejects(request(path+'/1',data))
      await assert.rejects(request(path,{...data,sid:'other'}))
      await assert.rejects(request(path,{...data,epoch:'old'}))
      await assert.rejects(request(path,data,{...direct,proxy:true}))
      await assert.rejects(request(path,data,{}))
      await assert.rejects(request(path,data,direct,'local'))
      await assert.rejects(request(path,data,direct,'b'.repeat(43)))
    }
    assert.deepEqual(calls,[])
    bridge.result={available:true,lines:['剩余额度 10%'],private:'secret'}
    assert.deepEqual(await request(path,usage),{available:true,lines:['剩余额度 10%']})
    const row={title:'检查',status:'running',id:'sub_1'}
    bridge.result={available:true,rows:[{...row,private:'secret'}],private:'secret'}
    assert.deepEqual(await request(path,agents),{available:true,rows:[row]})
    assert.deepEqual(calls,[usage,agents].map(({action:method})=>({method,params:{sid:'ordinary'}})))
    bridge.result={available:true,rows:[{...row,status:'invalid'}]}
    assert.deepEqual(await request(path,agents),{available:false,rows:[]})
    bridge.result={available:true,lines:['test']}
    let checks=0
    await assert.rejects(request(path,usage,{authorize:async()=>{if(++checks===2)throw Error('revoked')}}),/revoked/)
    await assert.rejects(request(path,usage,{authorize:async()=>callbacks.onExit()}))
    assert.equal(calls.length,4)
  })
}

test('only direct main connections expose notifications, detached checks expire with the connection',async t=>{
  const events=[],released=[]
  let check
  const push={publicKey:'public',
    async configure(p,options,current){
      check=current
      assert.deepEqual(options,{mode:'enable',subscription:{endpoint:'fixture'}})
      return {enabled:true,private:'secret'}
    },
    notify(p,event){events.push(event)},
    release(p){released.push(p.epoch)}
  }
  const {request,list,path,callbacks}=await setup(t,main,push)
  const {epoch}=list
  assert.equal(list.hermesNotifications,'public')
  const data={action:'notifications',epoch,mode:'enable',subscription:{endpoint:'fixture'}}
  for(const access of [{...direct,proxy:true},{authorize:direct.authorize}]){
    assert.equal((await request(root,{action:'connect',reuse:true},access)).hermesNotifications,undefined)
    await assert.rejects(request(root,data,access))
  }
  await assert.rejects(request(path,data))
  await assert.rejects(request(root,{...data,mode:'send'}))
  await assert.rejects(request(root,{...data,secret:'bad'}))
  assert.equal(check,undefined)
  let allowed=true
  assert.deepEqual(await request(root,data,{...direct,notifyAuthorize:async()=>{if(!allowed)throw Error('revoked')}}),{enabled:true})
  await check()
  allowed=false
  await assert.rejects(check(),/revoked/)
  allowed=true
  const noticeEvent={id:'b'.repeat(32),kind:'waiting'}
  const emit=(sessionId,event)=>callbacks.onEvent('session/activity',{sessionId,revision:2,running:true,noticeEvent:event})
  emit('unknown',noticeEvent)
  emit('channel',noticeEvent)
  emit('ordinary',undefined)
  emit('ordinary',{...noticeEvent,kind:'other'})
  emit('ordinary',{...noticeEvent,private:'secret'})
  assert.deepEqual(events,[{...noticeEvent,threadId:list.rows[0].id,epoch}])
  await request(root,{action:'disconnect',epoch})
  await assert.rejects(check())
  emit('ordinary',noticeEvent)
  assert.equal(events.length,1)
  assert.deepEqual(released,[epoch])
})

test('companion routes inspection only to unversioned Hermes sessions',async()=>{
  const {createCompanion}=await import('../platform-companion/src/server.mjs')
  const host='fixture.owner.ts.net:10444',path=root+'/'+principal
  const headers={host,origin:'https://'+host,'content-type':'application/json','x-mobile-request':'1'}
  const calls=[]
  const {server}=createCompanion({host,identify:async()=>({key:principal}),assets:async()=>{},
    platforms:{request:async(route,data)=>{calls.push([route,data.action]);return {}}}})
  const route=server.listeners('request')[0]
  async function post(target,action){
    const response={setHeader(){},writeHead(status){this.status=status},end(){}}
    await route({method:'POST',url:'/api'+target,headers,headersDistinct:{host:[host]},
      async *iterator(){yield Buffer.from(JSON.stringify({action,epoch:'fixture'}))}},response)
    return response.status
  }
  for(const action of ['accountUsage','subagents']){
    assert.equal(await post(path,action),200)
    for(const other of [root,path+'/1',path.replace('hermes','deepseek'),'/file-preview'])
      assert.equal(await post(other,action),403)
  }
  assert.equal(await post(root,'notifications'),403)
  assert.deepEqual(calls,[[path,'accountUsage'],[path,'subagents']])
})
