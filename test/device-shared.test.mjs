import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createDevices} from '../src/devices.mjs'
import {createDevicePolicy} from '../src/device-policy.mjs'

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'device-shared-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const peers=['a','b'].map((name,i)=>({id:name.repeat(43),name,os:i?'Mac':'Windows',online:true}))
  const ctx={principal:{key:'me',recheck:async()=>true},generation:'session'}
  const devices=peers.map((peer,i)=>{
    const other=peers[1-i]
    const options={
      directory:async()=>({...peer,peers:new Map([[other.id,other]])}),
      policy:createDevicePolicy(join(root,peer.name)),
      send:async(target,op,msg)=>{
        assert.equal(target.id,other.id)
        return devices[1-i].relay.route('/devices/'+op,JSON.parse(JSON.stringify(msg)),{...ctx,linkRequest:true})
      }
    }
    const device={options,peer,other,ctx,workspace:async path=>path==='/status'?{available:true}:{path}}
    device.start=()=>{
      device.relay?.close()
      device.relay=createDevices({...options,workspace:(...args)=>device.workspace(...args)})
    }
    device.start()
    t.after(()=>device.relay.close())
    device.call=(path,body)=>device.relay.route(path,body,ctx)
    device.via=(path,body)=>device.call('/via/'+other.id+'/shared/'+path,body)
    device.disable=async disabled=>device.call('/devices/disable',{id:other.id,disabled,version:(await device.call('/devices')).devices[0].version})
    return device
  })
  return devices
}

test('both directions discover shared capability and preserve query, generation, images and uploads',async t=>{
  const [a,b]=await fixture(t)
  await Promise.all([a,b].map(async d=>{
    const info=await d.call('/devices')
    assert.equal(info.autoShared,true)
    assert.equal(info.devices[0].shared,true)
    assert.equal(info.devices[0].disabled,false)
    assert.equal(info.devices[0].role,undefined)
    assert.deepEqual(await d.via('status'),{available:true})
    const changes = '/threads/01234567-89ab-7000-8000-000000000001/changes?file=' + 'x'.repeat(43) + '&full=1'
    assert.deepEqual(await d.via('workspace'+changes),{path:changes})
    assert.deepEqual(await d.via('workspace/threads?cursor=a%2Fb'),{path:'/threads?cursor=a%2Fb'})
    for(const path of ['/threads?cursor=a%2Fb&deferUnread=1','/unread?ticket=123']){
      assert.deepEqual(await d.via('workspace'+path),{path})
    }
  }))
  b.workspace=async(path,body,ctx)=>{
    assert.equal(ctx.generation,'session')
    await ctx.authorize()
    if(path==='/threads'){
      assert.equal(ctx.method,'POST')
      assert.ok(body.files[0] instanceof File)
      assert.equal(await body.files[0].text(),'hello')
      return {state:'accepted'}
    }
    return {bytes:Buffer.from('image'),mime:'image/png'}
  }
  assert.deepEqual(await a.via('workspace/threads',{files:[new File(['hello'],'a.txt')]}),{state:'accepted'})
  assert.deepEqual((await a.via('workspace/threads/id/images/key?generation=session')).bytes,Buffer.from('image'))
})

test('disabling either end persists across restart and prevents access in both directions',async t=>{
  const [a,b]=await fixture(t)
  await Promise.all([a.via('status'),b.via('status')])
  const stale=(await a.call('/devices')).devices[0].version
  await a.disable(true)
  await assert.rejects(a.call('/devices/disable',{id:b.peer.id,disabled:false,version:stale}),{statusCode:409})
  a.start()
  assert.equal((await a.call('/devices')).devices[0].disabled,true)
  assert.equal((await b.call('/devices')).devices[0].shared,false)
  await assert.rejects(a.via('status'))
  await assert.rejects(b.via('status'))
  await a.disable(false)
  assert.equal((await b.via('status')).available,true)
  await assert.rejects(a.call('/devices/connect',{id:b.peer.id,role:'control'}))
  await assert.rejects(a.call('/via/'+b.peer.id+'/threads'))
})

test('denies missing callback, offline peer, forged grant and stale identity',async t=>{
  const [a,b]=await fixture(t)
  const send=a.options.send
  a.options.send=async()=>({linked:true,id:b.peer.id})
  a.start()
  assert.equal((await a.call('/devices')).devices[0].shared,false)
  a.options.send=send
  a.start()
  b.peer.online=false
  assert.equal((await a.call('/devices')).devices[0].shared,false)
  b.peer.online=true
  await assert.rejects(b.relay.route('/devices/invoke',{id:a.peer.id,grant:'x'.repeat(43),path:'/shared/status'},
    {...b.ctx,linkRequest:true}))
  await assert.rejects(a.relay.route('/via/'+b.peer.id+'/shared/status',undefined,
    {principal:{key:'me',recheck:async()=>false}}))
})

