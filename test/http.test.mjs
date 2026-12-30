import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm,readdir,stat} from 'node:fs/promises';
import {once} from 'node:events';
import {request} from 'node:http';
import {mobileServer} from '../src/http.mjs';

const id=randomUUID(), path='/api/threads/'+id;
test('owner preview forwarding and Server-Timing separate lookup from control checks',async t=>{
  const head=randomUUID()
  const owner={async request(route,body,ctx){
    assert.equal(route,'/threads/'+id)
    assert.equal(ctx.preview,!body)
    assert.equal(ctx.knownTurn,head)
    ctx.stage('lookup')
    ctx.stage('control')
    return body?{state:'accepted'}:{unchanged:true}
  }}
  const server=mobileServer({},{owner,windows:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();server.closeAllConnections()})
  const origin='http://127.0.0.1:'+server.address().port
  for(const method of ['GET','POST']){
    const response=await fetch(origin+'/api/owner/threads/'+id+'?preview=1&knownTurn='+head,{
      method,headers:{origin,'x-mobile-request':'1','content-type':'application/json'},
      body:method==='POST'?JSON.stringify({action:'send'}):undefined
    })
    assert.equal(response.status,200)
    assert.match(response.headers.get('server-timing'),/^prepare;dur=[\d.]+, dispatch;dur=[\d.]+, lookup;dur=[\d.]+, control;dur=[\d.]+$/)
    assert.deepEqual(await response.json(),method==='POST'?{state:'accepted'}:{unchanged:true})
  }
})
async function setup(t,gateway) {
  await mkdir('.tmp',{recursive:true});
  const records=await mkdtemp('.tmp/http-');
  t.after(()=>rm(records,{recursive:true,force:true}));
  return async () => {
    const server=mobileServer(gateway,{interval:20,records});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.close();server.closeAllConnections()});
    const origin='http://127.0.0.1:'+server.address().port;
    const post=(clientId,headers={})=>fetch(origin+path+'/messages',{
      method:'POST',headers:{origin,'content-type':'application/json','x-mobile-request':'1',...headers},
      body:JSON.stringify({clientId,text:'消息'})});
    return {post,records,origin};
  };
}
test('cross-site or malformed posts cannot reserve a request',async t=>{
  const {post,records,origin}=await (await setup(t,{}))();
  for (const h of [{origin:'https://example.org'},{'x-mobile-request':''},{'sec-fetch-site':'cross-site'},{'content-type':'text/plain'}])
    assert.equal((await post(randomUUID(),h)).status,403);
  assert.equal((await post('../abc')).status,400);
  assert.equal((await fetch(origin+'/package.json')).status,404);
  assert.deepEqual(await readdir(records),[]);
});
test('concurrent duplicate, lost acknowledgement and service restart submit once',async t=>{
  let count=0;
  const start=await setup(t,{send:async()=>{count++;throw Error('private')}});
  const {post,records}=await start(), key=randomUUID();
  const responses=await Promise.all([post(key),post(key)]);
  responses.push(await (await start()).post(key));
  for (const response of responses) assert.equal((await response.json()).state,'unknown');
  assert.equal(count,1);
  assert.equal((await stat(records+'/'+key)).size,0);
});

function uploadForm(clientId=randomUUID()) {
  const form=new FormData();
  form.append('clientId',clientId);
  form.append('text','');
  form.append('files',new File(['文件内容'],'note.txt'));
  return form;
}

function postUpload(origin, body, headers={}) {
  return fetch(origin+path+'/messages',{
    method:'POST',headers:{origin,'x-mobile-request':'1',...headers},body
  });
}

