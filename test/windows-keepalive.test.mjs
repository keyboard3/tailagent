import test from 'node:test';
import assert from 'node:assert/strict';
import {createKeepalive} from '../src/windows-keepalive.mjs';
import {createRoutes} from '../src/http-routes.mjs';
import {createServer} from 'node:http';
import {once} from 'node:events';

function fixture(){
  const f={time:0,enabled:true,settings:{paused:false},starts:[],binds:0,commits:[]};
  const tick=createKeepalive({
    now:()=>f.time,active:async()=>f.enabled,settings:async()=>f.settings,
    report:phase=>{f.phase=phase},
    commit:async session=>{f.commits.push(session.desktop)},
    async start(options){
      f.starts.push(options);
      if(f.fail)throw Error('unverified');
      const s=f.session={expected:'account',desktop:1,alive:true,online:true,
        live:()=>s.alive,connected:()=>s.online&&s.alive,
        async reconnect(){f.binds++;s.desktop++;s.online=true}};
      return s;
    }
  });
  f.tick=(delta=0)=>{f.time+=delta;return tick()};
  return f;
}

test('desktop exit reuses server and serializes simultaneous checks',async()=>{
  const f=fixture();
  await f.tick();
  f.session.online=false;
  await f.tick();
  await f.tick(2000);
  assert.equal(f.binds,0);
  await Promise.all([f.tick(2000),f.tick(),f.tick()]);
  assert.equal(f.starts.length,1);
  assert.equal(f.binds,1);
  assert.deepEqual(f.commits,[1,2]);
  assert.equal(f.phase,'ready');
});

test('service death carries the verified desktop and account into replacement',async()=>{
  const f=fixture();
  await f.tick();
  f.session.alive=false;
  await f.tick();
  await f.tick(4000);
  assert.equal(f.starts[1].priorDesktop,1);
  assert.equal(f.starts[1].priorAccount,'account');
  assert.equal(f.binds,0);
  assert.equal(f.phase,'ready');
});

test('pause preserves live session, prevents launches and resumes without a page',async()=>{
  const f=fixture();
  f.settings.paused=true;
  await f.tick();
  assert.equal(f.phase,'paused');
  assert.equal(f.starts.length,0);
  f.settings.paused=false;
  await f.tick();
  f.settings.paused=true;
  await f.tick();
  assert.equal(f.phase,'ready');
  f.session.online=false;
  await f.tick();
  await f.tick(5000);
  assert.equal(f.phase,'paused');
  f.settings.paused=false;
  f.enabled=false;
  await f.tick();
  assert.equal(f.binds,0);
  f.enabled=true;
  await f.tick();
  assert.equal(f.binds,1);
});

test('failed starts back off, stop and require an explicit retry',async()=>{
  const f=fixture();
  f.fail=true;
  await f.tick();
  await f.tick(3000);
  assert.equal(f.starts.length,1);
  for(let i=0;i<8;i++)await f.tick(60000);
  assert.equal(f.starts.length,5);
  assert.equal(f.phase,'failed');
  f.settings.revision='retry';
  f.fail=false;
  await f.tick();
  assert.equal(f.phase,'ready');
});

test('keepalive accepts only direct local same-origin settings',async t=>{
  const writes=[];
  const startup={keepalive:()=>({paused:false}),setKeepalive:paused=>{writes.push(paused);return {paused}}};
  const server=createServer(createRoutes({windows:true,gateway:{shared:{}},workspace:true,startup}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const url=origin+'/api/shared/keepalive';
  const headers={'X-Mobile-Request':'1','Content-Type':'application/json',origin};
  const post=(body,extra)=>fetch(url,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  assert.equal((await fetch(url,{headers})).status,200);
  assert.equal((await post({paused:true},{origin:'https://example.org'})).status,403);
  assert.equal((await post({paused:true},{'X-Forwarded-Host':'other'})).status,403);
  assert.equal((await post({paused:'false'})).status,400);
  assert.equal((await post({paused:true})).status,200);
  assert.deepEqual(writes,[true]);
});
