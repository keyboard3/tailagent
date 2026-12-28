import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {createWindowsBrowser} from '../src/windows-browser.mjs';
import {createOwnerMode} from '../src/owner-mode.mjs';
import {createOwnerSession,accountKey} from '../src/owner-session.mjs';
import {ownerRecovery} from '../src/owner-recovery.mjs';

function fixture() {
  const id=randomUUID(),other=randomUUID(),clientId=randomUUID();
  const row={id,source:'vscode',path:'C:\\stub\\thread.jsonl',ephemeral:false,
    section:null,parentThreadId:null,status:{type:'notLoaded'}};
  const turn={id:randomUUID(),status:'completed',items:[]};
  const input={clientId,text:'hello',expectedTurnId:turn.id};
  const state={id,other,turn,input,work:'work',generation:'desktop',ok:true,loaded:false,
    opened:[],wakes:[],writes:[],queue:[],targets:[],listed:0};
  const page=data=>({data,nextCursor:null});
  const client={
    async request(method,params){
      if (method==='accountSession/list') return {activeSessionId:'login',sessions:[
        {sessionId:'login',isActive:true,userId:'user',selectedWorkspaceAccountId:state.work}
      ]};
      if (method==='thread/list') {
        state.listed++;
        return page([row,{...row,id:other}]);
      }
      state.targets.push(params.threadId);
      if (method==='thread/read') return {thread:row};
      if (method==='thread/turns/list') return page([structuredClone(turn)]);
      if (method==='thread/queue/list') return page(state.queue);
      throw new Error(method);
    },
    async dispatch(method,params){
      state.writes.push({method,...params});
      state.queue.push({clientUserMessageId:params.clientUserMessageId});
      return {queuedSubmission:state.queue[0]};
    }
  };
  const connection={read:fn=>fn(client,{home:'C:\\stub',generation:state.generation},async()=>{
    state.beforeConfirm?.();
    return client;
  })};
  const browser=createWindowsBrowser(connection,{
    guard:async target=>{
      state.targets.push(target);
      return {ok:state.ok,loaded:state.loaded};
    },
    open:async target=>state.opened.push(target),
    wake:async target=>state.wakes.push(target),wakeDelay:100,
    readIndex:async()=>state.hidden?new Map():new Map([[id,row]]),
    readHeader:async()=>({accountId:'work',userId:'user'}),
    readEvent:async()=>({type:'task_complete',turnId:turn.id}),
    ledger:{
      known:async key=>state.pending===key,
      pending:async()=>state.pending,
      reserve:async(target,key)=>{
        state.targets.push(target);
        state.pending=key;
        state.onReserve?.();
        return true;
      },
      clear:async()=>{state.pending=null;}
    }
  });
  const same=account=>account.userId==='user' && account.accountId==='work' && account.sessionId==='login';
  return Object.assign(state,{browser,same,client,row,bind:()=>browser.ownerThreadDesktop(same,id)});
}

const changed={statusCode:409,scopeChanged:true};

test('handoff preflight checks Desktop thread visibility without requiring Web to release its lock',async()=>{
  const s=fixture();
  s.browser.pauseDesktop();
  const link=await s.bind();
  s.ok=false;
  assert.equal(await link.canHandoff(),true);
  s.hidden=true;
  await assert.rejects(link.canHandoff(),{statusCode:404});
  assert.deepEqual(s.targets,[]);
  assert.deepEqual(s.opened,[]);
  assert.deepEqual(s.writes,[]);
});