test('forwards repeated Web Files and shares request records with the JSON endpoint',async t=>{
  const calls=[];
  const {origin,post,records}=await (await setup(t,{async send(thread,message) {
    calls.push({thread,...message});
    return {state:'accepted'};
  }}))();
  const clientId=randomUUID(), form=uploadForm(clientId);
  const original=new Uint8Array([0,255,10,13,128]);
  form.append('files',new File([original],'diagram.png',{type:'image/png'}));
  assert.deepEqual(await (await postUpload(origin,form)).json(),{state:'accepted'});
  assert.deepEqual(await (await post(clientId)).json(),{
    state:'unknown',message:'已记录此请求，请核对会话。消息仍可能稍后执行。'
  });
  assert.equal(calls.length,1);
  const {thread,text,files}=calls[0];
  assert.deepEqual([thread,text,files.map(file=>file.name)],[id,'',['note.txt','diagram.png']]);
  assert.equal(await files[0].text(),'文件内容');
  assert.deepEqual(new Uint8Array(await files[1].arrayBuffer()),original);
  assert.deepEqual(await readdir(records),[clientId]);
});

test('rejects invalid multipart requests before reserving a request',async t=>{
  const {origin,records}=await (await setup(t,{}))();
  for (const headers of [{origin:'https://example.org'},{'x-mobile-request':''},{'sec-fetch-site':'cross-site'}]) {
    assert.equal((await postUpload(origin,uploadForm(),headers)).status,403);
  }
  assert.equal((await postUpload(origin,'invalid',{'content-type':'multipart/form-data'})).status,400);
  for (const change of [
    form=>form.append('text','duplicate'),
    form=>form.append('clientId',randomUUID()),
    form=>form.delete('text'),
    form=>form.delete('files'),
    form=>form.append('files','not a file'),
    form=>form.set('text',new File(['x'],'text.txt')),
    form=>form.append('extra','unexpected')
  ]) {
    const form=uploadForm();
    change(form);
    assert.equal((await postUpload(origin,form)).status,400);
  }
  const tooMany=uploadForm();
  for (let index=0;index<6;index++) tooMany.append('files',new File(['x'],`${index}.txt`));
  assert.equal((await postUpload(origin,tooMany)).status,413);
  const unsupported=uploadForm();
  unsupported.set('files',new File(['x'],'run.exe'));
  assert.equal((await postUpload(origin,unsupported)).status,415);
  const tenMiB=Buffer.alloc(10*1024**2);
  const oversized=uploadForm();
  oversized.set('files',new File([tenMiB],'first.txt'));
  oversized.append('files',new File([tenMiB,'x'],'second.txt'));
  assert.equal((await postUpload(origin,oversized)).status,413);
  const req=request(origin+path+'/messages',{method:'POST',headers:{
    origin,'x-mobile-request':'1','content-type':'multipart/form-data; boundary=x',
    'content-length':20*1024**2+128*1024+1
  }});
  req.flushHeaders();
  const [response]=await once(req,'response');
  response.resume();
  assert.equal(response.statusCode,413);
  const chunked=request(origin+path+'/messages',{method:'POST',headers:{
    origin,'x-mobile-request':'1','content-type':'multipart/form-data; boundary=x',
    'transfer-encoding':'chunked'
  }});
  chunked.write(tenMiB);
  chunked.write(tenMiB);
  chunked.end(Buffer.alloc(128*1024+1));
  const [streamedResponse]=await once(chunked,'response');
  streamedResponse.resume();
  assert.equal(streamedResponse.statusCode,413);
  assert.deepEqual(await readdir(records),[]);
});

test('bounds concurrent uploads through submission and releases a slot after finishing',{timeout:3000},async t=>{
  let calls=0;
  let start, release;
  const started=new Promise(resolve=>{start=resolve});
  const released=new Promise(resolve=>{release=resolve});
  t.after(release);
  const {origin,records}=await (await setup(t,{async send() {
    if (++calls===2) start();
    await released;
    return {state:'accepted'};
  }}))();
  const first=postUpload(origin,uploadForm()), second=postUpload(origin,uploadForm());
  await started;
  try {
    assert.equal((await postUpload(origin,uploadForm())).status,429);
    assert.equal((await readdir(records)).length,2);
  } finally {
    release();
    await Promise.allSettled([first,second]);
  }
  assert.equal((await postUpload(origin,uploadForm())).status,200);
  assert.equal(calls,3);
});
test('two subscribers share the snapshot and release polling after disconnect',async t=>{
  let count=0;
  const {origin}=await (await setup(t,{history:async()=>({count:++count})}))();
  const pages=await Promise.all([1,2].map(()=>fetch(origin+path+'/events')));
  const readers=pages.map(p=>p.body.getReader());
  for (const reader of readers) {
    let data='';
    while (!data.includes('data:')) data+=new TextDecoder().decode((await reader.read()).value);
    assert.match(data,/"count":1/);
    await reader.cancel();
  }
  await new Promise(r=>setTimeout(r,100));
  const previous=count;
  await new Promise(r=>setTimeout(r,100));
  assert.equal(count,previous);
});

