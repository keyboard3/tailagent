import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {checkedDesktop} from '../src/windows-desktop.mjs';
import {createWindowsConnection} from '../src/windows-connection.mjs';
import {mobileServer} from '../src/http.mjs';

const snapshot={
  home:'C:\\Users\\中文 名', executable:'C:\\Program Files\\Store\\app\\resources\\codex.exe',
  generation:'1/2/3/'+'A'.repeat(64), desktopVersion:'26.1.2.3', session:1, desktopSession:1
};
const init={userAgent:'test/0.166.0-alpha.6',platformOs:'windows',codexHome:snapshot.home+'\\.codex'};

function setup(t) {
  const state={snapshot,init,opens:0,closes:0,failures:[],calls:[]};
  const connection=createWindowsConnection({
    discover:async()=>checkedDesktop(state.snapshot),
    connect() {
      assert.equal(state.opens++,state.closes);
      return {
        initialize:async()=>state.init,
        async request(name,params) {
          state.calls.push(name);
          if (state.failures.length) throw Object.assign(new Error('PRIVATE'),{code:state.failures.shift()});
          if (name==='thread/loaded/list') return {data:[]};
          assert.equal(name,'thread/list');
          assert.equal(params.limit,1);
          assert.equal(params.useStateDbOnly,true);
          return {data:[{id:'PRIVATE',title:'PRIVATE'}],nextCursor:'PRIVATE'};
        },
        async close() { state.closes++; }
      };
    }
  });
  t.after(()=>connection.close());
  return {connection,state};
}

test('abandoned reads leave the queue, interactive reads precede recent background work',async t=>{
  const {connection,state}=setup(t);
  const order=[];
  let release;
  const blocker=connection.read(()=>new Promise(resolve=>{release=resolve;}));
  while (!release) await new Promise(resolve=>setImmediate(resolve));
  const controller=new AbortController();
  const dropped=connection.read(()=>order.push('abandoned'),{signal:controller.signal});
  const background=connection.read(()=>order.push('background'),{background:true});
  const first=connection.read(()=>order.push('first'));
  const second=connection.read(()=>order.push('second'));
  controller.abort();
  await assert.rejects(dropped,{name:'AbortError'});
  await assert.rejects(connection.read(()=>order.push('cancelled'),{signal:controller.signal}),{name:'AbortError'});
  release();
  await Promise.all([blocker,first,second,background]);
  assert.deepEqual(order,['first','second','background']);
  assert.equal(state.opens,4);
  assert.equal(state.closes,4);
});

test('only a matching login or explicitly identified Session 0 passes the session check',()=>{
  assert.equal(checkedDesktop(snapshot).session,'interactive');
  assert.equal(checkedDesktop({...snapshot,session:0}).session,'session-zero');
  for (const changes of [{session:2},{session:0,desktopSession:0},{executable:'codex.cmd'},{generation:''}]) {
    assert.throws(()=>checkedDesktop({...snapshot,...changes}),{code:'identity'});
  }
});

test('Session 0 cannot start an independent app-server even for a matching user',async t=>{
  const {connection,state}=setup(t);
  state.snapshot={...snapshot,session:0};
  assert.equal((await connection.check()).code,'session');
  assert.equal(state.opens,0);
});

test('discovery failures do not launch a candidate, recovery requires a fresh check',async t=>{
  const {connection,state}=setup(t);
  for (const reason of ['ambiguous','not-running','package','source','options','identity','home']) {
    state.snapshot={reason};
    assert.equal((await connection.check()).code,reason);
  }
  assert.equal(state.opens,0);
  state.snapshot=snapshot;
  assert.equal((await connection.check()).state,'connected');
  state.snapshot={reason:'not-running'};
  assert.equal((await connection.check()).state,'unavailable');
  assert.equal(state.closes,1);
  state.snapshot=snapshot;
  assert.equal((await connection.check()).state,'connected');
  assert.equal(state.opens,2);
});

