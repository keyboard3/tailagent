import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {candidates,createWindowsBrowser} from '../src/windows-browser.mjs';
import {tailnetHost} from '../src/windows-tailnet.mjs';
import {mobileServer} from '../src/http.mjs';

function fixture(n=1) {
  const rows=Array.from({length:n},(_,i)=>({
    id:randomUUID(),name:'T'+i,source:'vscode',ephemeral:false,section:null,
    parentThreadId:null,path:'C:\\Users\\私有\\'+i+'.jsonl',updatedAt:n-i
  }));
  const index=new Map(rows.map(x=>[x.id,{path:x.path,id:x.id,source:x.source}]));
  const state={rows,index,work:'a',reads:0,header:{userId:'user',accountId:'a'}};
  const client={
    async request(method,params) {
      if (method==='accountSession/list') {
        assert.deepEqual(params,{refreshWorkspaceMetadata:false});
        return {activeSessionId:'session',sessions:[{
          sessionId:'session',userId:'user',selectedWorkspaceAccountId:state.work,isActive:true
        }]};
      }
      if (method==='project/list') {
        if (state.failProjects) throw new Error('unavailable');
        return {data:[{id:'p',name:'Project'}],nextCursor:null};
      }
      if (method==='thread/list') {
        assert.equal(params.useStateDbOnly,true);
        if (params.includedThreadIds) assert.equal(params.includedThreadIds.length,1);
        const i=Number(params.cursor);
        return {data:rows.slice(i,i+10),nextCursor:state.loop?'1':rows.length>i+10?String(i+10):null};
      }
      if (method==='thread/turns/list') {
        state.reads++;
        assert.equal(params.itemsView,'full');
        if (state.during) state.during();
        return {data:[{id:'turn',status:state.turnStatus??'completed',items:[
          {type:'commandExecution',id:'hidden',text:'secret'},
          {type:'agentMessage',id:'ans',phase:'final_answer',text:'answer'}
        ]}],nextCursor:params.cursor?null:'opaque-upstream'};
      }
      throw new Error('unexpected method');
    }
  };
  const browser=createWindowsBrowser({
    read:f=>f(client,{home:'C:\\Users\\私有',generation:'original'},async()=>{
      if (state.freshWork) state.work=state.freshWork;
      return client;
    }),check:async()=>({state:'connected'})
  },{
    readIndex:async(home,account,id)=>{
      if (account.accountId!=='a') return new Map();
      return new Map([...index].filter(([k])=>!id || k===id));
    },
    readHeader:async()=>state.header
  });
  const scoped=async()=>browser.forScope((await browser.scope()).scope);
  return {browser:{...browser,list:async(...args)=>(await scoped()).list(...args),
    history:async(...args)=>(await scoped()).history(...args)},state,id:rows[0].id};
}

test('desktop inbox projects only active flags on authorized rows, without reading turn history',async()=>{
  const {browser,state}=fixture(6);
  const flags=['waitingOnUserInput','waitingOnApproval'];
  for(const [i,activeFlags] of [[flags[0]],[flags[1]],flags,[],undefined,flags].entries()){
    state.rows[i].status={type:'active',activeFlags,command:'private command'};
  }
  state.index.delete(state.rows[5].id);
  const {threads}=await browser.list();
  assert.deepEqual(threads.map(t=>t.attention),['waitingAnswer','waitingApproval','waitingBoth',undefined,undefined]);
  assert.equal(threads[4].attentionUnknown,true);
  assert.ok(threads.every(t=>t.running));
  assert.doesNotMatch(JSON.stringify(threads),/activeFlags|private command/);
  state.rows[0].status={type:'idle',activeFlags:flags};
  assert.equal((await browser.list()).threads[0].attention,undefined);
  assert.equal(state.reads,0);
});

test('desktop detail mirrors waiting flags without exposing requests or reviving completed turns',async()=>{
  const {browser,state,id}=fixture();
  state.turnStatus='inProgress';
  for(const [activeFlags,expected] of [[['waitingOnApproval'],'waitingApproval'],[['waitingOnUserInput'],'waitingAnswer'],
    [['waitingOnUserInput','waitingOnApproval'],'waitingBoth'],[[],undefined]]){
    state.rows[0].status={type:'active',activeFlags,command:'private command'};
    const page=await browser.history(id);
    assert.equal(page.waitingStatus,expected);
    assert.doesNotMatch(JSON.stringify(page),/private command|activeFlags/);
  }
  state.rows[0].status.activeFlags=['waitingOnApproval'];
  state.turnStatus='completed';
  assert.equal((await browser.history(id)).waitingStatus,undefined);
});

test('direct lookup validates the inclusion hint and falls back on older servers',async()=>{
  const {state:{rows,index}}=fixture(25);
  const target=rows.at(-1);
  for (const mode of ['supported','ignored','rejected','wrongPath']) {
    let calls=0;
    const client={async request(method,params){
      calls++;
      assert.equal(method,'thread/list');
      if (params.includedThreadIds) {
        assert.deepEqual(params.includedThreadIds,[target.id]);
        if (mode==='rejected') throw Object.assign(Error('invalid params'),{rpcCode:-32602});
        if (mode==='wrongPath') return {data:[{...target,path:rows[0].path}],nextCursor:null};
        if (mode==='supported') return {data:[target],nextCursor:null};
      }
      const i=Number(params.cursor);
      return {data:rows.slice(i,i+10),nextCursor:i+10<rows.length?String(i+10):null};
    }};
    assert.deepEqual(await candidates(client,index,target.id),[target]);
    assert.equal(calls,mode==='supported'?1:4);
  }
});

