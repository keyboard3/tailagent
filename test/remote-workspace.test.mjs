import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {createRemoteGrants} from '../src/remote-grants.mjs'
import {join} from 'node:path'
import {request} from 'node:http'
import {test} from 'node:test'
import {mobileServer} from '../src/http.mjs'
import {createRemoteWorkspace} from '../src/remote-workspace.mjs'
import {createRemoteWindows} from '../src/remote-windows.mjs'

test('Windows exposes only a verified local host and rechecks device access after probing', async () => {
  const host = 'pc.example.ts.net:10443'
  let url = 'https://pc.example.ts.net:7443'
  const execute = async action => action === 'status' ? 'Status:   Ready\r\n' : url
  const snapshot = {platform:'windows', displayModes:true, displays:[{primary:true,id:'DISPLAY1'}]}
  const windowsStatus = createRemoteWindows(host, () => true, execute, async () => snapshot)
  const grants = {check:async () => ({id:'phone'})}
  const workspace = createRemoteWorkspace({windowsStatus, grants})
  const context = {principal:{key:'user', recheck:async () => true}, cancelled:() => false}
  const state = await workspace(null, context)
  assert.equal(state.url, url + '/display/DISPLAY1')
  assert.equal(state.match, true)
  assert.equal(state.canRestore, false)
  for (const action of ['takeover','landscape','hermes','prepare','windows','move','authorizeTakeover'])
    await assert.rejects(workspace({action}, context), {statusCode:400})
  await assert.rejects(workspace({action:'revoke'}, context), {statusCode:403})
  url = 'https://other.example.ts.net:7443'
  assert.equal((await windowsStatus()).url, undefined)
  assert.equal((await createRemoteWindows(host, () => false)()).installed, false)
  let checks = 0
  context.principal.recheck = async () => ++checks === 1
  await assert.rejects(workspace(null, context), {statusCode:403})
})

test('landscape validates CSS dimensions before starting and fits the virtual display to an even pixel grid',async()=>{
  let starts=0
  const context={principal:{key:'owner',recheck:async()=>true},cancelled:()=>false}
  const grants={check:async()=>({id:'phone'})}
  const mac={async prepareLandscape(size,check){await check(); return size}}
  const takeover={async start(owner,prepare,check,recheck,wide,{prepareLandscape}){
    assert.equal(owner,'phone')
    assert.equal(wide,true)
    starts++
    return prepareLandscape?prepareLandscape(check):'physical'
  }}
  const workspace=createRemoteWorkspace({grants,mac,takeover})
  const request=(fields,ctx=context)=>workspace({action:'landscape',...fields},ctx)
  for(const bad of [{width:900},{height:400},{width:800,height:400.5},{width:'900',height:400},
    {width:400,height:900},{width:400,height:400},{width:1000,height:0},{width:5000,height:10},
    {width:900,height:400,url:'untrusted'},{width:Number.MAX_SAFE_INTEGER+1,height:400}]){
    await assert.rejects(request(bad),{statusCode:400})
  }
  await assert.rejects(request({width:900,height:400},{...context,local:true}),{statusCode:403})
  assert.equal(starts,0)
  assert.equal(await request({}),'physical')
  assert.deepEqual(await request({width:800,height:400}),{width:1800,height:900})
  assert.deepEqual(await request({width:1000,height:400}),{width:2048,height:820})
  assert.deepEqual(await request({width:1366,height:768}),{width:1600,height:900})
})