test('Serve only accepts the configured HTTPS origin and ignores forwarded host',async t=>{
  const tailnetHost='test.tailtest.ts.net:10443';
  assert.throws(()=>mobileServer({},{tailnetHost:'*.ts.net:10443'}));
  const server=mobileServer({list:async()=>({threads:[]})},{tailnetHost});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const {request}=await import('node:http');
  function status(host,origin){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:server.address().port,
        path:path+'/messages',method:'POST',headers:{host,origin,
        'x-forwarded-host':tailnetHost,'x-mobile-request':'1','content-type':'application/json'}},
        r=>{r.resume();resolve(r.statusCode)});
      req.on('error',reject);
      req.end('{}');
    });
  }
  assert.equal(await status(tailnetHost,'https://'+tailnetHost),400);
  assert.equal(await status(tailnetHost,'http://'+tailnetHost),403);
  assert.equal(await status(tailnetHost,'https://test.tailtest.ts.net:8443'),403);
  assert.equal(await status('untrusted.example','https://'+tailnetHost),403);
});

test('pin only accepts same-origin boolean requests and never submits a turn',async t=>{
  const calls=[];
  const {origin,records}=await (await setup(t,{async pin(thread,pinned) {
    calls.push([thread,pinned]);
    return {state:'confirmed',pinned};
  }}))();
  const update=(body,headers={})=>fetch(origin+path+'/pin',{method:'POST',headers:{
    origin,'content-type':'application/json','x-mobile-request':'1',...headers},body:JSON.stringify(body)});
  for (const body of [{},{pinned:'true'},{sectionId:'arbitrary',pinned:true},null])
    assert.equal((await update(body)).status,400);
  assert.equal((await update({pinned:true},{origin:'https://untrusted.invalid'})).status,403);
  assert.equal((await update({pinned:true},{'x-mobile-request':''})).status,403);
  for (const pinned of [true,false])
    assert.deepEqual(await (await update({pinned})).json(),{state:'confirmed',pinned});
  assert.deepEqual(calls,[[id,true],[id,false]]);
  assert.deepEqual(await readdir(records),[]);
});

test('project navigation accepts only opaque keys, with pagination',async t=>{
  const key='aB12_-'.repeat(3)+'xy34';
  const {origin}=await (await setup(t,{
    async projects(){return {projects:[{name:'sample',key}]}},
    async projectThreads(value,cursor){
      assert.equal(value,key);
      assert.equal(cursor,'older');
      return {threads:[],nextCursor:null}
    }
  }))();
  const url=origin+'/api/projects';
  assert.deepEqual((await (await fetch(url)).json()).projects,[{name:'sample',key}]);
  assert.equal((await fetch(url+'/'+key+'/threads?cursor=older')).status,200);
  assert.equal((await fetch(url+'/%2Ftmp/threads')).status,404);
  assert.equal((await fetch(url+'/'+key+'/threads',{method:'POST'})).status,404);
});

test('models are read-only and served through the same-origin checks',async t=>{
  const catalog={models:[{id:'slug',displayName:'Model',efforts:['high']}]};
  let calls=0;
  const {origin}=await (await setup(t,{async models(){
    calls++;
    return catalog;
  }}))();
  const url=origin+'/api/models';
  for (const headers of [{origin:'https://untrusted.invalid'},{'sec-fetch-site':'cross-site'}])
    assert.equal((await fetch(url,{headers})).status,403);
  assert.equal((await fetch(url,{method:'POST',headers:{origin}})).status,404);
  const response=await fetch(url,{headers:{origin}});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),catalog);
  assert.equal(calls,1);
});