test('Windows maintenance restore preserves a recorded Desktop writer and queues direct text exactly once',async t=>{
  const root=await mkdtemp(join(tmpdir(),'windows-coexist-recovery-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const s=fixture();
  s.loaded=true;
  const account={userId:'user',accountId:'work',sessionId:'login'};
  const recovery=ownerRecovery({file:join(root,'state.json'),device:'test-host'});
  recovery.save(accountKey(account),undefined,[s.id]);
  const ctx={local:true,setTicket(value){this.token=value}};
  const host={platform:'win32',inspect:async()=>({running:true,instance:'original',executable:'mock'}),
    owners:async()=>[42]};
  const owner=createOwnerMode({host,gateway:s.browser,recovery,receipts:async()=>true,
    verify:async()=>account,
    makeClient:()=>({pid:7,alive:true,async start(){},async close(){this.alive=false},
      async request(method,params){
        if(method==='thread/goal/get')return {goal:null};
        return s.client.request(method,params);
      }}),
    makeSession:options=>createOwnerSession({...options,lookup:async()=>[s.row]})});
  t.after(async()=>{s.queue=[];await owner.close({maintenance:true})});
  const status=()=>owner.request('/status',undefined,ctx);
  assert.equal(await owner.restore(),true);
  assert.equal(owner.mode,'phone');
  ctx.generation=(await status()).generation;
  const route='/threads/'+s.id;
  const detail=await owner.request(route,undefined,ctx);
  assert.equal(detail.desktop?.canSend,true,detail.desktop?.message??detail.blocked);
  assert.deepEqual(s.opened,[]);
  assert.deepEqual(s.writes,[]);
  const result=await owner.request(route,{action:'send',desktop:true,...s.input},ctx);
  assert.equal(result.state,'queued');
  assert.deepEqual(s.writes.map(w=>[w.method,w.threadId,w.clientUserMessageId]),
    [['thread/queue/add',s.id,s.input.clientId]]);
});

test('only owner readiness and the bound thread remain available during a pause',async()=>{
  const s=fixture();
  const {scope}=await s.browser.scope();
  const old=s.browser.forScope(scope,{confirmOwnerAccount:s.same});
  await assert.rejects(s.bind(),changed);
  s.browser.pauseDesktop();
  await assert.rejects(s.browser.scope(),{statusCode:409});
  await assert.rejects(old.history(s.id),{statusCode:409});
  await assert.rejects(old.send(s.id,s.input),{statusCode:409});
  await assert.rejects(old.control(s.id,{action:'open'}),{statusCode:409});
  await assert.rejects(s.browser.ownerThreadDesktop(undefined,s.id),changed);
  await assert.rejects(s.browser.ownerThreadDesktop(s.same,''),{statusCode:404});
  assert.deepEqual(await s.browser.ownerDesktopReady(s.same),{ready:true,desktopScope:scope});
  const api=await s.bind();
  assert.equal(api.scope,scope);
  assert.equal((await api.history(s.other)).turns.at(-1).id,s.turn.id);
  assert.equal((await api.open(s.other)).state,'requested');
  assert.deepEqual(s.opened,[s.id]);
  assert.ok(s.targets.every(target=>target===s.id));
  s.browser.resumeDesktop();
  await assert.rejects(api.check(),changed);
  await old.history(s.id);
  s.browser.pauseDesktop();
  await assert.rejects(api.open(),changed);
  assert.deepEqual(s.opened,[s.id]);
});

test('account and generation checks require no writer or thread, but every thread operation checks membership',async()=>{
  const s=fixture();
  s.browser.pauseDesktop();
  s.hidden=true;
  const api=await s.bind();
  assert.equal(await api.check(),true);
  assert.equal(s.listed,0);
  for (const run of [api.open,api.history,api.writer,()=>api.send(s.input)]) {
    await assert.rejects(run(),{statusCode:404});
  }
  s.hidden=false;
  assert.equal(await api.writer(),'free');
  s.loaded=true;
  assert.equal(await api.writer(),'desktop');
  s.ok=false;
  assert.equal(await api.writer(),'unknown');
  s.work='other';
  await assert.rejects(s.browser.ownerDesktopCompanion(s.same),changed);
  assert.deepEqual(await s.browser.ownerDesktopReady(s.same),{accountChanged:true});
  await assert.rejects(s.bind(),changed);
  await assert.rejects(api.check(),changed);
  await assert.rejects(api.open(),changed);
  s.work='work';
  s.generation='restarted';
  assert.equal(await s.browser.ownerDesktopCompanion(s.same),true);
  for (const run of [api.check,api.writer,api.history,api.open,()=>api.send(s.input)]) {
    await assert.rejects(run(),changed);
  }
  assert.deepEqual(s.writes,[]);
  assert.deepEqual(s.opened,[]);
});

test('a change during a fresh login or lock check invalidates reads and open',async()=>{
  for (const operation of ['history','writer','open']) {
    const s=fixture();
    s.browser.pauseDesktop();
    const api=await s.bind();
    s.beforeConfirm=()=>{s.work='changed';};
    await assert.rejects(api[operation](),changed);
    assert.deepEqual(s.opened,[]);
  }
});

test('send needs an expected turn and checks it again after ledger reservation',async()=>{
  const s=fixture();
  s.loaded=true;
  s.browser.pauseDesktop();
  const api=await s.bind();
  await assert.rejects(api.send({...s.input,clientId:'invalid'}),{statusCode:400,notDispatched:true});
  for (const expectedTurnId of [undefined,'',randomUUID()]) {
    await assert.rejects(api.send({...s.input,expectedTurnId}),{statusCode:409,notDispatched:true});
  }
  s.onReserve=()=>{s.turn.id=randomUUID();};
  await assert.rejects(api.send(s.input),{statusCode:409,notDispatched:true});
  assert.equal(s.pending,null);
  assert.deepEqual(s.writes,[]);
});

test('the desktop must still hold this thread at the final queue check',async()=>{
  const s=fixture();
  s.browser.pauseDesktop();
  s.loaded=true;
  const api=await s.bind();
  s.onReserve=()=>{s.loaded=false;};
  await assert.rejects(api.send(s.input),{statusCode:409,notDispatched:true});
  assert.equal(s.pending,null);
  assert.deepEqual(s.writes,[]);
});

test('a change of login or handoff during reservation blocks dispatch',async()=>{
  for (const change of ['account','handoff']) {
    const s=fixture();
    s.browser.pauseDesktop();
    const api=await s.bind();
    s.onReserve=()=>{
      if (change==='account') s.work='new';
      else s.browser.resumeDesktop();
    };
    await assert.rejects(api.send(s.input),{...changed,notDispatched:true});
    assert.equal(s.pending,null);
    assert.deepEqual(s.writes,[]);
  }
});

test('a bound send queues once and a delayed wake rechecks authorization and the original pause',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for (const change of ['none','work','generation','pause','lock']) {
    const s=fixture();
    s.loaded=true;
    s.browser.pauseDesktop();
    const api=await s.bind();
    assert.equal((await api.send({...s.input,threadId:s.other})).state,'accepted');
    assert.equal((await api.send(s.input)).state,'accepted');
    assert.equal(s.writes.length,1);
    assert.equal(s.writes[0].method,'thread/queue/add');
    assert.equal(s.writes[0].threadId,s.id);
    assert.equal(s.writes[0].clientUserMessageId,s.input.clientId);
    assert.deepEqual(s.wakes,[]);
    if (change==='pause') {
      s.browser.resumeDesktop();
      s.browser.pauseDesktop();
    } else if (change==='lock') s.ok=false;
    else if (change!=='none') s[change]='changed';
    t.mock.timers.tick(100);
    await setImmediate();
    assert.deepEqual(s.wakes,change==='none'?[s.id]:[]);
    assert.ok(s.targets.every(target=>target===s.id));
  }
});