test('coalesce checks, reuse a live connection and replace it on Desktop change',async t=>{
  const {connection,state}=setup(t);
  const results=await Promise.all([connection.check(),connection.check()]);
  assert.equal(results[0].version,'0.166.0-alpha.6');
  assert.deepEqual(results[0],results[1]);
  assert.deepEqual(state.calls,['thread/loaded/list','thread/list']);
  await connection.check();
  assert.equal(state.opens,1);
  state.snapshot={...snapshot,generation:'2/3/4/'+'B'.repeat(64)};
  await connection.check();
  state.snapshot={...state.snapshot,desktopVersion:'26.1.2.4'};
  await connection.check();
  assert.equal(state.opens,3);
  await connection.close();
  assert.equal(state.closes,3);
  assert.equal((await connection.check()).state,'unavailable');
});

test('a wrong platform, home or unknown version blocks all reads',async t=>{
  const {connection,state}=setup(t);
  for (const changes of [{platformOs:'linux'},{codexHome:'C:\\other'},{userAgent:'?'}]) {
    state.init={...init,...changes};
    assert.equal((await connection.check()).code,'handshake');
  }
  assert.deepEqual(state.calls,[]);
  assert.equal(state.closes,3);
});

test('at most one reconnect for a lost read, none for RPC rejection; no raw errors',async t=>{
  const {connection,state}=setup(t);
  state.failures=['exit'];
  assert.equal((await connection.check()).state,'connected');
  assert.equal(state.opens,2);
  state.failures=['timeout','timeout','rpc'];
  assert.equal((await connection.check()).code,'timeout');
  assert.equal(state.opens,3);
  const result=await connection.check();
  assert.equal(result.code,'rpc');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  assert.equal(state.opens,4);
  assert.equal(state.closes,4);
});

test('diagnostics exposes only connection status, rejects writes, direct reads and cross-origin requests',async t=>{
  const {connection,state}=setup(t);
  assert.throws(()=>mobileServer(null,{diagnostics:connection.check,tailnetHost:'test.test.ts.net:10443'}));
  const server=mobileServer(null,{diagnostics:connection.check});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const thread='/api/threads/12345678-1234-1234-1234-123456789012';
  for (const path of ['/api/threads','/api/push','/api/list-events','/api/tasks',thread,thread+'/events','/sw.js']) {
    assert.equal((await fetch(url+path)).status,403);
  }
  for (const path of [thread+'/messages',thread+'/pin','/api/push','/api/connection']) {
    assert.equal((await fetch(url+path,{method:'POST',headers:{origin:url}})).status,405);
  }
  assert.equal((await fetch(url+'/api/connection',{headers:{origin:'https://other.example'}})).status,403);
  assert.equal(state.opens,0);
  const response=await fetch(url+'/api/connection');
  assert.equal(response.headers.get('cache-control'),'no-store');
  const result=await response.json();
  assert.equal(result.state,'connected');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|Users|codex\.exe|generation/);
});

test('a Desktop restart during a scoped operation invalidates the response',async t=>{
  const {connection,state}=setup(t);
  await assert.rejects(connection.read(async(client,desktop,fresh)=>{
    state.snapshot={...snapshot,generation:'3/4/5/'+'A'.repeat(64)};
    await fresh();
  }),{statusCode:409,scopeChanged:true});
  assert.equal(state.opens,1);
});

test('browser RPC reads are serialized and each confirmation uses a new process',async t=>{
  const {connection,state}=setup(t);
  const endpoints=new Set();
  const read=()=>connection.read(async(client,desktop,fresh)=>{
    assert.equal(desktop.session,'interactive');
    endpoints.add(client);
    const confirmation=await fresh();
    assert.notEqual(confirmation,client);
    endpoints.add(confirmation);
  });
  await Promise.all([read(),read()]);
  assert.equal(endpoints.size,4);
  assert.equal(state.opens,4);
  assert.equal(state.closes,4);
  state.snapshot={...snapshot,session:0};
  await assert.rejects(read(),{statusCode:503});
  assert.equal(state.opens,4);
});