test('image snapshots use opaque same-origin URLs and only GET serves bytes',async t=>{
  const key='a_-'.repeat(10)+'Aa';
  const bytes=Buffer.from([0xff,0xd8,0xff]);
  const imagePath=path+'/images/'+key;
  const calls=[];
  const {origin}=await (await setup(t,{
    async history(thread){
      assert.equal(thread,id);
      return {turns:[{items:[{id:'image',kind:'answer',text:'',images:[{url:imagePath,alt:'截图'}]}]}]};
    },
    async image(thread,receivedKey){
      calls.push([thread,receivedKey]);
      return {bytes,mime:'image/jpeg'};
    }
  }))();
  const snapshot=await fetch(origin+path+'/events');
  const reader=snapshot.body.getReader();
  let frame='';
  while (!frame.includes('data:')) frame+=new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  assert.ok(frame.includes(imagePath));
  assert.doesNotMatch(frame,/base64|image\/jpeg/);

  for (const headers of [{origin:'https://untrusted.invalid'},{'sec-fetch-site':'cross-site'}])
    assert.equal((await fetch(origin+imagePath,{headers})).status,403);
  for (const suffix of ['?path=anything','/file.png'])
    assert.equal((await fetch(origin+imagePath+suffix)).status,404);
  assert.equal((await fetch(origin+path+'/images/%2Fprivate%2Fimage.png')).status,404);
  assert.equal((await fetch(origin+imagePath,{method:'POST',headers:{origin}})).status,405);

  const served=await fetch(origin+imagePath,{headers:{origin,'sec-fetch-site':'same-origin'}});
  assert.equal(served.status,200);
  assert.equal(served.headers.get('content-type'),'image/jpeg');
  assert.equal(served.headers.get('cache-control'),'no-store');
  assert.equal(served.headers.get('x-content-type-options'),'nosniff');
  assert.equal(served.headers.get('cross-origin-resource-policy'),'same-origin');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()),bytes);
  assert.deepEqual(calls,[[id,key]]);
});

test('a stale installed entry resolves to the new bundle without changing API or arbitrary paths',async t=>{
  const {writeFile}=await import('node:fs/promises');
  await mkdir('.tmp',{recursive:true});
  const dist=await mkdtemp('.tmp/entry-');
  t.after(()=>rm(dist,{recursive:true,force:true}));
  await writeFile(dist+'/index.html','<script src="/assets/index-newbuild.js"></script><link href="/assets/index-newstyle.css">');
  const server=mobileServer({},{dist});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/assets/';
  for (const [ext,name] of [['js','newbuild'],['css','newstyle']]) {
    const r=await fetch(url+'index-oldbuild.'+ext,{redirect:'manual'});
    assert.equal(r.status,307);
    assert.equal(r.headers.get('location'),'/assets/index-'+name+'.'+ext);
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal((await fetch(url+'index-'+name+'.'+ext,{redirect:'manual'})).status,404);
  }
  assert.equal((await fetch(url+'missing.js')).status,404);
});

