import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mobileServer} from '../src/http.mjs';
import {createOwnerMode} from '../src/owner-mode.mjs';

const root='/api/shared/workspace';
const mobile={'x-mobile-request':'1'};
async function setup(t,windows=false) {
  const calls=[];
  const gateway={shared:{available:async()=>false}};
  const owner=createOwnerMode({gateway,sharedWorkspace:true,host:{platform:windows?'win32':'darwin'}});
  const server=mobileServer(gateway,{owner,windows,startup:{status:()=>({phase:'waiting',message:'等待任务完成'})},
    workspace:async(route,input,ctx)=>{
      calls.push({route,input,ctx});
      return {ok:true};
    }});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections()});
  const origin='http://127.0.0.1:'+server.address().port;
  return {calls,origin,get:(path,headers=mobile)=>fetch(origin+path,{headers}),
    post:(path,body,headers={})=>fetch(origin+path,{method:'POST',headers:{
      ...mobile,origin,'content-type':'application/json','x-owner-generation':'current',...headers
    },body:JSON.stringify(body)})};
}

for(const windows of [false,true]){
test(`${windows?'Windows':'Mac'} exposes diagnostics while waiting and refuses old owner and independent writes`,async t=>{
  const {get,post,calls}=await setup(t,windows);
  assert.equal((await (await get('/api/owner/status')).json()).sharedWorkspace,true);
  const state=await (await get('/api/shared/status')).json();
  assert.equal(state.available,false);
  for (const path of ['/api/connection','/api/scope','/api/threads','/api/threads/'+randomUUID(),'/api/tasks','/api/list-events'])
    assert.equal((await get(path)).status,410,path);
  assert.equal(state.startup.phase,'waiting');
  for(const path of ['/api/owner/take','/api/owner/release','/api/threads/'+randomUUID()+'/messages'])
    assert.equal((await post(path,{})).status,410,path);
  assert.equal(calls.length,0);
});

test(`${windows?'Windows':'Mac'} shared workspace validates origin, direct browser and payload before dispatch`,async t=>{
  const {get,post,calls}=await setup(t,windows);
  const path=root+'/threads';
  assert.equal((await get(path,{})).status,403);
  assert.equal((await get(path,{...mobile,'x-tailagent-link':'1'})).status,403);
  assert.equal((await post(path,{},{origin:'https://example.org'})).status,403);
  assert.equal((await post(path,{files:[]})).status,400);
  assert.equal(calls.length,0);
  assert.equal((await post(path,{text:'test'})).status,200);
  assert.equal(calls[0].ctx.generation,'current');
  assert.equal((await get(path+'?preview=1')).status,200);
  assert.equal(calls[1].route,'/threads?preview=1');
});
}

test('Windows without workspace keeps the legacy connection endpoint',async t=>{
  const server=mobileServer({check:async()=>({ready:true})},{windows:true});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections()});
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/connection',{headers:mobile});
  assert.deepEqual(await response.json(),{ready:true});
});

test('shared uploads deliver validated files with workspace metadata',async t=>{
  const {origin,calls}=await setup(t);
  const body=new FormData();
  body.append('payload',JSON.stringify({clientId:randomUUID(),text:'check',action:'send'}));
  body.append('files',new Blob(['hello'],{type:'text/plain'}),'example.txt');
  const response=await fetch(origin+root+'/threads/'+randomUUID(),{
    method:'POST',headers:{...mobile,origin,'x-owner-generation':'current'},body});
  assert.equal(response.status,200,await response.text());
  assert.equal(calls[0].input.files[0].name,'example.txt');
});

test('shared workspace refuses a remote action after the requesting identity changes',async t=>{
  const host='relay.test.ts.net:10443';
  let allowed=true,submitted=false;
  const server=mobileServer({shared:{}},{
    tailnetHost:host,
    identifyOwner:async()=>({key:'mac',recheck:async()=>allowed}),
    workspace:async(_route,_body,ctx)=>{
      allowed=false;
      await ctx.authorize();
      submitted=true;
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections()});
  const {request}=await import('node:http');
  const req=request({hostname:'127.0.0.1',port:server.address().port,path:root+'/threads',method:'POST',
    headers:{...mobile,host,origin:'https://'+host,'content-type':'application/json'}});
  req.end('{}');
  const [response]=await once(req,'response');
  response.resume();
  assert.equal(response.statusCode,403);
  assert.equal(allowed,false);
  assert.equal(submitted,false);
});
