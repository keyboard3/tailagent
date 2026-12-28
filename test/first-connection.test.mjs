import test from 'node:test'
import assert from 'node:assert/strict'
import {get, request} from 'node:http'
import {EventEmitter, once} from 'node:events'
import {mobileServer} from '../src/http.mjs'
import {createFirstConnection, probeEntrance} from '../src/first-connection.mjs'

const host='studio.example.ts.net:10443'
const url='https://'+host+'/'
const environment=async()=>({runtime:'ready',assistant:'read-only'})
const network=async()=>({code:'ready',host})
const local={'X-Mobile-Request':'1'}
async function serve(t,options){
  const server=mobileServer({},{
    windows:true,tailnetHost:host,
    web:{serveAsset:async()=>({status:200,headers:{'Content-Type':'text/html'},body:'<html></html>'})},
    owner:undefined,...options
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const root='http://127.0.0.1:'+server.address().port
  const read=(headers=local,path='/api/first-connection',method='GET')=>new Promise((resolve,reject)=>{
    request(root+path,{headers,method},res=>{
      let body=''
      res.on('data',chunk=>body+=chunk)
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}))
    }).on('error',reject).end()
  })
  return Object.assign(read,{root})
}

test('only direct local UI requests run diagnostics, including under Web control',async t=>{
  let calls=0
  const read=await serve(t,{tailnetHost:undefined,owner:{legacy(){throw Error('wrong route')}},
    connectionOptions:{environment,network:async()=>{calls++;return {code:'local'}}}})
  for(const headers of [{},{...local,Origin:'https://elsewhere.invalid'},{...local,'Sec-Fetch-Site':'cross-site'},
    {...local,Forwarded:'for=127.0.0.1'},{...local,'X-Forwarded-For':'127.0.0.1'},
    {...local,'Tailscale-User-Login':'local'},{...local,'X-Mobidesk-Link':'1'}]){
    assert.equal((await read(headers)).status,403)
  }
  assert.equal((await read(local,undefined,'POST')).status,403)
  assert.equal(calls,0)
  const result=await read()
  assert.equal(result.headers['cache-control'],'no-store')
  assert.deepEqual(JSON.parse(result.body),{runtime:'ready',assistant:'read-only',network:'local',https:'unchecked'})
  assert.equal(calls,1)
})

test('an HTTPS check must reach this listener and its HTML shell, without leaking a persistent marker',async t=>{
  const reqHeaders={Host:host,'X-TailAgent-Connect':'1'}
  const probe=async(target,proof)=>{
    assert.equal(target,url)
    for(const headers of [{Host:host},{...reqHeaders,'Tailscale-Funnel-Request':'1'},{}]){
      assert.equal((await read(headers,'/')).headers['x-tailagent-connection'],undefined)
    }
    return probeEntrance(target,proof,(_,options,cb)=>get(read.root,{...options,headers:{...options.headers,Host:host}},cb))
  }
  const read=await serve(t,{connectionOptions:{environment,network,probe},web:{
    serveAsset:async()=>({status:200,headers:{'Content-Type':'text/html; charset=utf-8'},body:'ok'})
  }})
  // Substitute only the network transport. Keep the normal Host and request handlers.
  assert.equal((await read({...local,Host:host})).status,403)
  assert.equal((await read(reqHeaders,'/')).headers['x-tailagent-connection'],undefined)
  const result=await read()
  assert.deepEqual(JSON.parse(result.body),{runtime:'ready',assistant:'read-only',network:'ready',https:'ready',url})
  assert.equal((await read(reqHeaders,'/')).headers['x-tailagent-connection'],undefined)
})

test('mismatched hosts and failed routes never start an HTTPS request or disclose the host',async()=>{
  for(const route of [{code:'ready',host:'other.example.ts.net:10443'},{code:'conflict',host},{code:'funnel',host}]){
    let calls=0
    const check=createFirstConnection({tailnetHost:host,environment,network:async()=>route,probe:()=>{calls++}})
    const result=await check.check()
    assert.equal(result.https,'unchecked')
    assert.ok(!JSON.stringify(result).includes('ts.net'))
    assert.equal(calls,0)
  }
})

test('concurrent checks share work and a later failure clears the result',async()=>{
  let count=0
  const check=createFirstConnection({tailnetHost:host,environment,network,probe:async()=>{
    if(++count>1)throw Error('private details')
    return 'ready'
  }})
  const [a,b]=await Promise.all([check.check(),check.check()])
  assert.equal(a.url,url)
  assert.equal(b.url,url)
  assert.equal(count,1)
  const failure=await check.check()
  assert.equal(failure.https,'unreachable')
  assert.ok(!failure.url)
  assert.equal(check.proof,undefined)
})

test('TLS, DNS, timeout, redirect, wrong response and wrong marker stay distinct from success',async()=>{
  for(const [code,state] of [['CERT_HAS_EXPIRED','tls'],['ENOTFOUND','dns'],['ABORT_ERR','unreachable']]){
    const result=await probeEntrance(url,'nonce',(_,opts)=>{
      assert.equal(opts.rejectUnauthorized,true)
      const req=new EventEmitter()
      queueMicrotask(()=>req.emit('error',{code}))
      return req
    })
    assert.equal(result,state)
  }
  for(const [statusCode,type,marker] of [[302,'text/html','nonce'],[200,'application/json','nonce'],[200,'text/html','stale']]){
    const result=await probeEntrance(url,'nonce',(_,opts,cb)=>{
      cb({statusCode,headers:{'content-type':type,'x-tailagent-connection':marker},destroy(){}})
      return new EventEmitter()
    })
    assert.equal(result,'wrong-service')
  }
})
