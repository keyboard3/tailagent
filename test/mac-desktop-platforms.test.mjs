import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createPlatforms} from '../src/platforms.mjs'
import {discoverPlatforms} from '../src/platform-discovery.mjs'

async function fixture(t,offline=false){
  const workspace=await mkdtemp(join(tmpdir(),'relay-mac-platform-'))
  const calls=[]
  const discover=()=>discoverPlatforms({platform:'darwin',home:workspace,env:{HOME:workspace,PATH:'/untrusted'},
    available:async file=>[join(workspace,'.local/bin/hermes'),'/opt/homebrew/bin/python3'].includes(file)})
  const entry=(await discover()).hermes
  assert.equal(entry.desktop.executable,'/opt/homebrew/bin/python3')
  assert.equal(entry.desktop.env.HERMES_HOME,join(workspace,'.hermes'))
  assert.deepEqual(entry.desktop.acpArgs.slice(0,4),['-I','-B','-X','utf8'])
  const makeClient=({executable})=>({
    async start(){
      if(offline&&executable===entry.desktop.executable)throw Error('offline')
      return {protocolVersion:1,agentCapabilities:{sessionCapabilities:{list:{}}}}
    },
    async request(method,params){
      calls.push(method)
      if(method==='session/list')return {sessions:[]}
      if(method==='catalog')return {rows:[{sessionId:'internal',title:'Desktop test',project:'Hermes',running:true}]}
      if(method==='open')return {sessionId:params.sid,revision:1,running:true,owned:false,messages:[]}
      throw Error('unexpected method')
    },
    async close(){}
  })
  const api=createPlatforms({discover,makeClient,workspace})
  t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
  const call=(suffix,data,user='device')=>api.request('/platforms/hermes'+suffix,data,user)
  return {calls,call}
}
test('Mac Hermes uses the desktop catalog, binds scope and protects desktop tasks',async t=>{
  const {calls,call}=await fixture(t)
  const {desktop,rows,epoch}=await call('',{action:'connect'})
  assert.equal(desktop,true)
  assert.equal(rows.length,1)
  assert.ok(!JSON.stringify(rows).includes('internal'))
  const path='/'+rows[0].id
  await assert.rejects(call(path,{epoch,action:'open'},'other'),{statusCode:403})
  await assert.rejects(call(path,{epoch:'stale',action:'open'}))
  const detail=await call(path,{action:'open',epoch})
  assert.equal(detail.runId,undefined)
  assert.equal(detail.running,true)
  await assert.rejects(call(path,{action:'cancel',epoch}))
  await assert.rejects(call(path,{action:'new',epoch}))
  await assert.rejects(call(path,{action:'catalog',epoch}))
  assert.deepEqual(calls,['catalog','open'])
})
test('gateway outage yields a labelled ACP fallback',async t=>{
  const {calls,call}=await fixture(t,true)
  const page=await call('',{action:'connect'})
  assert.equal(page.fallback,true)
  assert.equal(page.fallbackReason,'gateway')
  assert.deepEqual(page.rows,[])
  assert.deepEqual(calls,['session/list'])
})
test('unavailable initial catalog falls back before any session opens',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'relay-catalog-'))
  const api=createPlatforms({workspace,discover:async()=>({hermes:{desktop:{}}}),
    makeClient:()=>({start:async()=>({protocolVersion:1}),close:async()=>{},
      request:async()=>{throw Error('catalog unavailable')}})})
  t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
  const page=await api.request('/platforms/hermes',{action:'connect'},'local')
  assert.equal(page.fallback,true)
  assert.equal(page.fallbackReason,'catalog')
})
test('catalog pagination retains open views, and admission changes invalidate old stop buttons',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'relay-admission-'))
  const url='/platforms/hermes'
  let admission='opaque-first',cancelled
  const api=createPlatforms({workspace,discover:async()=>({hermes:{desktop:{}}}),
    makeClient:()=>({start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,p){
        if(method==='catalog')return p.cursor?{rows:[{sessionId:'second'}]}:{rows:[],cursor:'next'}
        if(method==='cancel')cancelled=p.expected
        return {sessionId:p.sid,running:!!admission,owned:!!admission,admission,revision:2}
      }})})
  t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
  const call=(path,data)=>api.request(path,data,'local')
  const {epoch}=await call(url,{action:'connect'})
  const path=url+'/'+(await call(url,{action:'more',epoch})).rows[0].id
  const first=await call(path,{action:'open',epoch})
  assert.ok(first.runId&&!JSON.stringify(first).includes(admission))
  admission=undefined
  await call(url,{action:'connect'})
  assert.equal((await call(path+'/1')).running,false)
  admission='opaque-second'
  const next=await call(path+'/1')
  assert.notEqual(first.runId,next.runId)
  await assert.rejects(call(path,{action:'cancel',epoch,runId:first.runId}))
  assert.equal(cancelled,undefined)
  await call(path,{action:'cancel',epoch,runId:next.runId})
  assert.equal(cancelled,admission)
  admission=undefined
  await call(path+'/1')
})

test('bundled Mac Hermes runtime wins over the legacy install without a CLI link',async()=>{
  const root='/Applications/Hermes Agent.app/Contents/Resources/agent-payload'
  const found=await discoverPlatforms({platform:'darwin',home:tmpdir(),env:{},
    available:async path=>[root+'/bin/hermes',root+'/venv/bin/python','/opt/homebrew/bin/python3'].includes(path)})
  assert.equal(found.hermes.desktop.executable,root+'/venv/bin/python')
  assert.equal(found.hermes.executable,root+'/bin/hermes')
})

test('Hermes messaging history shows its channel and refuses web sends and stops',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'ta-channel-'))
  const api=createPlatforms({workspace,discover:async()=>({hermes:{desktop:{}}}),
    makeClient:()=>({
      start:async()=>({protocolVersion:1}),
      async request(method){
        if(method==='catalog')return {rows:[{sessionId:'ch',channel:'飞书',title:'测试',running:false}]}
        assert.equal(method,'open')
        return {sessionId:'ch',revision:1,messages:[],running:false}
      },close:async()=>{}
    })})
  t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
  const call=(suffix,data)=>api.request('/platforms/hermes'+suffix,data,'owner')
  const {rows,epoch}=await call('',{action:'connect'})
  assert.equal(rows[0].title,'【飞书】测试')
  assert.equal((await call('')).rows[0].title,rows[0].title)
  const path='/'+rows[0].id
  const detail=await call(path,{epoch,action:'open'})
  assert.equal(detail.channel,'飞书')
  assert.ok(!detail.attachments)
  for(const action of ['send','cancel']){
    await assert.rejects(call(path,{epoch,action,revision:1,text:'test'}),{statusCode:403})
  }
})
