import {test} from 'node:test'
import assert from 'node:assert/strict'
import {withFiles} from '../src/attachment-text.mjs'
import {once} from 'node:events'
import {tailnetDirectory} from '../src/device-link.mjs'
import {createDevices} from '../src/devices.mjs'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {OwnerTurns} from '../src/owner-replies.mjs'
import {fixture,thread,other} from './device-fixture.mjs'

async function setup(t){
  const f=await fixture()
  t.after(f.close)
  return f
}

test('directory limits service discovery to the same private owner and DNS suffix',async()=>{
  const node={ID:'mac',Online:true,UserID:1,DNSName:'mac.demo.ts.net.',TailscaleIPs:['100.65.0.4'],OS:'macOS'}
  const state={BackendState:'Running',Self:{...node,ID:'win',DNSName:'win.demo.ts.net.'},
    Peer:[node,{...node,ID:'x',UserID:2},{...node,ID:'y',Tags:['server']},
      {...node,ID:'z',DNSName:'mac.other.ts.net.'},{...node,ID:'a',TailscaleIPs:['127.0.0.1']}]}
  const directory=tailnetDirectory('win.demo.ts.net:10443',async()=>state)
  assert.equal((await directory()).peers.size,1)
  state.Self.Online=false
  await assert.rejects(directory(true),{statusCode:403})
})

test('connection requires a matching, timely callback and unchanged owner state',async t=>{
  const id='m'.repeat(43),local='w'.repeat(43)
  const directory=async()=>({id:local,peers:new Map([[id,{id,os:'Mac',online:true}]])})
  let time=0,generation='one',scenario=''
  const ctx={principal:{key:'me'},generation,setBrowser(){assert.fail('unexpected grant')}}
  const owner={request:async()=>({mode:'desktop',generation})}
  const devices=createDevices({owner,windows:true,directory,now:()=>time,send:async(peer,op,msg)=>{
    assert.equal(op,'authorize')
    if(scenario==='expired')time+=31000
    if(scenario!=='missing'){
      await devices.route('/devices/confirm',{id,nonce:msg.nonce,grant:'x'.repeat(43),
        role:scenario==='different'?'control':msg.role},{...ctx,linkRequest:true})
      if(scenario==='changed')generation='two'
    }
    return {id,linked:true}
  }})
  t.after(()=>devices.close())
  for(scenario of ['missing','expired','different','changed']){
    await assert.rejects(devices.route('/devices/connect',{id,role:'read'},ctx),
      {statusCode:scenario==='changed'?409:403})
    assert.equal((await devices.route('/devices',undefined,ctx)).devices[0].role,undefined)
  }
})

test('two relays: no manual challenge, browser binding, read-only projection and expiry',async t=>{
  const {win,mac,via,connect,advance}=await setup(t)
  for(const operation of ['start','accept','share','authorize','confirm','invoke']){
    assert.notEqual((await win.call('/devices/'+operation,{id:mac.id})).code,200)
    assert.notEqual((await mac.call('/devices/'+operation,{id:win.id})).code,200)
  }
  assert.equal((await connect('invalid')).code,400)
  assert.equal((await connect('read',{'X-Owner-Generation':'stale'})).code,409)
  const accepted=await connect()
  assert.equal(accepted.code,200)
  assert.deepEqual(Object.keys(accepted.data).sort(),['linked','role','until'])
  assert.equal((await win.call('/devices')).data.directConnect,true)
  assert.equal((await via('/status',undefined,{Cookie:''})).code,403)
  const info=(await via('/status')).data
  assert.equal(info.delegated,true)
  assert.equal(info.workspace,false)
  assert.equal(info.role,'read')
  assert.equal(info.paired,false)
  assert.equal((await via('/threads')).data.threads.length,1)
  assert.equal((await via('/threads/'+other)).code,404)
  const detail=await via('/threads/'+thread)
  assert.match(JSON.stringify(detail.data),/MacBook 正文/)
  assert.doesNotMatch(JSON.stringify(detail.data),/private/)
  for(const path of ['/take','/release','/threads/'+thread,'/threads/'+thread+'/read','/projects','/claim','/unpair']){
    assert.equal((await via(path,{action:'send',automatic:true,generation:mac.generation})).code,403)
  }
  for(const path of ['/account','/platforms','/platforms/hermes/activity','/models','/projects'])assert.equal((await via(path)).code,403)
  assert.deepEqual(mac.actions,[])
  advance(12*3600_000)
  assert.equal((await via('/status')).code,403)
})

