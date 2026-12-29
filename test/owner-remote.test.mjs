import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {createServeIdentity} from '../src/owner-identity.mjs'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {startHandoff} from '../src/owner-handoff.mjs'
import {mobileServer} from '../src/http.mjs'
import {request} from 'node:http'
import {once} from 'node:events'
import {execFileSync} from 'node:child_process'
import {statSync} from 'node:fs'
import {resolve} from 'node:path'
import {windowsQuitScript} from '../src/owner-quit.mjs'

test('final Windows activity gate detects a stale observation before any UI action',{skip:process.platform!=='win32'},()=>{
  const witnesses=['src/owner-mode.mjs','src'].map(name=>{
    const path=resolve(name),s=statSync(path,{bigint:true})
    return {path,size:s.isFile()?String(s.size):undefined,modified:String(s.mtimeNs)}
  })
  const check=()=>{
    const script=windowsQuitScript({instance:'test',executable:'test',witnesses})
    const guard=script.slice(script.indexOf('$stamps ='),script.indexOf('$expectedExecutable ='))
    assert.ok(guard.includes('function Test-RelayActivityUnchanged'))
    assert.doesNotMatch(guard,/Invoke\(|CloseMainWindow|GetProcess/)
    return execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',guard+'\nTest-RelayActivityUnchanged'],{windowsHide:true,encoding:'utf8'}).trim()
  }
  assert.equal(check(),'True')
  witnesses[0].size='0'
  assert.equal(check(),'False')
})

const hostName='test-machine.sample.ts.net:10443'
const self=()=>({BackendState:'Running',Self:{ID:'machine',Online:true,UserID:42,DNSName:'test-machine.sample.ts.net.'},
  User:{42:{ID:42,LoginName:'test@example.com'}}})
const serve=()=>({headers:{host:hostName},headersDistinct:{'tailscale-user-login':['test@example.com']},socket:{remoteAddress:'127.0.0.1'}})
test('Serve authorizes only the account belonging to this running, untagged device',async()=>{
  const state=self()
  const identify=createServeIdentity(hostName,{read:async()=>state})
  const good=await identify(serve())
  assert.ok(good?.key)
  for(const mutate of [
    r=>r.headers.host='localhost', r=>r.socket.remoteAddress='100.80.1.1',
    r=>r.headersDistinct['tailscale-user-login']=[],r=>r.headersDistinct['tailscale-user-login'].push('test@example.com'),
    r=>r.headersDistinct['tailscale-user-login']=['other@example.com'],r=>r.headers['tailscale-funnel-request']='true'
  ]){
    const req=serve();mutate(req)
    assert.equal(await identify(req),undefined)
  }
  state.Self.Tags=['tag:server'];assert.equal(await good.recheck(),false)
  state.Self.Tags=[];state.Self.Online=false;assert.equal(await identify(serve(),true),undefined)
  state.Self.Online=true;state.Self.ID='different';assert.equal(await good.recheck(),false)
  state.Self.DNSName='different';assert.equal(await identify(serve(),true),undefined)
  assert.equal(await createServeIdentity(hostName,{read:async()=>{throw Error('down')}})(serve()),undefined)
})
test('HTTP claim requires authenticated Serve, exact Origin, generation and request header',async t=>{
  const owner=createOwnerMode()
  const http=mobileServer({}, {windows:true,owner,tailnetHost:hostName,identifyOwner:createServeIdentity(hostName,{read:async()=>self()})})
  http.listen(0,'127.0.0.1');await once(http,'listening');t.after(()=>http.close())
  async function call(path,headers={},body){
    return new Promise((resolve,reject)=>{
      const r=request({hostname:'127.0.0.1',port:http.address().port,path:'/api/owner/'+path,method:body?'POST':'GET',
        headers:{Host:hostName,'X-Mobile-Request':'1','Tailscale-User-Login':'test@example.com',
          Origin:'https://'+hostName,'Content-Type':'application/json',...headers}},res=>{
        let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,data:JSON.parse(text)}))
      })
      r.on('error',reject);r.end(body?JSON.stringify(body):undefined)
    })
  }
  const ok=await call('status')
  assert.equal(ok.data.trusted,true);assert.equal(ok.data.local,false)
  assert.equal(ok.data.paired,false);assert.equal(ok.headers['set-cookie'],undefined)
  const body={generation:ok.data.generation}
  for(const fault of [{Origin:'https://outside.invalid'},{'X-Mobile-Request':'0'},{'Tailscale-User-Login':'other@example.com'}]){
    const denied=await call('claim',fault,body)
    assert.equal(denied.code,403);assert.equal(denied.headers['set-cookie'],undefined)
  }
  for(const path of ['code','pair']){
    const removed=await call(path,{},body)
    assert.equal(removed.code,403)
    assert.equal(removed.headers['set-cookie'],undefined)
  }
  const claim=await call('claim',{},body)
  const cookie=claim.headers['set-cookie'][0]
  assert.match(cookie,/HttpOnly; SameSite=Strict; Path=\/api\/owner\/; Max-Age=\d+; Secure/)
  assert.equal((await call('claim',{},body)).code,409)
  assert.equal((await call('status',{cookie:cookie.split(';')[0]})).data.paired,true)
  assert.equal((await call('status',{cookie:cookie.split(';')[0],'Tailscale-User-Login':'other@example.com'})).data.paired,false)
  assert.equal(owner.mode,'desktop')
})
test('a non-loopback socket cannot claim by spoofing a local Host and Origin',async t=>{
  const f=create(t)
  const http=mobileServer({}, {windows:true,owner:f.owner})
  const req={url:'/api/owner/claim',method:'POST',socket:{remoteAddress:'100.80.1.1',localPort:12345},
    headers:{host:'localhost:12345',origin:'http://localhost:12345','x-mobile-request':'1','content-type':'application/json'}}
  const code=await new Promise(resolve=>http.emit('request',req,{
    setHeader(){},writeHead(status){this.status=status},end(){resolve(this.status)}
  }))
  assert.equal(code,403)
})
for(const hostname of ['localhost','127.0.0.1'])test('direct HTTP claim on '+hostname,async t=>{
  const f=create(t)
  const http=mobileServer({}, {windows:true,owner:f.owner})
  http.listen(0,'127.0.0.1');await once(http,'listening');t.after(()=>http.close())
  const {port}=http.address()
  const host=hostname+':'+port
  const origin='http://'+host
  const generation=(await f.status()).generation
  async function claim(headers={}){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,path:'/api/owner/claim',method:'POST',
        headers:{host,origin,'X-Mobile-Request':'1','Content-Type':'application/json',...headers}},res=>{
        res.resume();resolve(res)
      })
      req.on('error',reject);req.end(JSON.stringify({generation}))
    })
  }
  for(const headers of [
    {host:'localhost:1',origin:'http://localhost:1'},{origin:'https://'+host},
    {origin:'http://'+(hostname==='localhost'?'127.0.0.1':'localhost')+':'+port},
    {'Sec-Fetch-Site':'cross-site'},{'X-Mobile-Request':'0'},
    {Forwarded:'for=127.0.0.1'},{'X-Forwarded-For':'127.0.0.1'},{'Tailscale-User-Login':'test@example.com'}
  ]){
    const res=await claim(headers)
    assert.equal(res.statusCode,403);assert.equal(res.headers['set-cookie'],undefined)
  }
  const res=await claim()
  assert.equal(res.statusCode,200)
  assert.match(res.headers['set-cookie'][0],/^tailagent-local-owner=.*HttpOnly; SameSite=Strict;/)
  assert.equal((await claim()).statusCode,409)
})
function create(t,platform='win32'){
  const f={running:true,ready:true,valid:true,receipts:true,launches:0,quits:0,opened:0,lockChecks:0,
    lockReleased:true,clock:0,instance:'one',user:'user'}
  const principal={key:'trusted',recheck:async()=>f.valid}
  const ctx={local:false,principal,setTicket(value){ctx.token=value}}
  const gateway={ownerIdentity:async()=>({userId:f.desktopUser??f.user,accountId:'account',sessionId:'session'}),
    ownerDesktopCompanion:async confirm=>await confirm({userId:f.desktopUser??f.user,accountId:'account',sessionId:'session'}),
    ownerThreadDesktop:async()=>({writer:async()=>f.holder===42?'desktop':'unknown'})}
  const host={platform,inspect:async()=>({running:f.running,instance:f.instance,executable:'official'}),
    async requestQuit(info){assert.equal(info.instance,f.instance);f.quits++;
      if(f.restart){f.instance='replacement'}else if(f.accepted!==false&&f.remove!==false)f.running=false
      if(f.lostAck)throw Error('lost acknowledgement')
      return {requested:f.accepted!==false}},
    async writersReleased(){f.lockChecks++;return f.lockReleased&&!(f.relock&&f.launches)},
    async reopen(){f.opened++;f.running=true},owners:async()=>f.holder?[f.holder]:[],writerScope:async()=>({serverPid:42})}
  const owner=createOwnerMode({host,gateway,now:()=>f.clock,receipts:async()=>f.receipts,
    verify:async()=>({userId:f.user,accountId:'account',sessionId:'session'}),
    handoff:{idle:async({diagnose})=>({idle:f.ready&&!f.newTask,reason:'busy',blockers:diagnose?f.blockers:undefined}),
      retry:10,exitChecks:3,wait:async(ms,_,opts)=>delay(f.waitMs??8,undefined,opts)},
    makeClient:()=>({start:async()=>{},alive:true,async close(){this.alive=false}}),
    makeSession:()=>({active:new Map(),loaded:new Set(f.loaded),async list(){f.launches++;f.lockAtLaunch=f.lockReleased;if(f.newTask)f.ready=false;if(f.restart)f.instance='replacement';if(f.broken)throw Error('private detail')},
      dispose(){},canRelease:async()=>{}})})
  t.after(async()=>{await owner.close()})
  const status=(c=ctx)=>owner.request('/status',undefined,c)
  const post=async(path,body={},c=ctx)=>owner.request(path,{generation:(await status()).generation,...body},c)
  const take=()=>post('/take',{automatic:true})
  const begin=async()=>{await post('/claim');await take()}
  const until=async name=>{for(let i=0;i<700;i++){const s=await status();if(s.mode===name||s.phase===name)return s;await delay(5)}assert.fail(name+' timeout')}
  return Object.assign(f,{host,ctx,owner,post,status,take,begin,until})
}
for(const platform of ['win32','darwin'])test(platform+' waits and takes over without second click, releases with verified account after cookie loss',async t=>{
  const f=create(t,platform)
  f.ready=false
  await f.begin();assert.equal((await f.until('busy')).cancellable,true)
  await assert.rejects(f.take(),{statusCode:409})
  assert.equal(f.quits,0);f.ready=true
  const s=await f.until('phone');assert.equal(f.quits,1);assert.equal(f.running,false);assert.equal(f.launches,1);assert.ok(s.scope)
  const other={principal:f.ctx.principal}
  const shared=await f.status(other)
  assert.equal(shared.paired,false)
  assert.equal(shared.workspace,true)
  assert.equal(shared.scope,s.scope)
  await assert.rejects(f.owner.request('/threads',undefined,other),{statusCode:409})
  await f.owner.request('/threads',undefined,{...other,generation:s.generation})
  const foreign={principal:{...f.ctx.principal,key:'different'}}
  assert.equal((await f.status(foreign)).scope,undefined)
  await assert.rejects(f.owner.request('/threads',undefined,{...foreign,generation:s.generation}),{statusCode:403})
  await f.post('/release',{reopen:true},other)
  assert.equal(f.opened,1);assert.equal(f.owner.mode,'desktop')
})
test('scheduled recheck clears old advice while the new probe is pending and respects cancellation',async()=>{
  let probes=0, activated=false
  let resume,started
  const pending=new Promise(resolve=>{resume=resolve})
  const checking=new Promise(resolve=>{started=resolve})
  const job=startHandoff({
    host:{inspect:async()=>({running:true,instance:'one'})},
    probe:async()=>{
      if(++probes===1)return {idle:false,blockers:[{kind:'app',app:'Alma'}]}
      started()
      return pending
    },
    wait:async()=>{},local:true,checkReady(){},activate(){activated=true}
  })
  await checking
  assert.equal(job.phase,'checking')
  assert.equal(job.blockers,undefined)
  job.cancel()
  resume({idle:true})
  await job.done
  assert.equal(activated,false)
})
for(const platform of ['win32','darwin'])test(platform+' limits blocker details to local and paired browsers and wakes only the current handoff',async t=>{
  const f=create(t,platform)
  f.ready=false
  f.waitMs=30000
  f.blockers=[{kind:'app',app:'Alma',pid:42,locks:1},{kind:'task',title:'private'}]
  const peer={principal:f.ctx.principal}
  await f.post('/claim')
  const before=await f.status()
  const proxy=f.owner.grantDevice({...f.ctx,generation:before.generation},'control',()=>true)
  await f.take()
  const busy=await f.until('busy')
  assert.deepEqual(busy.blockers,f.blockers)
  assert.deepEqual((await f.status({local:true})).blockers,f.blockers)
  for(const viewer of [{},peer,{...f.ctx,principal:{key:'other'}}]){
    assert.equal((await f.status(viewer)).blockers,undefined)
    await assert.rejects(f.post('/recheck',{},viewer),{statusCode:403})
  }
  assert.equal((await proxy('/status',undefined,peer)).blockers,undefined)
  await assert.rejects(f.post('/recheck',{generation:before.generation}),{statusCode:409})
  f.ready=true
  await f.post('/recheck')
  assert.equal((await f.until('phone')).blockers,undefined)
  assert.equal(f.launches,1)
  assert.equal(f.quits,1)
  await assert.rejects(f.post('/recheck'),{statusCode:409})
})
test('Windows exits Desktop but waits for the global writer lock before activating Web control',async t=>{
  const f=create(t)
  f.lockReleased=false
  await f.begin()
  await f.until('quitting')
  assert.equal(f.quits,1)
  assert.equal(f.running,false)
  assert.ok(f.lockChecks>0)
  assert.equal(f.launches,0)
  f.lockReleased=true
  await f.until('phone')
  assert.equal(f.launches,1)
  assert.equal(f.lockAtLaunch,true)
})
test('Windows waits for confirmation that a requested Desktop exit actually completed',async t=>{
  const f=create(t)
  f.remove=false
  await f.begin()
  const failed=await f.until('failed')
  assert.match(failed.message,/仍在运行/)
  assert.equal(f.quits,1)
  assert.equal(f.running,true)
  assert.equal(f.launches,0)
  f.running=false
  await f.take()
  await f.until('phone')
  assert.equal(f.quits,1)
  assert.equal(f.launches,1)
})
test('cancellation and outstanding receipts cannot result in delayed quit',async t=>{
  const f=create(t)
  f.receipts=false;await f.begin();await f.until('busy')
  await f.post('/cancel');f.receipts=true;await delay(25)
  assert.equal(f.quits,0);assert.equal(f.owner.mode,'desktop')
})
test('a direct claim permits automatic takeover and retry only from the local browser',async t=>{
  const f=create(t)
  const {principal}=f.ctx
  delete f.ctx.principal
  await assert.rejects(f.post('/claim'),{statusCode:403})
  f.ctx.local=true
  await f.post('/claim')
  const remote={token:f.ctx.token,principal}
  assert.equal((await f.status(remote)).paired,false)
  await assert.rejects(f.post('/take',{automatic:true},remote),{statusCode:403})
  f.desktopUser='changed'
  await f.take();await f.until('failed')
  assert.equal(f.quits,0);assert.equal(f.launches,0)
  f.desktopUser=f.user
  await f.take();await f.until('phone')
  assert.equal(f.quits,1);assert.equal(f.running,false);assert.equal(f.launches,1)
})
test('an unverified browser cannot take over manually or automatically',async t=>{
  const f=create(t)
  delete f.ctx.principal
  await assert.rejects(f.take(),{statusCode:403})
  await assert.rejects(f.post('/take'),{statusCode:403})
  await assert.rejects(f.post('/take',{automatic:true},{...f.ctx,local:true}),{statusCode:403})
  await assert.rejects(f.post('/take',{automatic:true},{...f.ctx,principal:{key:'trusted'}}),{statusCode:403})
  assert.equal(f.quits,0)
  assert.equal(f.owner.mode,'desktop')
})
for(const [field,value] of [['valid',false],['instance','new'],['user','other'],['clock',600001]]){
 test('rejects changes during waiting: '+field,async t=>{
   const f=create(t);f.ready=false;await f.begin();await f.until('busy')
   f[field]=value;f.ready=true;await f.until('failed')
   assert.equal(f.quits,0);assert.equal(f.launches,0)
   await f.post('/cancel')
 })
}
for(const platform of ['darwin','win32'])test(platform+' rejects a restart during activation without changing desktop state',async t=>{
  const f=create(t,platform)
  f.restart=true
  await f.begin()
  const failure=await f.until('failed')
  assert.equal(failure.cancellable,true)
  assert.match(failure.message,/桌面端已重新启动/)
  assert.equal(f.quits,1);assert.equal(f.opened,0)
})
for(const scenario of ['lostAck','lockTimeout','relock'])test('failed takeover restores Desktop: '+scenario,async t=>{
  const f=create(t)
  if(scenario==='lockTimeout')f.lockReleased=false
  else f[scenario]=true
  await f.begin()
  const failure=await f.until('failed')
  assert.equal(failure.cancellable,true)
  assert.equal(f.quits,1)
  assert.equal(f.launches,scenario==='relock'?1:0)
  assert.equal(f.opened,1)
  assert.equal(f.running,true)
})
test('failed activation leaves Desktop running without disclosing raw errors',async t=>{
  const f=create(t);f.broken=true;await f.begin()
  const s=await f.until('failed')
  assert.equal(f.opened,1);assert.equal(f.quits,1);assert.equal(f.running,true)
  assert.doesNotMatch(s.message,/private detail/)
})
test('Mac waiting for an unverified task continues after verified manual exit without sending Quit',async t=>{
  const f=create(t,'darwin')
  f.ready=false
  await f.begin()
  await f.until('busy')
  assert.equal(f.launches,0)
  f.running=false
  await f.until('phone')
  assert.equal(f.quits,0)
  assert.equal(f.launches,1)
})

test('Windows checks for new desktop activity before publishing Web control',async t=>{
  const f=create(t)
  f.ready=false
  f.newTask=true
  await f.begin()
  await f.until('busy')
  f.ready=true
  await f.post('/recheck')
  await delay(25)
  assert.equal((await f.status()).phase,'busy')
  assert.equal(f.quits,0)
  assert.equal(f.launches,0)
  await f.post('/cancel')
})
for(const platform of ['darwin','win32'])test(platform+' release waits until the Web writer has fully exited',async t=>{
  const f=create(t,platform)
  f.loaded=['thread']
  await f.begin()
  await f.until('phone')
  f.holder=43
  await assert.rejects(f.post('/release'),/仍被占用/)
  assert.equal(f.owner.mode,'blocked')
  f.holder=undefined
  await f.post('/release')
  assert.equal(f.owner.mode,'desktop')
  assert.equal(f.opened,1)
})
