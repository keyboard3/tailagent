import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {createArtifactHandler} from '../mobile/dsh-bridge/artifacts.mjs'
import {artifacts,resolveArtifact,sendArtifact} from '../src/dsh-artifacts.mjs'
import {createPlatforms} from '../src/platforms.mjs'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {mobileServer} from '../src/http.mjs'

const path='/root/workspace/dsh-apps/water-checkin/dist/v1/app-v1.apk'
const bytes=Buffer.alloc(180000,42)
const sha256=createHash('sha256').update(bytes).digest('hex')
const text='[下载 app-v1.apk]('+path+')\n- SHA-256: '+sha256
const record={path,sha256,sessionId:'phone'}
async function listen(t,server){
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();server.closeAllConnections()})
  return 'http://127.0.0.1:'+server.address().port
}
async function temp(t){
  const root=await mkdtemp(join(tmpdir(),'dsh-files-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}))
  return root
}
test('only supported files linked in assistant messages resolve for this session',()=>{
  const [file]=artifacts(text,'a')
  assert.equal(file.sha256,sha256)
  assert.equal(file.name,'app-v1.apk')
  for(const x of ['../secret.pdf','%2e%2e/x.zip','x/.env.txt','x%5cy.png','file.js','secret.pdf?x=1','x%00.png'])
    assert.deepEqual(artifacts('[x](/root/workspace/'+x+')','a'),[])
  assert.throws(()=>resolveArtifact({id:'a',messages:[{role:'user',text}]},file.id))
  assert.throws(()=>resolveArtifact({id:'b',messages:[{role:'answer',text}]},file.id))
})
test('registered phone file streams through relay and changes are rejected',async t=>{
  const root=await temp(t)
  await mkdir(join(root,'dsh-apps/water-checkin/dist/v1'),{recursive:true})
  const target=join(root,path.slice('/root/workspace/'.length))
  await writeFile(target,bytes)
  const handler=createArtifactHandler({root,lookup:async()=>record})
  let phoneBusy=false
  const origin=await listen(t,createServer((req,res)=>{
    if(req.headers.authorization!=='Bearer test')return res.writeHead(401).end()
    if(phoneBusy)return res.writeHead(429).end()
    return handler(req,res)
  }))
  const file={...record,name:'app-v1.apk'}
  let checks=0
  const relay=await listen(t,createServer(async(req,res)=>{
    try{await sendArtifact(res,file,async()=>{checks++},async()=>({origin,token:'test'}))}
    catch(e){res.writeHead(e.statusCode||500).end()}
  }))
  const ok=await fetch(relay)
  assert.equal(ok.status,200)
  assert.equal(ok.headers.get('x-artifact-sha256'),sha256)
  assert.equal(ok.headers.get('content-type'),'application/vnd.android.package-archive')
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()),bytes)
  assert.equal(checks,3)
  phoneBusy=true
  assert.equal((await fetch(relay)).status,429)
  phoneBusy=false
  file.sessionId='wrong'
  assert.equal((await fetch(relay)).status,404)
  file.sessionId='phone'
  file.sha256='0'.repeat(64)
  assert.equal((await fetch(relay)).status,409)
  file.sha256=sha256
  await writeFile(target,'changed')
  assert.equal((await fetch(relay)).status,409)
})
test('owner route binds download to scope, epoch and live assistant message',async t=>{
  const workspace=await temp(t)
  const platforms=createPlatforms({workspace,discover:async()=>({dshphone:{}}),makeClient:({onEvent})=>({
    async start(){return {protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}}},
    async request(method){
      if(method==='session/list')return {sessions:[{sessionId:'phone',cwd:'/root/workspace'}]}
      if(method==='session/load')onEvent('session/update',{sessionId:'phone',update:{
        sessionUpdate:'agent_message_chunk',content:{type:'text',text}}})
      return {}
    },async close(){}
  })})
  const owner=createOwnerMode({platforms})
  t.after(()=>owner.close())
  const origin=await listen(t,mobileServer({},{owner,windows:true}))
  const headers={origin,'X-Mobile-Request':'1','Content-Type':'application/json'}
  const api=(route,data)=>fetch(origin+'/api/owner/'+route,{headers,method:data?'POST':'GET',body:JSON.stringify(data)})
  headers['X-Owner-Generation']=(await (await api('status')).json()).generation
  const base='platforms/dshphone'
  const {rows,epoch}=await (await api(base,{action:'connect'})).json()
  const route=base+'/'+rows[0].id
  const view=await (await api(route,{action:'open',epoch})).json()
  const [card]=view.messages[0].artifacts
  assert.deepEqual(Object.keys(card),['id','name','sha256'])
  const body={action:'download',epoch,artifact:card.id}
  assert.equal((await api(route,{...body,epoch:'old'})).status,409)
  assert.equal((await api(route,{...body,artifact:'a'.repeat(43)})).status,404)
  assert.equal((await api(route,{...body,artifact:path})).status,400)
  const ctx={local:true,generation:headers['X-Owner-Generation'],download:async(file,authorize)=>{
    await authorize()
    assert.equal(file.path,path)
    assert.equal(file.sessionId,'phone')
    return true
  }}
  assert.equal(await owner.request('/'+route,body,ctx),true)
  headers.origin='https://example.invalid'
  assert.equal((await api(route,body)).status,403)
})
