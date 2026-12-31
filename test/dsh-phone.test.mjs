import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createPlatforms} from '../src/platforms.mjs'
import {phones} from '../scripts/discover-dsh-phone.mjs'
import {requestPermission,clearPermissions,decidePermission} from '../src/acp-permissions.mjs'

test('approval remains pending, prefers once, labels persistent grants and times out',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const s={run:true,runId:'run',revision:1}
  const always={kind:'allow_always',optionId:'persistent'}
  const once={kind:'allow_once',optionId:'single'}
  const ask=options=>requestPermission(s,{options})
  const allow=()=>decidePermission(s,{runId:'run',allow:true,requestId:s.permissions[0].view.id},{})
  const first=ask([always,once])
  t.mock.timers.tick(100)
  assert.equal(s.permissions[0].view.allowLabel,'仅允许本次')
  allow()
  assert.deepEqual(await first,{outcome:{outcome:'selected',optionId:'single'}})
  const second=ask([always])
  assert.equal(s.permissions[0].view.allowLabel,'始终允许')
  t.mock.timers.tick(300000)
  assert.deepEqual(await second,{outcome:{outcome:'cancelled'}})
  assert.equal(s.permissions.length,0)
})

test('approval keeps legacy one-time IDs and rejects unknown, duplicate and excess requests',async t=>{
  const session={run:true,runId:'run',revision:1}
  t.after(()=>clearPermissions(session))
  const cancelled={outcome:{outcome:'cancelled'}}
  const ask=(toolCallId,options=[{optionId:'allow-once'}])=>
    requestPermission(session,{toolCall:{toolCallId},options})
  assert.deepEqual(await ask('unknown',[{kind:'allow_custom',optionId:'custom'}]),cancelled)
  assert.deepEqual(await ask('ambiguous',[
    {kind:'allow_once',optionId:'first'},{kind:'allow_once',optionId:'second'}
  ]),cancelled)
  const legacy=ask('legacy')
  const [item]=session.permissions
  assert.equal(item.view.allowLabel,'仅允许本次')
  assert.deepEqual(await ask('legacy'),cancelled)
  decidePermission(session,{runId:'run',allow:true,requestId:item.view.id},{})
  assert.deepEqual(await legacy,{outcome:{outcome:'selected',optionId:'allow-once'}})
  const queued=Array.from({length:16},(_,i)=>ask('tool-'+i))
  assert.equal(session.permissions.length,16)
  assert.deepEqual(await ask('overflow'),cancelled)
  clearPermissions(session)
  assert.deepEqual(await Promise.all(queued),queued.map(()=>cancelled))
})

async function approvalFixture(t){
  const workspace=await mkdtemp(join(tmpdir(),'phone-permission-'))
  let client,finish,rejectPrompt
  const p=createPlatforms({workspace,discover:async()=>({dshphone:{}}),makeClient:options=>{
    client=options
    return {
      async start(){return {protocolVersion:1}},
      async request(method){
        if(method==='session/new')return {sessionId:'phone'}
        if(method==='session/prompt')return new Promise((resolve,reject)=>{finish=resolve;rejectPrompt=reject})
        throw Error(method)
      },
      async cancelSession(){finish({stopReason:'cancelled'})},
      async close(){}
    }
  }})
  const path='/platforms/dshphone'
  const {epoch}=await p.request(path,{action:'connect'},'test')
  const view=await p.request(path,{action:'new',epoch},'test')
  const call=(data,access)=>p.request(path+'/'+view.id,data&&{epoch,...data},'test',undefined,access)
  const {runId}=await call({action:'send',text:'test',revision:view.revision})
  const end=async()=>{
    finish({stopReason:'end_turn'})
    await new Promise(resolve=>setImmediate(resolve))
  }
  t.after(async()=>{await end();await p.close();await rm(workspace,{recursive:true,force:true})})
  const ask=(toolCallId,fields={})=>client.onRequest('session/request_permission',{
    sessionId:'phone',toolCall:{toolCallId,title:'dsh_app_build',rawInput:{secret:'hidden'}},
    options:[{optionId:'reject-once',kind:'reject_once'},{optionId:'allow-once',kind:'allow_once'}],...fields})
  return {call,ask,runId,end,exit:()=>client.onExit(),rejectPrompt}
}

test('phone writer conflict rejects the prompt even when history replay succeeded',async t=>{
  const {call,rejectPrompt}=await approvalFixture(t)
  rejectPrompt(Object.assign(Error(),{sessionBusy:true,dispatched:true}))
  await new Promise(resolve=>setImmediate(resolve))
  const view=await call()
  assert.equal(view.stop,'not_sent')
  assert.equal(view.running,false)
  assert.match(view.notice,/占用，消息未发送/)
})