test('same-account devices enter directly and only the local host can disable them',async t=>{
  const directory=await mkdtemp(join('.tmp','remote-workspace-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const host='mac.test.ts.net:10443'
  let key='same-account'
  let allowed=true
  let operations=0
  const state={installed:true,running:true,display:{width:640,height:1312},url:'https://mac.test.ts.net:7443/display/virtual'}
  const mac={
    installed:()=>true,
    status:async()=>state,
    windows:async()=>({windows:[{title:'sensitive'}]}),
    async run(body,authorize){
      await authorize()
      operations++
      return state
    }
  }
  const grants=createRemoteGrants({directory,read:async()=>({
    BackendState:'Running',Self:{ID:'mac',Online:true,UserID:1,TailscaleIPs:['100.64.0.1']},
    Peer:{phone:{ID:'phone',UserID:1,TailscaleIPs:['100.64.0.2']}}
  })})
  const server=mobileServer({},{
    tailnetHost:host,remoteWorkspace:createRemoteWorkspace({directory,mac,grants,takeover:{status:async()=>({available:false}),revoke:async()=>{}}}),
    identifyOwner:async()=>key?{key,recheck:async()=>allowed}:undefined,
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const port=server.address().port
  function call(body,{local=false,cookie='',headers={}}={}){
    const target=local?'127.0.0.1:'+port:host
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,path:'/api/remote-workspace',method:body?'POST':'GET',
        headers:{host:target,origin:(local?'http://':'https://')+target,cookie,'x-mobile-request':'1',
          'content-type':'application/json',...headers}},res=>{
        let raw=''
        res.on('data',chunk=>raw+=chunk)
        res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(raw),setCookie:res.headers['set-cookie']?.[0]}))
      })
      req.on('error',reject)
      req.end(body&&JSON.stringify(body))
    })
  }
  const open={action:'open',app:'chrome'}
  const local={local:true}
  const browser={headers:{'x-forwarded-for':'100.64.0.2'}}
  const {data}=await call(undefined,browser)
  assert.equal(data.url,state.url)
  assert.equal(data.devices,undefined)
  const id=data.device.id
  assert.equal((await call(open)).status,403)
  for(const extra of [{'x-tailagent-link':'1'},{origin:'https://other.invalid'}]){
    assert.equal((await call(open,{headers:{...browser.headers,...extra}})).status,403)
  }
  allowed=false
  assert.equal((await call(open,browser)).status,403)
  allowed=true
  assert.equal((await call(open,browser)).status,200)
  assert.equal((await call({action:'windows'},browser)).data.windows.length,1)
  assert.equal((await call({action:'revoke',id},browser)).status,403)
  assert.equal((await call({action:'revoke',id},local)).status,200)
  assert.equal((await call(open,browser)).status,403)
  assert.equal((await call({action:'windows'},browser)).status,403)
  assert.equal((await call({action:'enable',id},browser)).status,403)
  assert.equal((await call({action:'enable',id},local)).status,200)
  assert.equal((await call(undefined,browser)).status,200)
  assert.equal(operations,1)
})

test('Hermes destinations require a direct peer, strict fields and fresh authorization at open',async()=>{
  let allowed=true,opened=0,active=false
  const principal={key:'owner',recheck:async()=>allowed}
  const ctx={principal,cancelled:()=>false}
  const body={action:'hermes',id:'s'.repeat(43),epoch:'epoch',ticket:'ticket'}
  const url='http://127.0.0.1:9120/'
  const grants={check:async()=>({id:'phone'})}
  const takeover={get active(){return active},status:async()=>({active})}
  const mac={async openHermes(destination,verify){
    assert.equal(destination,url)
    await verify()
    opened++
    return {running:true}
  }}
  let revoke=false
  const workspace=createRemoteWorkspace({grants,takeover,mac,hermesDestination:async(request,user)=>{
    assert.equal(request,body)
    assert.equal(user,principal)
    if(revoke)allowed=false
    return url
  }})
  await assert.rejects(workspace({...body,url},ctx),{statusCode:400})
  await assert.rejects(workspace(body,{...ctx,local:true}),{statusCode:403})
  active=true
  await assert.rejects(workspace(body,ctx),{statusCode:409})
  active=false
  assert.equal((await workspace(body,ctx)).running,true)
  revoke=true
  await assert.rejects(workspace(body,ctx),{statusCode:403})
  assert.equal(opened,1)
})
