import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {supervise} from '../src/supervisor.mjs'
import {managementClient,managementRequest} from '../src/maintenance.mjs'
import {createReleaseManager,releaseStore,probeRelease} from '../src/release-manager.mjs'
import {createWebProcess} from '../src/web-process.mjs'
import {installationRoot} from '../src/install-root.mjs'
import {mobileServer} from '../src/http.mjs'
import {once} from 'node:events'
import {fork} from 'node:child_process'

const base='a'.repeat(40),next='b'.repeat(40)
test('TailAgent installs can switch back to a previously managed release', t => {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'tailagent-layout-')))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}))
  mkdirSync(join(root,'.local','supervisor'),{recursive:true})
  writeFileSync(join(root,'.tailagent-revision'),base)
  const store=releaseStore(root)
  for(const [prefix,version] of [['mobidesk',next],['tailagent','c'.repeat(40)]]) {
    const dir=join(root,'.'+prefix+'-releases',version)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'.'+prefix+'-revision'),version)
    store.save(version,store.current.version)
    assert.equal(installationRoot(dir),root)
    assert.equal(releaseStore(root).path(version),dir)
  }
  assert.equal(store.path(store.current.previous),join(root,'.mobidesk-releases',next))
})
async function until(test){
  for(let n=0;n<200;n++){if(test())return;await wait(5)}
  assert.fail('timeout')
}
function fixture(t,{probe=async()=>true,webOnly=false,prepare=async()=>{}}={}){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'manager-test-')))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}))
  mkdirSync(join(root,'.local','supervisor'),{recursive:true})
  const other=join(root,'.mobidesk-releases',next)
  for(const loc of [root,other]){
    mkdirSync(join(loc,'src'),{recursive:true})
    writeFileSync(join(loc,'src','main.mjs'),webOnly?'shared':loc)
    writeFileSync(join(loc,'.mobidesk-revision'),loc===root?base:next)
    for(const name of ['package.json','package-lock.json'])writeFileSync(join(loc,name),'{}')
  }
  const store=releaseStore(root)
  const children=[]
  let c
  const manager=createReleaseManager({control:()=>c,store,source:{check:async()=>next,prepare},probe})
  c=supervise({manager,report:()=>{},stable:50,retry:30,backoff:5,launch(){
    const child=new EventEmitter()
    Object.assign(child,{dir:manager.location(),sent:[],connected:true,send(packet){
      child.sent.push(packet)
      if(packet.type==='replace-web')setImmediate(()=>child.emit('message',{type:'web-replaced',id:packet.id,ok:true}))
    }})
    manager.bind(child)
    children.push(child)
    return child
  }})
  const start=child=>child.emit('message',{type:'listening'})
  start(children[0])
  async function update(){
    manager.command({id:'check',action:'check'})
    await until(()=>manager.state().latest===next)
    manager.command({id:'approval',action:'update',revision:next})
  }
  function close(child){
    child.emit('message',{type:'draining'})
    child.emit('close',0)
  }
  t.after(()=>{
    if(c.state().phase==='waiting')c.request('cancel')
    c.request('stop')
    close(children.at(-1))
  })
  return {manager,children,first:children[0],start,close,c,root,other,update}
}

test('local management requires origin, a fresh generation and a known typed command',async t=>{
  const calls=[]
  const owner={request:async()=>({generation:'g',mode:'desktop',host:'Windows'})}
  const maintenance={call:async(action)=>{calls.push(action);return {managed:true,phase:'idle'}}}
  const server=mobileServer({},{owner,maintenance,windows:true})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>server.close())
  const url='http://127.0.0.1:'+server.address().port
  const call=(body,headers={})=>fetch(url+'/api/owner/maintenance',{
    headers:{'X-Mobile-Request':'1','Content-Type':'application/json',Origin:url,'X-Owner-Generation':'g',...headers},
    method:'POST',body:JSON.stringify(body)
  })
  for(const [body,headers] of [[{action:'restart'},{Origin:'https://example.org'}],
    [{action:'restart'},{'X-Owner-Generation':'stale'}],[{action:'stop'}],[{action:'check',url:'bad'}],
    [{action:'restart'},{'X-MobiDesk-Link':'1'}],[{action:'restart'},{'X-Forwarded-For':'127.0.0.1'}]]){
    assert.ok((await call(body,headers)).status>=400)
  }
  assert.equal((await call({action:'restart'})).status,200)
  assert.deepEqual(calls,['restart'])
})