test('revocation during a write blocks the remote authorization checkpoint',async t=>{
  const [a,b]=await fixture(t)
  const reached=Promise.withResolvers(),resume=Promise.withResolvers()
  let wrote=false
  b.workspace=async(path,body,{authorize})=>{
    if(path==='/status')return {available:true}
    reached.resolve()
    await resume.promise
    await authorize()
    wrote=true
    return {state:'accepted'}
  }
  const result=assert.rejects(a.via('workspace/threads',{text:'test'}))
  await reached.promise
  await a.disable(true)
  resume.resolve()
  await result
  assert.equal(wrote,false)
})

import {mobileServer} from '../src/http.mjs'
import {request} from 'node:http'
import {once} from 'node:events'

test('two HTTP relays route the workspace in either direction without owner takeover',async t=>{
  const hosts=['mac.example.ts.net:10443','pc.example.ts.net:10443']
  const peers=hosts.map((dns,i)=>({id:String(i).repeat(43),os:i?'Windows':'Mac',dns,online:true}))
  const servers=[]
  function call(i,path,body,link=false){
    return new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:servers[i].address().port,path:'/api/owner'+path,
        headers:{Host:hosts[i],Origin:'https://'+hosts[i],'X-Mobile-Request':'1','X-Owner-Generation':'sample',
          'Content-Type':'application/json',...(link?{'X-MobiDesk-Link':'1'}:{'Sec-Fetch-Site':'same-origin'})},
        method:body?'POST':'GET'},async res=>{
          let text=''
          for await(const chunk of res)text+=chunk
          if(res.statusCode!==200)return reject(Error(String(res.statusCode)+' '+text))
          resolve(JSON.parse(text))
        })
      req.on('error',reject)
      req.end(body?JSON.stringify(body):undefined)
    })
  }
  for(const [i,peer] of peers.entries()){
    const other=peers[1-i]
    const server=mobileServer({shared:{}},{owner:{},windows:!!i,tailnetHost:hosts[i],
      identifyOwner:async()=>({key:'login'+i,recheck:async()=>true}),
      deviceOptions:{directory:async()=>({...peer,peers:new Map([[other.id,other]])}),
        policy:{disabled:async()=>false},
        send:(_,operation,data)=>call(1-i,'/devices/'+operation,data,true)},
      workspace:async(path,body,ctx)=>{
        await ctx.authorize()
        return {available:true,path,body,host:i,generation:ctx.generation}
      }})
    servers.push(server)
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(()=>{server.close();server.closeAllConnections()})
  }
  for(const i of [0,1]){
    const device=(await call(i,'/devices')).devices[0]
    assert.ok(device.shared)
    const root='/via/'+device.id+'/shared/workspace/threads'
    assert.equal((await call(i,root+'?cursor=a%2Fb')).path,'/threads?cursor=a%2Fb')
    const body={text:'fixture'}
    assert.deepEqual(await call(i,root,body),{host:1-i,body,available:true,path:'/threads',generation:'sample'})
    await assert.rejects(call(i,'/via/'+device.id+'/take',{}))
  }
})

test('entry-specific device display names persist without changing names, links or disable state',async t=>{
  const [a,b]=await fixture(t)
  const rename=(id,alias)=>a.call('/devices/alias',{id,alias})
  assert.equal((await a.call('/devices')).alias,'')
  await rename('local','  家里的电脑  ')
  await rename(b.peer.id,'工作电脑')
  a.start()
  const info=await a.call('/devices')
  assert.equal(info.alias,'家里的电脑')
  assert.equal(info.devices[0].alias,'工作电脑')
  assert.equal(info.devices[0].name,b.peer.name)
  assert.equal(info.devices[0].shared,true)
  assert.equal((await b.call('/devices')).alias,'')
  await a.disable(true)
  await rename(b.peer.id,'')
  const disabled=(await a.call('/devices')).devices[0]
  assert.equal(disabled.alias,'')
  assert.equal(disabled.disabled,true)
  await rename('local','')
  assert.equal((await a.call('/devices')).alias,'')
})

test('device names reject unknown devices, malformed names and unauthorized writes',async t=>{
  const [a]=await fixture(t)
  const path='/devices/alias'
  const body={id:'local',alias:'desk'}
  for(const alias of ['a'.repeat(49),'a\nb','\u202eexe',42,null]){
    await assert.rejects(a.call(path,{...body,alias}),{statusCode:400})
  }
  for(const id of ['../bad','z'.repeat(43)])await assert.rejects(a.call(path,{...body,id}),{statusCode:403})
  await assert.rejects(a.relay.route(path,body,{...a.ctx,linkRequest:true}),{statusCode:403})
  await assert.rejects(a.relay.route(path,body,{principal:{key:'me',recheck:async()=>false}}),{statusCode:403})
})