test('phone approvals use the offered one-time ID, reject stale decisions and queue independently',async t=>{
  const {call,ask,runId}=await approvalFixture(t)
  const a=ask('a'),b=ask('b',{options:[{kind:'allow_once',optionId:'specific-id'}]})
  const first=await call()
  assert.equal(first.permission.title,'dsh_app_build')
  assert.ok(!JSON.stringify(first).includes('hidden'))
  const decision={action:'permission',runId,requestId:first.permission.id,allow:false}
  await assert.rejects(call({...decision,runId:'old'}))
  await assert.rejects(call(decision,{proxy:true}),{statusCode:403})
  const next=await call(decision)
  assert.deepEqual(await a,{outcome:{outcome:'cancelled'}})
  await assert.rejects(call({...decision,allow:true}))
  const done=await call({...decision,requestId:next.permission.id,allow:true,optionId:'forged'})
  assert.deepEqual(await b,{outcome:{outcome:'selected',optionId:'specific-id'}})
  assert.equal(done.permission,undefined)
  const normal=ask('c')
  await call({...decision,requestId:(await call()).permission.id,allow:true})
  assert.deepEqual(await normal,{outcome:{outcome:'selected',optionId:'allow-once'}})
})

for(const event of ['cancel','end','exit'])test('phone approval fails closed on '+event,async t=>{
  const {call,ask,runId,end,exit}=await approvalFixture(t)
  const cancelled={outcome:{outcome:'cancelled'}}
  assert.deepEqual(await ask('x',{sessionId:'other'}),cancelled)
  assert.deepEqual(await ask('x',{options:[{optionId:'deny',kind:'reject_once'}]}),cancelled)
  const reply=ask('x')
  if(event==='cancel')await call({action:'cancel',runId})
  if(event==='end')await end()
  if(event==='exit')exit()
  assert.deepEqual(await reply,cancelled)
})

test('phone discovery excludes offline nodes and LAN addresses',()=>{
  const peer={OS:'android',Online:true,HostName:'phone',TailscaleIPs:['100.64.0.1','192.168.1.1']}
  assert.deepEqual(phones({BackendState:'Running',Peer:[peer,{...peer,Online:false},{...peer,OS:'windows'}]}),
    [{name:'phone',ips:['100.64.0.1']}])
})

test('phone ACP loads existing history and preserves list metadata',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'phone-load-'))
  const row={sessionId:'old',cwd:'/root/workspace',title:'旧会话',updatedAt:'2026-12-30T15:35:26.301Z'}
  const p=createPlatforms({workspace,discover:async()=>({dshphone:{}}),makeClient:({onEvent})=>({
    async start(){return {protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{},resume:{}}}}},
    async request(method,params){
      if(method==='session/list')return {sessions:[row]}
      assert.equal(method,'session/load')
      assert.deepEqual(params,{sessionId:'old',cwd:row.cwd,mcpServers:[]})
      for(const role of ['user','agent'])onEvent('session/update',{sessionId:'old',
        update:{sessionUpdate:role+'_message_chunk',content:{type:'text',text:role}}})
      return {}
    },
    async close(){}
  })})
  t.after(async()=>{await p.close();await rm(workspace,{recursive:true,force:true})})
  const path='/platforms/dshphone'
  const {epoch,rows}=await p.request(path,{action:'ensure'},'test')
  assert.equal(rows[0].title,row.title)
  assert.equal(rows[0].updatedAt,Math.floor(Date.parse(row.updatedAt)/1000))
  const view=await p.request(path+'/'+rows[0].id,{action:'open',epoch},'test')
  assert.equal(view.partial,false)
  assert.deepEqual(view.messages.map(m=>m.role),['user','answer'])
})

test('phone ACP uses remote cwd and rejects local projects and uploads',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'phone-acp-'))
  const p=createPlatforms({workspace,discover:async()=>({dshphone:{}}),makeClient:()=>({
    async start(){return {protocolVersion:1}},
    async request(method,params){
      assert.equal(method,'session/new')
      assert.equal(params.cwd,'/root/workspace')
      return {sessionId:'phone'}
    },
    async close(){}
  })})
  t.after(async()=>{await p.close();await rm(workspace,{recursive:true,force:true})})
  const call=(data,suffix='')=>p.request('/platforms/dshphone'+suffix,data,'test',undefined,{authorize:()=>true})
  const {epoch,capabilities}=await call({action:'connect'})
  assert.equal(capabilities.projects,false)
  await assert.rejects(call({action:'browse',epoch}),{statusCode:400})
  const view=await call({action:'new',epoch})
  assert.ok(!view.attachments)
  await assert.rejects(call({action:'send',epoch,files:[]},'/'+view.id),{statusCode:400})
})