test('device lists share scoped activity and only a control grant can clear a reply',async t=>{
  const active=new OwnerTurns()
  const second='00000000-0000-4000-8000-000000000002'
  const reply={turnId:'turn',itemId:'item'}
  const projectKey='p'.repeat(22)
  const rows=[{id:thread,title:'owned',project:'demo',projectKey,pinned:true,canPin:true,cwd:'/private/demo'},
    {id:second,projectKey:'/private/unsafe'}, {id:other,title:'private',sharedPin:true}]
  const owner=createOwnerMode({
    host:{platform:'darwin',inspect:async()=>({running:false,executable:'test'})},
    gateway:{list:async()=>({threads:rows}),tasks:async()=>({tasks:[
      {thread:{id:second},status:'waitingApproval'},{thread:{id:other},status:'running'}]})},
    verify:async()=>({userId:'test',accountId:'test',sessionId:'test'}),
    makeClient:()=>({alive:true,start:async()=>{},async close(){this.alive=false}}),
    platforms:{busy:()=>false,close:async()=>{}},
    makeSession:()=>({active,dispose(){active.dispose()},canRelease:async()=>{},
      get activityRevision(){return active.revision},
      async list(shared){return {activityRevision:shared?active.revision:undefined,threads:rows.map(row=>({...row,
        running:shared&&active.has(row.id)||undefined,unreadReply:shared?active.unread(row.id):undefined}))}},
      async detail(id,shared){return {unreadReply:shared?active.unread(id):undefined}},
      async markRead(id,receipt){return active.markRead(id,receipt)}
    })
  })
  t.after(()=>owner.close())
  const principal={key:'test',recheck:async()=>true}
  const peer={principal}
  const sync=async()=>{peer.generation=(await owner.request('/status',undefined,peer)).generation}
  await sync()
  const read=owner.grantDevice(peer,'read',()=>true)
  const verifyRows=({threads})=>{
    assert.deepEqual(threads.map(row=>row.id),[thread,second])
    assert.equal(threads[0].projectKey,projectKey)
    assert.equal(threads[0].pinned,true)
    assert.equal(threads[1].projectKey,undefined)
    assert.equal(threads[1].running,true)
    assert.doesNotMatch(JSON.stringify(threads),/private/)
    return threads
  }
  verifyRows(await read('/threads',undefined,peer))
  const direct={principal,setTicket(token){this.token=token}}
  await owner.request('/claim',{generation:peer.generation},direct)
  await sync()
  await owner.request('/take',{generation:peer.generation},direct)
  await sync()
  const grant={...direct,generation:peer.generation}
  const phoneRead=owner.grantDevice(grant,'read',()=>true)
  const control=owner.grantDevice(grant,'control',()=>true)
  active.set(thread,reply.turnId)
  active.complete(thread,{id:reply.turnId,status:'completed',items:[
    {id:reply.itemId,type:'agentMessage',phase:'final_answer',text:'reply'}]})
  active.set(second,'active')
  for(const handle of [phoneRead,control]){
    const list=await handle('/threads',undefined,peer)
    assert.equal(list.activityRevision,active.revision)
    const [row]=verifyRows(list)
    assert.deepEqual(row.unreadReply,reply)
    assert.equal(row.canPin,handle===control?true:undefined)
    const status=await handle('/status',undefined,peer)
    assert.equal(status.workspace,false)
    assert.equal(status.activityRevision,active.revision)
  }
  const path='/threads/'+thread
  await assert.rejects(phoneRead(path+'/read',reply,peer),{statusCode:403})
  await assert.rejects(phoneRead(path+'/live',undefined,peer),{statusCode:403})
  assert.deepEqual((await control(path,undefined,peer)).unreadReply,reply)
  assert.deepEqual(await control(path+'/read',{...reply,itemId:'wrong'},peer),{cleared:false})
  assert.deepEqual(await control(path+'/read',reply,peer),{cleared:true})
  assert.deepEqual(await control(path+'/read',reply,peer),{cleared:false})
  assert.equal((await phoneRead('/threads',undefined,peer)).threads[0].unreadReply,undefined)
  assert.equal((await control(path,undefined,peer)).unreadReply,undefined)
})

test('a revoked connection loses its grant at both ends, renewed access is read-only',async t=>{
  const {win,mac,via,connect}=await setup(t)
  await win.take()
  await mac.take()
  assert.equal((await connect('control')).code,200)
  assert.equal((await win.call('/devices/forget',{id:mac.id},{Cookie:''})).code,403)
  assert.equal((await win.call('/devices/forget',{id:mac.id})).code,200)
  for(const local of [mac,win])assert.equal((await local.call('/devices')).data.devices[0].role,undefined)
  assert.equal((await via('/status')).code,403)
  assert.equal((await connect()).code,200)
  assert.equal((await via('/status')).data.role,'read')
  assert.equal((await via('/threads/'+thread,{action:'send'})).code,403)
  assert.deepEqual(mac.actions,[])
})