test('launcher navigation may open only the static tailnet home, never APIs or embeds',async t=>{
  const {writeFile}=await import('node:fs/promises');
  const {request}=await import('node:http');
  const tailnetHost='test.tailtest.ts.net:10443';
  await mkdir('.tmp',{recursive:true});
  const dist=await mkdtemp('.tmp/launch-');
  t.after(()=>rm(dist,{recursive:true,force:true}));
  await writeFile(dist+'/index.html','<div id="app"></div>');
  const server=mobileServer({},{dist,tailnetHost});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const port=server.address().port;
  function status(path,headers={},method='GET'){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,path,method,headers:{
        host:tailnetHost,'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate',
        'sec-fetch-dest':'document',...headers
      }},res=>{res.resume();resolve(res.statusCode)});
      req.on('error',reject);
      req.end();
    });
  }
  assert.equal(await status('/'),200);
  assert.equal(await status('/?reload=1',{origin:'null','sec-fetch-site':'same-site'}),200);
  for (const headers of [{host:'untrusted.invalid'},{host:'127.0.0.1:'+port},
      {'sec-fetch-mode':'cors'},{'sec-fetch-dest':'iframe'},{'sec-fetch-dest':'empty'}])
    assert.equal(await status('/',headers),403);
  for (const pathName of ['/api/threads','/api/projects','/api/models',path,path+'/events','/mark.svg','/assets/index-oldbuild.js'])
    assert.equal(await status(pathName),403);
  for (const pathName of ['/',path+'/messages',path+'/pin'])
    assert.equal(await status(pathName,{},'POST'),403);
});

test('only explicit pre-dispatch errors permit retrying uploads after a server error', async t=>{
  const {origin}=await (await setup(t,{send:async()=>{
    throw Object.assign(new Error('存储异常'),{statusCode:500,notDispatched:true});
  }}))();
  const result=await postUpload(origin,uploadForm());
  assert.equal(result.status,500);
  assert.deepEqual(await result.json(),{state:'rejected',message:'存储异常'});
});

test('reply feed is same-origin, read-only and never cached',async t=>{
  const feed={now:1000,replies:[]};
  let calls=0;
  const {origin}=await (await setup(t,{replies:async()=>{calls++;return feed}}))();
  const url=origin+'/api/replies';
  assert.equal((await fetch(url,{headers:{origin:'https://example.org'}})).status,403);
  assert.ok((await fetch(url,{method:'POST',headers:{origin}})).status>=400);
  assert.equal(calls,0);
  const response=await fetch(url);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),feed);
  assert.equal(calls,1);
});

test('binds shared requests to a turn and rejects invalid control actions',async t=>{
  const turn=randomUUID(), calls=[];
  const {origin,post}=await (await setup(t,{
    async send(thread,message){calls.push([thread,message.sharedAction,message.expectedTurnId]);return {state:'accepted'}},
    async interrupt(thread,turnId){calls.push([thread,'interrupt',turnId]);return {state:'accepted'}}
  }))();
  const control=action=>fetch(origin+path+'/control',{
    method:'POST',headers:{origin,'content-type':'application/json','x-mobile-request':'1'},
    body:JSON.stringify({action,turnId:turn})});
  assert.equal((await post(randomUUID(),{'x-shared-turn':'steer/'+turn})).status,200);
  assert.equal((await post(randomUUID(),{'x-shared-turn':'steer/invalid'})).status,400);
  assert.equal((await control('interrupt')).status,200);
  assert.equal((await control('resume')).status,400);
  const resume = clientId => fetch(origin+path+'/messages',{
    method:'POST',headers:{origin,'content-type':'application/json','x-mobile-request':'1','x-shared-turn':'resume/'+turn},
    body:JSON.stringify({clientId})});
  const clientId=randomUUID();
  assert.equal((await post(randomUUID(),{'x-shared-turn':'resume/'+turn})).status,400);
  assert.equal((await (await resume(clientId)).json()).state,'accepted');
  assert.equal((await (await resume(clientId)).json()).state,'unknown');
  assert.deepEqual(calls,[[id,'steer',turn],[id,'interrupt',turn],[id,'resume',turn]]);
});

test('shared creation requires same origin and deduplicates concurrent submissions', async t => {
  let count = 0;
  const { origin } = await (await setup(t, { shared: { create() { count++; return { id }; } } }))();
  const body = JSON.stringify({ clientId: randomUUID(), text: 'test' });
  const create = async (source = origin) => (await fetch(origin + '/api/shared/create', {
    method: 'POST', headers: { origin: source, 'x-mobile-request': '1', 'content-type': 'application/json' }, body
  })).status;
  assert.equal(await create('https://example.org'), 403);
  assert.deepEqual((await Promise.all([create(), create()])).sort(), [200, 409]);
  assert.equal(count, 1);
});
