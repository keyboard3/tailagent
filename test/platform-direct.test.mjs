import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {mobileServer} from '../src/http.mjs'
import {createServeIdentity} from '../src/owner-identity.mjs'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {createPlatforms} from '../src/platforms.mjs'

const host='relay.example.ts.net:10443'
const local='localhost:4327'
const login='owner@example.invalid'
const path='/platforms/hermes'
const connect={action:'connect'}
const ensure={action:'ensure'}

async function setup(t){
  const home=await mkdtemp(join(tmpdir(),'platform-direct-'))
  const calls=[]
  let account=login
  const identify=createServeIdentity(host,{read:async()=>({
    BackendState:'Running',
    Self:{ID:'node',UserID:1,Online:account!==null,DNSName:'relay.example.ts.net.'},
    User:{1:{ID:1,LoginName:account}}
  })})
  const platforms=createPlatforms({
    home,workspace:home,projectRoots:[home],
    discover:async()=>({hermes:{executable:'mock'}}),
    makeClient:()=>({
      async start(){
        calls.push('start')
        await new Promise(resolve=>setImmediate(resolve))
        return {protocolVersion:1,agentCapabilities:{sessionCapabilities:{list:{}}}}
      },
      async request(method,{cursor}){
        calls.push(method)
        assert.equal(method,'session/list')
        const id=cursor||'first'
        return {sessions:[{sessionId:id,title:id,cwd:home}],nextCursor:id==='first'?'second':'third'}
      },
      async close(){calls.push('close')}
    })
  })
  const owner=createOwnerMode({platforms})
  t.after(async()=>{
    await owner.close()
    await rm(home,{recursive:true,force:true})
  })
  const server=mobileServer({},{
    owner,identifyOwner:identify,tailnetHost:host,windows:true
  })
  // Exercise HTTP parsing and Serve identity with synthetic request streams only.
  const receive=server.listeners('request')[0]
  const {generation}=await owner.request('/status',undefined,{local:true})
  function requestHeaders(address,user){
    const headers={host:address,'x-owner-generation':generation,'x-mobile-request':'1'}
    if(user)headers['tailscale-user-login']=user
    return {headers,headersDistinct:user?{'tailscale-user-login':[user]}:{},
      socket:{remoteAddress:'127.0.0.1',localPort:4327}}
  }
  async function call(address,user,route,data,status=200){
    const req=Object.assign(Readable.from(data?[Buffer.from(JSON.stringify(data))]:[]),requestHeaders(address,user),{
      method:data?'POST':'GET',url:'/api/owner'+route
    })
    if(data){
      req.headers.origin=(address===host?'https://':'http://')+address
      req.headers['content-type']='application/json'
    }
    let code,body
    await receive(req,{setHeader(){},writeHead(value){code=value},end(value){body=JSON.parse(value)}})
    assert.equal(code,status,JSON.stringify(body))
    return body
  }
  const direct=(route,data,status)=>call(local,undefined,route,data,status)
  const remote=(route,data,status)=>call(host,account,route,data,status)
  const principal=await identify(requestHeaders(host,login),true)
  const peer={principal,generation}
  let valid=true
  const grant=owner.grantDevice(peer,'control',()=>valid)
  return {calls,direct,remote,call,proxy:(route,data)=>grant(route,data,peer),
    setOnline(online){account=online?login:null},switchAccount(){account='other@example.invalid'},revoke(){valid=false}}
}