test('remote maintenance binds owner, identity and generation up to the drain',async()=>{
  let paired=false,valid=true,generation='a',guard
  const owner={request:async()=>({mode:'phone',paired,generation})}
  const ctx={principal:{key:'x',recheck:async()=>valid},generation}
  const client={call(action,rev,g){guard=g;return {}}}
  const post=()=>managementRequest(owner,client,{action:'restart'},ctx)
  await assert.rejects(post(),{statusCode:403})
  paired=true;await post()
  assert.ok(await guard())
  valid=false;assert.equal(await guard(),false)
  valid=true;generation='b';assert.equal(await guard(),false)
  assert.equal((await managementRequest(owner,undefined,undefined,ctx)).managed,false)
})

test('IPC timeout does not retry an ambiguous update and late replies do not resolve another call',async()=>{
  const channel=Object.assign(new EventEmitter(),{connected:true,sent:[],send(p){this.sent.push(p)}})
  const client=managementClient(channel,{}, {timeout:35})
  await assert.rejects(client.call('restart',undefined,async()=>true),{statusCode:409})
  assert.equal(channel.sent.length,1)
  const read=client.call('status')
  channel.emit('message',{type:'management-result',id:channel.sent[0].id,state:'late'})
  channel.emit('message',{type:'management-result',id:channel.sent[1].id,state:'fresh'})
  assert.equal(await read,'fresh')
  channel.emit('disconnect')
})

test('busy drain can be cancelled, a stale approval cannot restart the worker',async t=>{
  const f=fixture(t)
  await f.update()
  await until(()=>f.first.sent.length)
  assert.equal(f.first.sent[0].approval,'approval')
  f.first.emit('message',{type:'busy'})
  assert.equal(f.manager.state().canCancel,true)
  f.manager.command({action:'cancel'})
  await wait(45)
  assert.equal(f.first.sent.filter(p=>p.type==='drain').length,1)
  f.manager.command({action:'restart',id:'new'})
  await until(()=>f.c.state().phase==='checking')
  f.first.emit('message',{type:'denied'})
  assert.equal(f.manager.state().phase,'failed')
  assert.equal(f.children.length,1)
})

test('a planned close switches only after the old worker exits, verifies, then permits rollback',async t=>{
  const f=fixture(t)
  assert.equal(installationRoot(f.other),f.root)
  await f.update()
  await until(()=>f.first.sent.length)
  assert.throws(()=>f.manager.command({id:'again',action:'restart'}))
  assert.equal(f.manager.location(),f.root)
  f.close(f.first)
  await until(()=>f.children.length===2)
  assert.equal(f.children[1].dir,f.other)
  assert.equal(releaseStore(f.root).current.version,base)
  f.start(f.children[1])
  await until(()=>f.manager.state().version===next)
  assert.equal(releaseStore(f.root).current.previous,base)
  assert.throws(()=>f.manager.command({action:'rollback',revision:next}))
  f.manager.command({action:'rollback',id:'r',revision:base})
  await until(()=>f.c.state().phase==='checking')
  f.close(f.children[1]);await until(()=>f.children.length===3)
  f.start(f.children[2])
  await until(()=>f.manager.state().version===base)
  assert.equal(releaseStore(f.root).current.previous,next)
})