test('combined navigation uses only authorized rows and still requires final account confirmation',async()=>{
  const {browser,state}=fixture(2);
  state.rows[0].projectId='p';
  state.rows[1].cwd='C:\\private\\hidden';
  state.index.delete(state.rows[1].id);
  const {scope}=await browser.scope();
  const api=browser.forScope(scope,{includeProjects:true});
  const page=await api.list();
  assert.deepEqual(page.projects.map(p=>p.name),['Project']);
  assert.equal(page.threads.length,1);
  assert.equal((await browser.forScope(scope).list()).projects,undefined);
  state.failProjects=true;
  assert.equal((await api.list()).projects,null);
  state.freshWork='b';
  await assert.rejects(api.list(),{statusCode:409,scopeChanged:true});
});

test('Windows pages intersect actual returned IDs with the index; skip unrelated or unproven rows',async()=>{
  const {browser,state}=fixture(33);
  const rows=state.rows;
  state.index.delete(rows[0].id);
  rows[1].parentThreadId=rows[0].id;
  rows[2].attachedToThreadId=rows[0].id;
  rows[3].archived=true;
  rows[4].ephemeral=true;
  rows[5].path='other';
  rows[6].source='subagent';
  rows[7].section={id:'01984de2-8f74-7c91-a3b2-5c5e937cf318'};
  const a=await browser.list();
  assert.equal(a.threads.length,24);
  assert.ok(a.threads[0].pinned);
  assert.ok(a.threads.every(t=>!t.canPin));
  assert.doesNotMatch(JSON.stringify(a),/私有|\\.jsonl/);
  const b=await browser.list(a.nextCursor);
  assert.equal(b.scope,a.scope);
  assert.equal(b.nextCursor,null);
  assert.deepEqual([...a.threads,...b.threads].map(t=>t.id),rows.slice(7).map(t=>t.id));
  state.work='b';
  await assert.rejects(browser.list(a.nextCursor),{statusCode:409});
  assert.deepEqual((await browser.list()).threads,[]);
});

test('Windows denies direct reads before requesting content when account, metadata or membership disagree',async()=>{
  for (const change of [
    s=>s.rows.pop(),s=>s.index.clear(),s=>s.rows[0].path+='file',
    s=>s.header=null,s=>s.header.userId='different',s=>s.header.accountId='other',
    s=>s.rows[0].parentThreadId=randomUUID(),s=>s.rows[0].ephemeral=true
  ]) {
    const {browser,state,id}=fixture();
    change(state);
    await assert.rejects(browser.history(id),{statusCode:404});
    assert.equal(state.reads,0);
  }
});

test('Windows never returns a history page after a scope change or metadata loss',async()=>{
  for (const change of [s=>s.freshWork='b',s=>s.work='b',s=>s.header=null,s=>s.index.clear()]) {
    const {browser,state,id}=fixture();
    state.during=()=>change(state);
    await assert.rejects(browser.history(id),err=>[404,409].includes(err.statusCode));
  }
  const {browser,state}=fixture();
  state.work=null;
  await assert.rejects(browser.list(),{statusCode:403});
});

test('history fails closed without queue evidence, reuses public turn rendering and binds pagination to the thread',async()=>{
  const {browser,state,id}=fixture(2);
  const a=await browser.history(id);
  assert.equal(a.writable,false);
  assert.equal(a.turns[0].items[0].text,'answer');
  assert.doesNotMatch(JSON.stringify(a),/opaque-upstream|secret/);
  await assert.rejects(browser.history(state.rows[1].id,a.nextCursor),{statusCode:409});
  assert.equal((await browser.history(id,a.nextCursor)).nextCursor,null);
  state.loop=true;
  await assert.rejects(browser.list(),{statusCode:503});
});

test('Windows private endpoint checks the host and origin, requires scope on writes, SSE and other APIs',async t=>{
  const {browser,id}=fixture();
  const host='work.local.ts.net:10443';
  const server=mobileServer(browser,{windows:true,tailnetHost:host});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const path='/api/threads/'+id;
  const {scope}=await (await fetch(url+'/api/scope')).json();
  assert.equal((await fetch(url+'/api/threads',{headers:{'x-mobile-scope':scope}})).status,200);
  assert.equal((await fetch(url+'/api/threads')).status,403);
  for (const api of ['/api/push','/api/tasks','/api/projects',path+'/events',path+'/images/1','/api/list-events','/sw.js']) {
    assert.equal((await fetch(url+api)).status,403);
  }
  assert.equal((await fetch(url+path,{headers:{origin:'https://wrong.example'}})).status,403);
  for (const action of ['messages','pin']) {
    assert.equal((await fetch(url+path+'/'+action,{method:'POST'})).status,403);
  }
});

test('Tailscale requires a running tailnet and unused HTTPS target with no Funnel',()=>{
  const status={Self:{DNSName:'host.example.ts.net.',Online:true},BackendState:'Running'};
  assert.equal(tailnetHost(status,{}),'host.example.ts.net:10443');
  for (const config of [{Foreground:{other:{TCP:{10443:{}}}}},{Web:{other:{Handlers:{'/':{Proxy:'http://127.0.0.1:4327'}}}}},{TCP:{10443:{}}},{Web:{'host.example.ts.net:10443':{}}},{AllowFunnel:{'host.example.ts.net:10443':true}}]) {
    assert.throws(()=>tailnetHost(status,config));
  }
  assert.throws(()=>tailnetHost({...status,BackendState:'Stopped'},{}));
});
