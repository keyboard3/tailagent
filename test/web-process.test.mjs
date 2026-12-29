import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {mobileServer} from '../src/http.mjs';
import {createWebProcess} from '../src/web-process.mjs';
import {createOwnerMode} from '../src/owner-mode.mjs';
import {createOwnerLive} from '../src/owner-live.mjs';

const tailnet='test-node.example.ts.net:10443';
const thread='6149324a-ccda-4517-a94b-35a87ed50e7e';
const livePath='/api/owner/threads/'+thread+'/live';
const waitFor=async predicate=>{
  for(let i=0;i<120;i++){
    if(await predicate())return;
    await delay(30);
  }
  assert.fail('condition did not become true');
};

test('replacing and crashing the Web process preserves owner, pending write and active stream', {timeout:15000}, async t=>{
  const dist=await mkdtemp(join(tmpdir(),'tailagent-test-web-'));
  await mkdir(join(dist,'assets'));
  const entry='/assets/index-wxyz1234.js';
  await writeFile(join(dist,'index.html'),'<html lang="zh"><script src="'+entry+'"></script></html>');
  await writeFile(join(dist,entry),'// Web build fixture\n'.repeat(100));
  const web=createWebProcess({dist,windows:true});
  let actionStarted,actionDone;
  const started=new Promise(resolve=>{actionStarted=resolve;});
  const done=new Promise(resolve=>{actionDone=resolve;});
  let writes=0,clients=0;
  const live=createOwnerLive();
  const active=new Map([[thread,'active-turn']]);
  const owner=createOwnerMode({
    host:{platform:'win32',writersReleased:async()=>true,inspect:async()=>({running:false,executable:'fake'}),owners:async()=>[]},
    verify:async()=>({userId:'test-user',accountId:'test-account',sessionId:'test-session'}),
    makeClient:()=>{
      clients++;
      return {alive:true,start:async()=>{},async close(){this.alive=false;}};
    },
    makeSession:()=>({
      active,loaded:new Set(),list:async()=>[],
      action:async id=>{assert.equal(id,thread);writes++;actionStarted();return done;},
      listen:live.listen,dispose:live.dispose,canRelease:async()=>{}
    })
  });
  const server=mobileServer({check:async()=>({state:'fixture'})},{owner,web,windows:true,tailnetHost:tailnet});
  t.after(async()=>{
    actionDone({});
    server.closeAllConnections();
    server.close();
    await web.close();
    await owner.close();
    await rm(dist,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  const origin='http://127.0.0.1:'+port;
  const control={'X-Mobile-Request':'1',Origin:origin};
  const restart=()=>fetch(origin+'/api/web/restart',{method:'POST',headers:control});
  assert.equal((await restart()).status,200);
  const originalPid=web.pid;
  assert.ok(originalPid);
  const page=await fetch(origin+'/');
  assert.match(await page.text(),/<html data-windows /);
  assert.equal(page.headers.get('cache-control'),'no-store');
  const stale=await fetch(origin+'/assets/index-zxyw9876.js',{redirect:'manual'});
  assert.equal(stale.status,307);
  assert.equal(stale.headers.get('location'),entry);
  const script=await fetch(origin+entry);
  assert.equal(script.headers.get('content-encoding'),'gzip');
  assert.match(await script.text(),/Web build fixture/);

  let cookie;
  const api=async(path,data,generation)=>{
    const response=await fetch(origin+'/api/owner'+path,{
      method:data?'POST':'GET',
      headers:{...control,'Content-Type':'application/json',
        ...(cookie?{Cookie:cookie}:{}),...(generation?{'X-Owner-Generation':generation}:{})},
      body:data?JSON.stringify(data):undefined
    });
    assert.equal(response.status,200);
    return response;
  };
  const readStatus=async()=> (await api('/status')).json();
  const desktop=await readStatus();
  const claim=await api('/claim',{generation:desktop.generation});
  cookie=claim.headers.get('set-cookie').split(';')[0];
  await api('/take',{generation:(await readStatus()).generation});
  const before=await readStatus();
  assert.equal(before.mode,'phone');
  assert.equal(before.activeCount,1);

  const liveCall=await api(livePath.slice('/api/owner'.length),undefined,before.generation);
  const reader=liveCall.body.getReader();
  t.after(()=>reader.cancel());
  assert.match(Buffer.from((await reader.read()).value).toString(),/"type":"ready"/);
  const write=api('/threads/'+thread,{action:'fixture'},before.generation);
  await started;
  // Keep a real stream and an unfinished write across a route swap and its rollback.
  await mkdir(join(dist,'src'));
  await mkdir(join(dist,'dist'));
  await writeFile(join(dist,'src','http-routes.mjs'),`
    import {createRoutes as original} from '${new URL('../src/http-routes.mjs',import.meta.url).href}';
    export function createRoutes(runtime){
      const handle=original(runtime);
      return (req,res)=>{res.setHeader('X-Release','candidate');return handle(req,res)};
    }
  `);
  await server.stageRelease('trial',dist);
  const statusUrl=origin+'/api/owner/status';
  const version=async headers=>(await fetch(statusUrl,{headers:{...control,...headers}})).headers.get('X-Release');
  assert.equal(await version(),null);
  assert.equal(await version({'X-TailAgent-Probe':'trial'}),'candidate');
  assert.equal(server.activateRelease('trial'),true);
  assert.equal(await version(),'candidate');
  assert.deepEqual(await readStatus(),before);
  live.refresh(thread);
  assert.match(Buffer.from((await reader.read()).value).toString(),/"type":"sync"/);
  assert.equal(writes,1);
  server.finishRelease('trial',false);
  assert.equal(await version(),null);
  await mkdir(join(dist,'broken','src'),{recursive:true});
  await writeFile(join(dist,'broken','src','http-routes.mjs'),'invalid syntax!');
  await assert.rejects(server.stageRelease('broken',join(dist,'broken')),SyntaxError);
  assert.deepEqual(await readStatus(),before);
  await writeFile(join(dist,'index.html'),'<html lang="zh">new build</html>');
  assert.equal((await restart()).status,200);
  assert.notEqual(web.pid,originalPid);
  assert.match(await (await fetch(origin+'/')).text(),/new build/);

  const replacementPid=web.pid;
  process.kill(replacementPid);
  await waitFor(async()=>web.pid && web.pid!==replacementPid && (await fetch(origin+'/')).ok);
  const after=await readStatus();
  assert.deepEqual(after,before);
  assert.equal(after.paired,true);
  assert.equal(clients,1);
  live.refresh(thread);
  assert.match(Buffer.from((await reader.read()).value).toString(),/"type":"sync"/);
  await reader.cancel();
  const reconnect=await api(livePath.slice('/api/owner'.length),undefined,before.generation);
  await reconnect.body.cancel();
  actionDone({state:'accepted'});
  assert.deepEqual(await (await write).json(),{state:'accepted'});
  assert.equal(writes,1);

  for(const headers of [
    {...control,Origin:'https://outside.invalid'},
    {...control,'X-Forwarded-For':'127.0.0.1'},
    {Origin:origin},
    {...control,Host:tailnet,Origin:'https://'+tailnet,'Tailscale-User-Login':'fixture'}
  ]) {
    const denied=await new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,method:'POST',path:'/api/web/restart',headers},res=>{
        res.resume();
        res.on('end',()=>resolve(res.statusCode));
      });
      req.on('error',reject);
      req.end();
    });
    assert.equal(denied,403);
  }
});