for(const first of ['direct','remote']){
  test(first+' first shares one platform connection while keeping delegated visibility bounded',async t=>{
    const f=await setup(t)
    const open=f[first]
    const other=f[first==='direct'?'remote':'direct']
    const original=await open(path,connect)
    const shared=await other(path,ensure)
    assert.deepEqual(shared,original)
    assert.equal(shared.capabilities.projects,true)
    assert.deepEqual(f.calls,['start','session/list'])
    const overview=await open(path)
    assert.equal(overview.connected,true)
    assert.deepEqual(await other(path),overview)
    assert.equal((await f.proxy('/platforms')).autoConnect,false)
    const denied={statusCode:403}
    if(first==='direct'){
      const hidden=await f.proxy(path)
      assert.equal(hidden.connected,false)
      assert.deepEqual(hidden.rows,[])
      await assert.rejects(f.proxy(path,connect),denied)
      await assert.rejects(f.proxy(path+'/activity'),denied)
    }else{
      const visible=await f.proxy(path)
      assert.equal(visible.connected,true)
      assert.equal(visible.scope,overview.scope)
      assert.deepEqual(visible.rows.map(row=>row.id),overview.rows.map(row=>row.id))
      const proxy=await f.proxy(path,{action:'connect',reuse:true})
      assert.equal(proxy.epoch,original.epoch)
      assert.equal(proxy.capabilities.projects,false)
    }
    await assert.rejects(f.proxy(path,ensure),denied)
    for(const action of ['browse','add','create']){
      await assert.rejects(f.proxy(path,{action,epoch:original.epoch}),denied)
    }
    await assert.rejects(f.proxy(path,{action:'new',projectKey:'opaque',epoch:original.epoch}),denied)
    f.revoke()
    await assert.rejects(f.proxy(path),denied)
    assert.deepEqual(f.calls,['start','session/list'])
  })

  test(first+' joins concurrent ensure/connect and preserves paging and disconnect across entries',async t=>{
    const f=await setup(t)
    const open=f[first]
    const other=f[first==='direct'?'remote':'direct']
    const [automatic,manual]=await Promise.all([open(path,ensure),other(path,connect)])
    assert.deepEqual(automatic,manual)
    assert.deepEqual(f.calls,['start','session/list'])
    const {epoch}=manual
    const second=await other(path,{action:'more',epoch})
    assert.deepEqual(second.rows.map(row=>row.title),['first','second'])
    assert.deepEqual(await open(path,ensure),second)
    const third=await open(path,{action:'more',epoch})
    assert.deepEqual(third.rows.map(row=>row.title),['first','second','third'])
    await other(path,{action:'disconnect',epoch})
    for(const call of [open,other]){
      assert.deepEqual(await call(path,ensure),{connected:false,paused:true})
      for(const mode of [{reuse:true},{recover:true}]){
        assert.deepEqual(await call(path,{action:'connect',epoch,...mode}),{connected:false,paused:true})
      }
      assert.equal((await call(path)).connected,false)
    }
    assert.deepEqual(f.calls,['start','session/list','session/list','session/list','close'])
    const fresh=await open(path,connect)
    assert.notEqual(fresh.epoch,epoch)
    assert.deepEqual(await other(path,ensure),fresh)
  })
}

test('unverified Serve and changed accounts cannot see or take over another connection',async t=>{
  const {direct,remote,call,calls,switchAccount}=await setup(t)
  await call(host,undefined,path,ensure,403)
  await call(host,'other@example.invalid',path,connect,403)
  await call(local,login,path,connect,403)
  assert.deepEqual(calls,[])
  const {epoch}=await direct(path,connect)
  const original=await remote(path)
  assert.equal(original.connected,true)
  switchAccount()
  await call(host,login,path,ensure,403)
  await remote(path,connect,403)
  await remote(path,{action:'disconnect',epoch},403)
  const foreign=await remote(path)
  assert.equal(foreign.connected,false)
  assert.deepEqual(foreign.rows,[])
  assert.notEqual(foreign.scope,original.scope)
  assert.deepEqual(calls,['start','session/list'])
})

for(const online of [true,false]){
  test('loopback retains its own connection through a Serve transition, initially online='+online,async t=>{
    const f=await setup(t)
    f.setOnline(online)
    const {epoch}=await f.direct(path,connect)
    f.setOnline(!online)
    assert.equal((await f.direct(path,ensure)).epoch,epoch)
    if(online)await f.call(host,login,path,connect,403)
    else await f.remote(path,connect,403)
    await f.direct(path,{action:'disconnect',epoch})
    assert.deepEqual(f.calls,['start','session/list','close'])
  })
}
