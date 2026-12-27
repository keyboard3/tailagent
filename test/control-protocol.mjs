// Local, synthetic Responses fixture. No real account, project, login, or model invocation.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {createOwnerClient} from '../src/owner-client.mjs'
import {ownerControl} from '../src/owner-control.mjs'
import {isolatedBrowser} from '../src/control-browser.mjs'

const exe=process.argv[2]
assert.ok(exe,'Pass the path to the installed Codex executable')
const dir=await mkdtemp(join(await realpath(tmpdir()),'mobidesk-probe-'))
const env={CODEX_HOME:dir,USERPROFILE:dir,HOME:dir,APPDATA:dir,LOCALAPPDATA:dir,GIT_ALLOW_PROTOCOL:'file'}
for(const k of ['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT','ComSpec','ProgramFiles','ProgramFiles(x86)'])if(process.env[k])env[k]=process.env[k]
let calls=0,accepted=false,returned=false,emitted=false
const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url.endsWith('/responses')){res.writeHead(404);res.end();return}
  const chunks=[]
  for await(const item of req)chunks.push(item)
  const data=JSON.parse(Buffer.concat(chunks))
  calls++
  accepted ||= data.tools.some(t=>t.name==='mobidesk_open')
  returned ||= JSON.stringify(data.input).includes('fixture-success')
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const event=(type,value)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...value})+'\n\n')
  const response={id:'resp_'+calls,object:'response',created_at:Math.floor(Date.now()/1000),status:'in_progress',output:[]}
  event('response.created',{response})
  const item=calls===1?{type:'function_call',name:'mobidesk_open',arguments:'{"url":"https://isolated.example.test/"}',call_id:'call_1',id:'fc_1',status:'completed'}:
    {type:'message',id:'msg_2',role:'assistant',content:[{type:'output_text',text:'done'}],status:'completed'}
  event('response.output_item.added',{output_index:0,item})
  event('response.output_item.done',{output_index:0,item})
  event('response.completed',{response:{...response,status:'completed',output:[item]}})
  res.end()
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const control=ownerControl(process.platform,{open:(url,signal)=>isolatedBrowser(url,signal,
  route=>route.fulfill({contentType:'text/html',body:'<h1>fixture-success</h1>'}))})
let finish
const done=new Promise(resolve=>{finish=resolve})
const client=createOwnerClient({executable:exe,cwd:dir,env,timeoutMs:15000,
  onEvent(method,p){
    if(method==='turn/completed')finish(p.turn.status)
    if(method==='error')console.log('Fixture error',p.error?.codexErrorInfo)
  },
  async onRequest(method,p){
    assert.equal(method,'item/tool/call')
    assert.equal(p.tool,'mobidesk_open')
    assert.equal(p.arguments.url,'https://isolated.example.test/')
    emitted=true
    return control.plan(p).run(true,async()=>{})
  }})
try{
  await writeFile(join(dir,'config.toml'),'model_provider="fixture"\nmodel="gpt-5"\n[features]\nplugins=false\nplugin_discovery_prefetch=false\napps=false\n[model_providers.fixture]\nname="fixture"\nwire_api="responses"\nbase_url="http://127.0.0.1:'+server.address().port+'/v1"\n')
  await client.start()
  const {thread}=await client.request('thread/start',{cwd:dir,ephemeral:true,modelProvider:'fixture',sandbox:'read-only',approvalPolicy:'never',dynamicTools:control.tools})
  control.enabled.add(thread.id)
  await client.request('turn/start',{threadId:thread.id,input:[{type:'text',text:'Use the fixture only.'}]})
  const status=await Promise.race([done,new Promise(r=>setTimeout(()=>r('timeout'),25000).unref())])
  console.log({status,calls,accepted,emitted,returned})
  assert.deepEqual([status,calls,accepted,emitted,returned],['completed',2,true,true,true])
}finally{
  control.dispose()
  server.close()
  server.closeAllConnections()
  await client.close().catch(()=>{})
  await rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:150})
}