for(const reason of ['crash','health'])test('failed trial restores last verified release: '+reason,async t=>{
  const f=fixture(t,{probe:async path=>path===f.root})
  await f.update()
  await until(()=>f.first.sent.length)
  f.close(f.first)
  await until(()=>f.children.length===2)
  if(reason==='crash')f.children[1].emit('close',1)
  else{
    f.start(f.children[1])
    await until(()=>f.c.state().phase==='checking')
    f.close(f.children[1])
  }
  await until(()=>f.children.length===3)
  assert.equal(f.children[2].dir,f.root)
  f.start(f.children[2])
  await until(()=>f.manager.state().phase==='rolled-back')
  assert.equal(releaseStore(f.root).current.version,base)
})

test('failed build cannot drain and UI-only update keeps owner alive',async t=>{
  const bad=fixture(t,{prepare:async()=>{throw Error('local secret')}})
  await bad.update()
  await until(()=>bad.manager.state().phase==='failed')
  assert.doesNotMatch(bad.manager.state().message,/secret/)
  assert.ok(!bad.first.sent.some(p=>p.type==='drain'))
  const good=fixture(t,{webOnly:true})
  await good.update()
  await until(()=>good.manager.state().version===next)
  assert.equal(good.children.length,1)
  assert.equal(good.first.sent[0].type,'replace-web')
})

test('only HTTP modules are hot eligible and an older worker still drains',async t=>{
  const f=fixture(t,{webOnly:true})
  for(const dir of [f.root,f.other]){
    mkdirSync(join(dir,'src','http-routes'))
    writeFileSync(join(dir,'src','http-routes','read.mjs'),dir)
  }
  const store=releaseStore(f.root)
  assert.equal(store.hotMode(base,next),'routes')
  writeFileSync(join(f.other,'src','main.mjs'),'new execution code')
  assert.equal(store.hotMode(base,next),undefined)
  writeFileSync(join(f.other,'src','main.mjs'),'shared')
  await f.update()
  await until(()=>f.first.sent.some(packet=>packet.type==='drain'))
  assert.equal(f.manager.state().version,base)
})

test('hot release probes a private candidate and keeps the busy worker through update and rollback',async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hot-manager-')))
  const other=join(root,'.mobidesk-releases',next)
  mkdirSync(join(root,'.local','supervisor'),{recursive:true})
  for(const dir of [root,other]){
    const version=dir===root?base:next
    mkdirSync(join(dir,'dist','assets'),{recursive:true})
    mkdirSync(join(dir,'src'))
    for(const name of ['package.json','package-lock.json'])writeFileSync(join(dir,name),'{}')
    writeFileSync(join(dir,'.mobidesk-revision'),version)
    writeFileSync(join(dir,'dist','index.html'),'<html><script src="/assets/index-abcdefgh.js"></script></html>')
    writeFileSync(join(dir,'dist','assets','index-abcdefgh.js'),version)
    writeFileSync(join(dir,'src','http-routes.mjs'),`
      import {createRoutes as original} from '${new URL('../src/http-routes.mjs',import.meta.url).href}'
      export function createRoutes(runtime){
        const handle=original(runtime)
        return (req,res)=>{res.setHeader('X-Release','${version}');return handle(req,res)}
      }
    `)
  }
  const store=releaseStore(root)
  assert.equal(store.hotMode(base,next),'routes')
  writeFileSync(join(other,'src','owner-client.mjs'),'changed')
  assert.equal(store.hotMode(base,next),undefined)
  rmSync(join(other,'src','owner-client.mjs'))
  const web=createWebProcess({dist:join(root,'dist'),windows:true})
  const child=new EventEmitter(),channel=new EventEmitter()
  const send=peer=>(data,cb)=>setImmediate(()=>{peer.emit('message',data);cb?.()})
  Object.assign(child,{connected:true,send:send(channel)})
  Object.assign(channel,{connected:true,send:send(child)})
  const client=managementClient(channel,web,{root,listener:()=>server})
  const owner={request:async()=>({generation:'unchanged',mode:'phone',activeCount:1})}
  const server=mobileServer({},{maintenance:client,owner,web,windows:true})
  t.after(async()=>{
    channel.emit('disconnect')
    server.closeAllConnections()
    server.close()
    await web.close()
    rmSync(root,{recursive:true,force:true,maxRetries:4})
  })
  assert.ok(await web.restart())
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin='http://127.0.0.1:'+server.address().port
  const current=async()=>(await fetch(origin+'/')).headers.get('x-release')
  let allowed=true,failProbe=true,revoke=false,drains=0
  const manager=createReleaseManager({store,source:{check:async()=>next,prepare:async()=>{}},
    control:()=>({state:()=>({phase:'listening'}),request(){drains++;return false}}),
    probe:async(dir,{token})=>{
      if(failProbe)return false
      const ok=await probeRelease(dir,{origin,token,attempts:1})
      if(revoke)allowed=false
      return ok
    }})
  manager.bind(child)
  child.emit('message',{type:'listening',hotRoutes:true})
  await client.call('check')
  await until(()=>manager.state().latest===next)
  async function change(action,target){
    await client.call(action,target,async()=>allowed)
    await until(()=>['failed','idle'].includes(manager.state().phase))
    await wait(5)
  }
  await change('update',next)
  assert.equal(manager.state().phase,'failed')
  assert.equal(await current(),null)
  failProbe=false;revoke=true
  await change('update',next)
  assert.equal(manager.state().phase,'failed')
  assert.equal(allowed,false)
  assert.equal(await current(),null)
  assert.equal(releaseStore(root).current.version,base)
  allowed=true;revoke=false
  const save=store.save
  store.save=()=>{throw Error('pointer write failed')}
  await change('update',next)
  assert.equal(manager.state().phase,'failed')
  assert.equal(await current(),null)
  assert.equal(releaseStore(root).current.version,base)
  store.save=save
  await change('update',next)
  assert.equal(await current(),next)
  assert.equal(releaseStore(root).current.version,next)
  await change('rollback',base)
  assert.equal(await current(),base)
  assert.equal(releaseStore(root).current.version,base)
  assert.equal(drains,0)
})