test('read-only projection never forwards document trailers after local verification fails',async t=>{
  const {mac,via,connect}=await setup(t)
  const files=[{name:'private.pdf',path:'/private/1-private.pdf'}]
  mac.messages=['正文',''].map((text,i)=>({id:String(i),kind:'user',text:withFiles(text,files)}))
  assert.equal((await connect()).code,200)
  const read=async()=>{
    const detail=await via('/threads/'+thread)
    assert.equal(detail.code,200)
    assert.deepEqual(detail.data.turns[0].items.map(i=>i.text),['正文','MacBook 正文'])
    assert.doesNotMatch(JSON.stringify(detail.data),/private/)
  }
  await read()
  mac.messages=[{id:'0',kind:'user',text:'正文',files:['private.pdf']},{id:'1',kind:'user',text:'',files:['private.pdf']}]
  await read()
})

test('two relays: independent control, model, actions, live events and revocation',async t=>{
  const {win,mac,via,connect}=await setup(t)
  await win.take()
  await mac.take()
  const ticket=mac.cookie
  const direct={Cookie:''}
  const shared=(await mac.call('/status',undefined,direct)).data
  assert.equal(shared.workspace,true)
  assert.equal(shared.paired,false)
  assert.equal((await mac.call('/threads',undefined,direct)).code,200)
  assert.equal((await connect('control',direct)).code,200)
  const delegated=(await via('/status')).data
  assert.equal(delegated.role,'control')
  assert.equal(delegated.workspace,false)
  assert.equal((await via('/threads',{computer:true})).code,403)
  assert.equal((await via('/threads')).data.threads[0].title,'MacBook 会话')
  assert.equal((await win.call('/threads')).data.threads[0].title,'Windows 会话')
  assert.deepEqual((await via('/platforms')).data.installed,['hermes'])
  assert.deepEqual((await via('/platforms/hermes')).data,{unchanged:true})
  assert.equal((await via('/platforms/hermes',{action:'connect'})).data.rows[0].title,'MacBook Hermes')
  const activity='/platforms/hermes/activity'
  const polled=await via(activity)
  assert.equal(polled.code,200)
  assert.deepEqual(polled.data,{unchanged:true})
  assert.equal((await via(activity,{action:'connect'})).code,403)
  assert.equal((await via(activity,undefined,{'X-Owner-Generation':'old'})).code,409)
  for(const op of ['claim','unpair','code','pair','devices/start'])assert.equal((await via('/'+op,{})).code,403)
  const path='/threads/'+thread
  assert.equal((await via(path,{action:'send'},{'X-Owner-Generation':'old'})).code,409)
  const actions=['settings','send','steer','interrupt','answer','pin']
  for(const action of actions)assert.equal((await via(path,{action})).code,200)
  assert.deepEqual(mac.actions.map(a=>a.action),actions)
  assert.deepEqual(win.actions,[])
  mac.hold=true
  const stream=await via(path+'/live',undefined,{},true)
  assert.equal(stream.statusCode,200)
  assert.equal(JSON.parse((await once(stream,'data'))[0]).name,'MacBook')
  const ended=once(stream,'end')
  assert.equal((await mac.call('/devices/forget',{id:win.id})).code,200)
  await ended
  assert.equal((await via(path,{action:'send'})).code,403)
  assert.equal((await via(activity)).code,403)
  assert.equal(mac.cookie,ticket)
  assert.equal((await mac.sync()).paired,true)
  assert.equal((await win.sync()).mode,'phone')
})
test('remote takeover and return leave the primary owner running, without claiming a new Mac ticket',async t=>{
  const {win,mac,via,connect}=await setup(t)
  await win.take()
  assert.equal((await connect('control')).code,200)
  assert.equal((await via('/take',{automatic:true,generation:mac.generation})).code,200)
  assert.equal((await mac.wait('phone')).paired,false)
  assert.equal((await via('/status')).data.mode,'phone')
  assert.equal((await via('/release',{generation:mac.generation,reopen:true})).code,200)
  assert.equal((await mac.sync()).mode,'desktop')
  assert.equal((await win.sync()).mode,'phone')
  await mac.claim()
  assert.equal((await via('/status')).code,403)
  for(const local of [mac,win])assert.equal((await local.call('/devices')).data.devices[0].role,undefined)
})
