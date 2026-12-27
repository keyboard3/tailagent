import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createWindowsBrowser} from '../src/windows-browser.mjs';
import {createWindowsLedger} from '../src/windows-ledger.mjs';
import {mobileServer} from '../src/http.mjs';

async function fixture(t,settingsTtl=10000) {
  const root=await mkdtemp(join(tmpdir(),'relay-ledger-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const id=randomUUID(),clientId=randomUUID();
  const row={id,source:'vscode',path:'C:\\rollout.jsonl',cwd:'C:\\work\\项目',
    projectId:null,name:'Test',section:null,status:{type:'notLoaded'},parentThreadId:null,
    ephemeral:false,updatedAt:Math.floor(Date.now()/1000)};
  const turn={id:randomUUID(),status:'completed',items:[]};
  const state={id,clientId,row,turn,queue:[],calls:[],wakes:[],work:'one',ok:true,
    event:{type:'task_complete',turnId:turn.id},discarded:0};
  const page=data=>({data,nextCursor:null});
  const client={
    writerPid:44,
    async resumeForSettings(target) {
      assert.equal(target,id);
      state.resumed=true;
      state.onResume?.();
      return {thread:{...row,status:{type:'idle'}}};
    },
    async setThreadModel(target,model,effort) {
      assert.equal(target,id);
      state.writes=(state.writes??0)+1;
      if (!state.ignore) Object.assign(row,{model,reasoningEffort:effort});
      if (state.timeout) throw new Error('timeout');
    },
    async request(method,p) {
      if (method==='model/list') return page([{hidden:false,model:'model-b',displayName:'B',
        supportedReasoningEfforts:[{reasoningEffort:'high'}]}]);
      if (method==='accountSession/list') return {activeSessionId:'a',sessions:[
        {isActive:true,sessionId:'a',userId:'u',selectedWorkspaceAccountId:state.work}]};
      if (method==='thread/list') return page([structuredClone(row),{...row,id:randomUUID(),name:'hidden'}]);
      if (method==='project/list') return page([
        {id:'one',roots:[{path:row.cwd}],name:'registered'},
        {id:'two',roots:[{path:'C:\\unrelated'}],name:'hidden'}]);
      assert.equal(p.threadId,id);
      if (method==='thread/goal/get') return {goal:state.goal??null};
      if (method==='thread/items/read') return {data:turn.items.filter(i=>p.itemIds.includes(i.id))
        .map(item=>({turnId:turn.id,item}))};
      if (method==='thread/read') return {thread:state.resumed?{...row,status:{type:'idle'}}:structuredClone(row)};
      if (method==='thread/turns/list') return page([structuredClone(turn)]);
      if (method==='thread/queue/list') return page(state.queue);
      throw new Error(method);
    },
    async dispatch(method,p) {
      state.calls.push(method);
      if (method==='thread/section/move') {
        row.section=p.sectionId?{id:p.sectionId}:null;
        return {};
      }
      assert.equal(method,'thread/queue/add');
      assert.equal(p.threadId,id);
      if (state.reject) throw Object.assign(new Error(),{rpcCode:-32602});
      if (!state.missing) state.queue.push({clientUserMessageId:p.clientUserMessageId});
      if (state.timeout) throw new Error('timeout');
      return {queuedSubmission:state.queue[0]};
    }
  };
  // Production serves one operation at a time. A simultaneous test history poll
  // must not close a settings writer by replacing its mock connection.
  let tail=Promise.resolve();
  const connection={read(fn){
    const result=tail.then(()=>fn(client,{home:'C:\\home',generation:'g'},async()=>{state.resumed=false;return client;}));
    tail=result.catch(()=>{});
    return result;
  }};
  state.restart=async()=>{
    const ledger=createWindowsLedger(root,async directory=>mkdir(directory,{recursive:true}));
    const browser=createWindowsBrowser(connection,{
      ledger,wakeDelay:25,wake:async id=>state.wakes.push(id),settingsDelay:15,settingsTtl,
      guard:async()=>{ state.beforeLock?.(); return {ok:state.ok,loaded:!!state.loaded}; },
      owns:async(target,desktop,pid)=>target===id && pid===44 && state.resumed && !state.foreignWriter,
      open:async target=>{state.opened=target;},
      readEvent:async()=>state.event,
      readIndex:async()=>new Map([[id,{...row}]]),
      readHeader:async()=>({userId:'u',accountId:'one'}),
      uploadStore:{save:async()=>{
        state.upload?.();
        return {attachments:[],discard:async()=>{state.discarded++;}};
      }}
    });
    const {scope}=await browser.scope();
    Object.assign(state,{browser,scope,api:browser.forScope(scope),ledger});
  };
  await state.restart();
  state.send=(extra={})=>state.api.send(id,{clientId,text:'test',...extra});
  state.settings=(extra={})=>state.api.control(id,{action:'settings',model:'model-b',effort:'high',
    expectedModel:null,expectedEffort:null,turnId:turn.id,...extra});
  return state;
}

async function waitChange(s,expected) {
  for(let i=0;i<100;i++){
    const page=await s.api.history(s.id);
    if(page.settingsChange?.state===expected) return page;
    await delay(15);
  }
  assert.fail('expected '+expected+', got '+(await s.api.history(s.id)).settingsChange?.state+', writes '+s.writes);
}
test('deferred model retains original settings until Desktop releases, then writes once',async t=>{
  const s=await fixture(t);
  s.loaded=true;
  const panel=await s.api.controls(s.id);
  assert.equal(panel.available,false);
  assert.equal(panel.canDefer,true);
  const receipt=await s.settings({action:'defer'});
  assert.equal(receipt.state,'waiting');
  assert.equal(receipt.settingsChange.model,'model-b');
  await delay(45);
  assert.equal(s.resumed,false);
  assert.equal(s.writes,undefined);
  await assert.rejects(s.settings({action:'defer'}),{statusCode:409});
  await assert.rejects(s.api.control(s.id,{action:'cancel',key:randomUUID()}),{statusCode:409});
  await assert.rejects(s.send(),{statusCode:409,notDispatched:true});
  s.loaded=false;
  const page=await waitChange(s,'confirmed');
  assert.equal(page.settings.model,'model-b');
  assert.equal(page.settings.reasoningEffort,'high');
  await delay(55);
  assert.equal(s.writes,1);
  assert.deepEqual(s.calls,[]);
  assert.deepEqual(s.wakes,[]);
});
test('cancelled or expired reservations never write',async t=>{
  for (const cancel of [true,false]) {
    const s=await fixture(t,cancel?10000:45);
    s.loaded=true;
    const {settingsChange:{key}}=await s.settings({action:'defer'});
    if (cancel) {
      assert.equal((await s.api.control(s.id,{action:'cancel',key})).state,'cancelled');
      assert.equal((await s.api.controls(s.id)).settingsChange,null);
    } else await waitChange(s,'expired');
    s.loaded=false;
    await delay(55);
    assert.equal(s.writes,undefined);
    assert.equal(s.resumed,false);
  }
});
test('release rechecks the exact previous settings, latest turn, goal, ownership and queue',async t=>{
  for(const mutate of [s=>s.row.model='later',s=>s.queue.push({}),s=>s.ok=false,
    s=>{s.event.turnId=s.turn.id=randomUUID();},s=>s.goal={threadId:s.id,status:'active'}]){
    const s=await fixture(t);
    s.loaded=true;
    await s.settings({action:'defer'});
    mutate(s);
    s.loaded=false;
    await waitChange(s,'stopped');
    assert.equal(s.writes,undefined);
  }
});
test('switching accounts invalidates a reservation, ambiguous writes are never replayed',async t=>{
  const s=await fixture(t);
  s.loaded=true;
  await s.settings({action:'defer'});
  s.work='other';
  await assert.rejects(s.api.controls(s.id),{scopeChanged:true});
  s.work='one';
  assert.equal((await s.api.controls(s.id)).settingsChange,null);
  s.loaded=false;
  await delay(50);
  assert.equal(s.writes,undefined);
  s.loaded=true;
  await s.settings({action:'defer'});
  s.timeout=true;
  s.loaded=false;
  await waitChange(s,'unknown');
  await delay(50);
  assert.equal(s.writes,1);
});
test('defer remains subject to the model allowlist, and applies directly if already free',async t=>{
  const s=await fixture(t);
  s.loaded=true;
  await assert.rejects(s.settings({action:'defer',model:'hidden'}),{statusCode:409});
  assert.equal((await s.api.controls(s.id)).settingsChange,null);
  s.loaded=false;
  assert.equal((await s.settings({action:'defer'})).state,'confirmed');
  assert.equal(s.writes,1);
});

test('desktop settings require a verified new read and never submit a message',async t=>{
  const s=await fixture(t);
  const receipt=await s.settings();
  assert.equal(receipt.state,'confirmed');
  assert.equal(receipt.model,'model-b');
  assert.equal(receipt.effort,'high');
  assert.equal(s.resumed,false);
  await assert.rejects(s.settings(),{statusCode:409});
  assert.equal(s.writes,1);
  assert.deepEqual(s.calls,[]);
  assert.deepEqual(s.wakes,[]);
});

test('desktop controller rejects stale, busy, invalid or unowned settings',async t=>{
  const s=await fixture(t);
  s.goal={status:'active',threadId:s.id,objective:'not for the mobile client'};
  const panel=await s.api.controls(s.id);
  assert.equal(panel.goalStatus,'active');
  assert.equal(panel.available,false);
  assert.equal(JSON.stringify(panel).includes(s.goal.objective),false);
  await assert.rejects(s.settings(),{statusCode:409});
  assert.equal(s.resumed,false);
  s.goal=null;
  assert.equal((await s.api.controls(s.id)).available,true);
  for (const extra of [{effort:'low'},{turnId:'stale'},{expectedModel:'stale'},{model:'hidden'}])
    await assert.rejects(s.settings(extra),{statusCode:409});
  s.loaded=true;
  await assert.rejects(s.settings(),{statusCode:409});
  s.loaded=false;
  s.foreignWriter=true;
  await assert.rejects(s.settings(),{statusCode:409});
  s.foreignWriter=false;
  s.onResume=()=>s.queue.push({});
  await assert.rejects(s.settings(),{statusCode:409});
  s.queue=[];
  s.onResume=()=>{s.work='different';};
  await assert.rejects(s.settings(),{scopeChanged:true});
  assert.equal(s.writes,undefined);
  assert.deepEqual(s.calls,[]);
});

test('settings timeout or mismatched readback stays uncertain with one write',async t=>{
  for (const flag of ['ignore','timeout']) {
    const s=await fixture(t);
    s[flag]=true;
    assert.equal((await s.settings()).state,'unknown');
    assert.equal(s.writes,1);
  }
});

test('control API restricts action, origin, scope and fields, open is only a request',async t=>{
  const s=await fixture(t);
  const server=mobileServer(s.browser,{windows:true});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const origin='http://127.0.0.1:'+server.address().port;
  const post=(data,changes={})=>fetch(origin+'/api/threads/'+s.id+'/control',{method:'POST',
    headers:{origin,'x-mobile-request':'1','content-type':'application/json','x-mobile-scope':s.scope,...changes},
    body:JSON.stringify(data)});
  for (const data of [{action:'approve'},{action:'open',url:'other'},{action:'settings',method:'turn/start'},null])
    assert.equal((await post(data)).status,400);
  assert.equal((await post({action:'open'},{origin:'https://invalid.example'})).status,403);
  assert.equal((await post({action:'open'},{'x-mobile-scope':'a'.repeat(43)})).status,409);
  assert.equal(s.opened,undefined);
  assert.equal((await (await post({action:'open'})).json()).state,'requested');
  assert.equal(s.opened,s.id);
  assert.deepEqual(s.calls,[]);
});

test('Windows groups only eligible rows, uses directory fallback and confirms pin by re-reading',async t=>{
  const s=await fixture(t);
  const {projects}=await s.api.projects();
  assert.deepEqual(projects.map(p=>p.name),['registered']);
  const group=await s.api.projectThreads(projects[0].key);
  assert.deepEqual(group.threads.map(x=>x.id),[s.id]);
  s.row.projectId='missing';
  assert.equal((await s.api.projects()).projects[0].name,'项目');
  assert.equal((await s.api.pin(s.id,true)).state,'confirmed');
  assert.equal((await s.api.list()).threads[0].pinned,true);
  assert.deepEqual(s.calls,['thread/section/move']);
  s.work='two';
  await assert.rejects(s.api.tasks(),{scopeChanged:true});
  await assert.rejects(s.api.pin(s.id,false),{scopeChanged:true});
  assert.equal(s.calls.length,1);
});

test('Windows blocks dispatch on mismatched events, queue, writer and mid-flight account change',async t=>{
  const s=await fixture(t);
  assert.equal((await s.api.history(s.id)).writable,true);
  s.event.type='task_started';
  assert.equal((await s.api.history(s.id)).writable,false);
  await assert.rejects(s.send(),{statusCode:409});
  s.event.type='task_complete';
  s.ok=false;
  await assert.rejects(s.send(),{statusCode:409});
  s.ok=true;
  s.queue.push({clientUserMessageId:randomUUID()});
  await assert.rejects(s.send(),{statusCode:409});
  s.queue=[];
  s.beforeLock=()=>{s.work='other';};
  await assert.rejects(s.send(),{scopeChanged:true});
  assert.deepEqual(s.calls,[]);
});

test('Windows never resends an uncertain submission across restart, even with another client ID',async t=>{
  const s=await fixture(t);
  s.timeout=s.missing=true;
  assert.equal((await s.send()).state,'unknown');
  await s.restart();
  assert.equal((await s.send()).state,'unknown');
  await assert.rejects(s.send({clientId:randomUUID()}),{statusCode:409});
  assert.equal((await s.api.history(s.id)).writable,false);
  assert.deepEqual(s.calls,['thread/queue/add']);
  s.turn.items.push({type:'userMessage',id:'user',clientId:s.clientId,content:[]});
  assert.equal((await s.api.history(s.id)).writable,true);
  assert.equal((await s.send()).state,'accepted');
  assert.equal(s.calls.length,1);
});

test('transport replay of the same message cannot dispatch a second queue entry',async t=>{
  const s=await fixture(t)
  const first=await s.send()
  const second=await s.send()
  assert.equal(first.state,'accepted')
  assert.equal(second.state,'accepted')
  assert.deepEqual(s.calls,['thread/queue/add'])
})

test('Windows single dispatch, delayed wake only for the matching pending item',async t=>{
  for (const change of ['none','consumed','changed','wrong','newTurn']) {
    const s=await fixture(t);
    s.timeout=true;
    const result=s.send();
    assert.equal((await s.send()).state,'unknown');
    assert.equal((await result).state,'accepted');
    if (change==='consumed') s.queue=[];
    if (change==='changed') s.work='other';
    if (change==='wrong') s.queue[0].clientUserMessageId=randomUUID();
    if (change==='newTurn') s.event.turnId=s.turn.id=randomUUID();
    await delay(100);
    assert.deepEqual(s.wakes,change==='none'?[s.id]:[]);
    assert.equal(s.calls.length,1);
  }
});

test('Windows rechecks after saving files and cleans rejected uploads',async t=>{
  const s=await fixture(t);
  const files=[new File(['hello'],'a.txt')];
  s.upload=()=>{s.ok=false;};
  await assert.rejects(s.send({files}),{notDispatched:true});
  assert.equal(s.discarded,1);
  assert.equal(s.calls.length,0);
  s.ok=true;
  s.reject=true;
  s.upload=undefined;
  await assert.rejects(s.send({files}),{notDispatched:true});
  assert.equal(s.discarded,2);
  assert.equal(await s.ledger.pending(s.id),undefined);
});

test('Windows samples the latest turn after durable registration and stops on a new turn',async t=>{
  const s=await fixture(t);
  const reserve=s.ledger.reserve;
  s.ledger.reserve=async(...args)=>{
    const ok=await reserve(...args);
    s.turn.id=s.event.turnId=randomUUID();
    return ok;
  };
  await assert.rejects(s.send(),{statusCode:409});
  assert.deepEqual(s.calls,[]);
  assert.equal(await s.ledger.pending(s.id),undefined);
});

test('Windows retries of a queued ID after restart give recovery guidance without replay',async t=>{
  const s=await fixture(t);
  assert.equal((await s.send()).state,'accepted');
  await s.restart();
  const result=await s.send();
  assert.equal(result.state,'accepted');
  assert.match(result.message,/打开该会话/);
  s.queue=[];
  assert.equal(s.calls.length,1);
});

test('Windows history image URLs bind the bytes to the visible account and source item',async t=>{
  const s=await fixture(t);
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+px0sAAAAASUVORK5CYII=';
  const item={type:'userMessage',id:'picture',content:[{type:'image',url:'data:image/png;base64,'+png}]};
  s.turn.items.push(item);
  const server=mobileServer(s.browser,{windows:true});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const url='http://127.0.0.1:'+server.address().port;
  const result=await fetch(url+'/api/threads/'+s.id,{headers:{'x-mobile-scope':s.scope}});
  const history=await result.json();
  const image=url+history.turns[0].items[0].images[0].url;
  assert.equal(new URL(image).searchParams.get('scope'),s.scope);
  assert.equal((await fetch(image.split('?')[0])).status,403);
  const response=await fetch(image);
  assert.equal(response.headers.get('content-type'),'image/png');
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'),png);
  s.turn.items=[];
  assert.equal((await fetch(image)).status,404);
  s.turn.items=[item];
  s.work='other';
  assert.equal((await fetch(image)).status,409);
});

test('HTTP and SSE use the same scope, stale requests never dispatch',async t=>{
  const s=await fixture(t);
  const server=mobileServer(s.browser,{windows:true});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const url='http://127.0.0.1:'+server.address().port;
  const path=url+'/api/threads/'+s.id;
  const stream=await fetch(path+'/events?scope='+s.scope);
  const decoder=new TextDecoder();
  let data='';
  for await (const chunk of stream.body) {
    data+=decoder.decode(chunk);
    if (data.includes('data: ')) break;
  }
  assert.equal(JSON.parse(data.split('data: ')[1]).writable,true);
  s.work='other';
  const response=await fetch(path+'/messages',{method:'POST',headers:{origin:url,'x-mobile-scope':s.scope,
    'x-mobile-request':'1','content-type':'application/json'},body:JSON.stringify({text:'test',clientId:s.clientId})});
  assert.equal(response.status,409);
  assert.equal((await response.json()).scopeChanged,true);
  assert.deepEqual(s.calls,[]);
});