test('real HTTP and IPC queue a restart across workers without a connected browser',async t=>{
  let control,origin
  const store={current:{version:base,previous:''},path:()=>'.'}
  const children=[]
  const manager=createReleaseManager({store,source:{},control:()=>control,probe:async()=>{
    const s=await call()
    return s.managed===true
  }})
  async function call(action){
    const headers={'X-Mobile-Request':'1',Origin:origin,'Content-Type':'application/json'}
    const api=origin+'/api/owner/'
    if(action)headers['X-Owner-Generation']=(await (await fetch(api+'status',{headers})).json()).generation
    const res=await fetch(api+'maintenance',{headers,method:action?'POST':'GET',body:action?JSON.stringify({action}):undefined})
    assert.equal(res.status,200)
    return res.json()
  }
  control=supervise({manager,report:()=>{},retry:80,backoff:10,launch(){
    const child=fork(new URL('./fixtures/maintenance-worker.mjs',import.meta.url),[children.length?'idle':'busy'],
      {windowsHide:true,stdio:['ignore','ignore','inherit','ipc'],execArgv:[]})
    children.push(child)
    child.on('message',p=>{if(p.type==='listening')origin='http://127.0.0.1:'+p.port})
    manager.bind(child)
    return child
  }})
  t.after(async()=>{
    if(control.state().phase==='waiting')control.request('cancel')
    control.request('stop')
    for(const child of children)if(child.connected)child.send({type:'finish-task'},()=>{})
    await control.done
  })
  await until(()=>control.state().phase==='listening')
  assert.equal((await call('restart')).phase,'waiting')
  await until(()=>manager.state().canCancel)
  assert.equal(children.length,1)
  assert.equal((await call('cancel')).phase,'idle')
  await call('restart')
  await until(()=>manager.state().canCancel)
  children[0].send({type:'finish-task'})
  await until(()=>children.length===2&&manager.state().phase==='idle')
  assert.equal((await call()).version,base)
  assert.equal(children[0].exitCode,0)
})
