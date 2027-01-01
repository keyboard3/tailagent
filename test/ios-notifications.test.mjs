import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appleMessage } from '../src/apns.mjs';
import { createIOSNotifications, createNotificationFeed } from '../src/ios-notifications.mjs';
import { mobileServer } from '../src/http.mjs';

const scope = 'a'.repeat(43), generation = 'b'.repeat(43), bundle = 'dev.tailagent.mobile';
const session = { scope, generation, available: true };
const ctx = { principal: 'owner', authorize: async () => {}, generation, bundle };
const alert = 'aa'.repeat(32), live = 'bb'.repeat(32), installation = randomUUID();
const base = { running: 0, approval: 0, answer: 0, result: '' };

test('iOS 任务快照脱敏、聚合、忽略静默任务，拒绝账号切换', async () => {
  const now = Date.now();
  const threads = ['running','waitingBoth','waitingAnswer','idle','notLoaded','idle','unknown']
    .map(status => ({ id:randomUUID(), status, title:'private title', updatedAt: Math.floor(now/1000), unread:status==='idle' }));
  const signals = [{ thread:threads[2].id, key:'question', kind:'answer' }];
  const shared = {
    notificationThreads:async () => ({ threads, signals }),
    notificationTurn:async id => ({ id:'private turn', status:id===threads[4].id?'failed':'completed', silent:id===threads[5].id })
  };
  const workspace = {
    notificationStatus:async () => session,
    markUnread:async (_, rows) => { rows[0].unreadReply = { turnId:'private turn' }; }
  };
  const feed = createNotificationFeed({ shared, workspace });
  const result = await feed();
  assert.deepEqual(result.state, { ...base, running:1, approval:1, answer:1 });
  assert.equal(result.badge, 3);
  assert.deepEqual(result.events.map(e=>e.kind).sort(), ['answer','approval','completed','failed']);
  assert(!JSON.stringify(result).includes('private'));
  let changed = false;
  workspace.notificationStatus = async () => {
    if (changed) return { ...session, generation:'new' };
    changed = true;
    return session;
  };
  await assert.rejects(createNotificationFeed({ shared, workspace })(), {statusCode:409});
});

test('APNs 只发送通用提醒，活动更新和结束使用独立主题及正确时戳', () => {
  const msg = { bundle, token:alert, now:1234000, badge:2, event:{ kind:'approval', id:'opaque', thread:randomUUID() } };
  const normal = appleMessage(msg);
  assert(!normal.body.includes(msg.event.thread));
  assert.equal(normal.headers['apns-topic'], bundle);
  assert.equal(JSON.parse(normal.body).route,'opaque');
  const update = appleMessage({ ...msg, state:{ ...base, running:1 } });
  assert.equal(update.headers['apns-topic'], bundle+'.push-type.liveactivity');
  assert.equal(update.headers['apns-push-type'], 'liveactivity');
  assert.equal(JSON.parse(update.body).aps['stale-date'],1414);
  assert.equal(JSON.parse(update.body).aps['content-state'].pushedAt,1234);
  const end = JSON.parse(appleMessage({ ...msg, state:base }).body).aps;
  assert.equal(end.event,'end');
  assert.equal(end['dismissal-date'],1294);
});

async function relay(t) {
  const root=await mkdtemp(join(tmpdir(),'tailagent-ios-'));
  const sent=[];
  const thread=randomUUID();
  const snap={ ...session, badge:1, active:[thread], observed:[thread], state:{ ...base,running:1 },
    events:[{thread:randomUUID(), id:'prior',kind:'completed'}] };
  let time=Date.now(), owner='owner', response='ok';
  const provider={ bundle, close(){}, async send(msg){ sent.push(msg); return response; } };
  const settings={ root, now:()=>time, feed:async()=>snap, provider, workspace:{notificationStatus:async()=>session} };
  const start=async()=>{
    const ios=await createIOSNotifications(settings);
    ios.start({platformKey:async()=>owner});
    t.after(()=>ios.close());
    return ios;
  };
  t.after(()=>rm(root,{recursive:true,force:true}));
  return { root, snap, thread, sent, start, advance:n=>time+=n, owner:s=>owner=s, response:s=>response=s };
}

test('注册仅基线、任务完成去重、重启恢复、退订与令牌隔离', async t=>{
  const f=await relay(t);
  const ios=await f.start();
  const register={action:'register',installation,alert,live};
  await assert.rejects(ios.handle(register,{...ctx,generation:'other'}),{statusCode:409});
  await assert.rejects(ios.handle({...register,live:'bad'},ctx),{statusCode:400});
  await assert.rejects(ios.handle(register,{...ctx,bundle:'another.app'}),{statusCode:403});
  await ios.handle(register,ctx);
  await ios.poll();
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].token,live);
  f.snap.active=[];
  f.snap.state=base;
  f.snap.events.push({thread:f.thread,id:'new',kind:'failed'});
  f.owner('wrong');
  await ios.poll();
  assert.equal(f.sent.length,1);
  f.owner('owner');
  await ios.poll();
  assert.equal(f.sent.length,3);
  assert.equal(f.sent[1].state.result,'failed');
  assert.deepEqual(f.sent[2].event,{id:'new',kind:'failed'});
  const file=join(f.root,'devices.json');
  assert(!(await readFile(file,'utf8')).includes(f.thread));
  if(process.platform!=='win32')assert.equal((await stat(file)).mode&0o777,0o600);
  ios.close();
  const next=await f.start();
  await next.poll();
  assert.equal(f.sent.length,3);
  await next.handle({action:'remove',installation},ctx);
  f.snap.events.push({thread:f.thread,id:'other',kind:'answer'});
  await next.poll();
  assert.equal(f.sent.length,3);
});

test('APNs 暂时失败延迟重试，令牌失效停止投递', async t=>{
  const f=await relay(t);
  const ios=await f.start();
  await ios.handle({action:'register',installation,alert},ctx);
  f.snap.events.push({thread:f.thread,id:'new',kind:'answer'});
  f.response('retry');
  await ios.poll();
  await ios.poll();
  assert.equal(f.sent.length,1);
  f.advance(12000);
  f.response('invalid');
  await ios.poll();
  await ios.poll();
  assert.equal(f.sent.length,2);
});

test('iOS API 拒绝浏览器、代理和未知身份，缺密钥仍可获取前台快照',async t=>{
  const root=await mkdtemp(join(tmpdir(),'tailagent-native-'));
  const ios=await createIOSNotifications({ root,feed:async()=>({...session,state:base,badge:0,events:[]}) });
  const server=mobileServer({}, { ios });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{ios.close();server.close();server.closeAllConnections();await rm(root,{recursive:true,force:true})});
  const origin='http://127.0.0.1:'+server.address().port;
  const url=origin+'/api/native/ios';
  const headers={'X-Mobile-Request':'1','X-TailAgent-iOS':bundle};
  for(const extra of [{origin},{'sec-fetch-site':'same-origin'},{'x-forwarded-host':'wrong'},{'X-TailAgent-iOS':''},{'X-Mobidesk-Link':'1'}]){
    assert.equal((await fetch(url,{headers:{...headers,...extra}})).status,403);
  }
  assert.equal((await fetch(url,{headers,method:'POST',body:'{}'})).status,403);
  const response=await fetch(url,{headers});
  assert.equal(response.status,200);
  assert.equal((await response.json()).remote,false);
});

test('临时不可见的终态恢复时不重复提醒，新的请求可以再次提醒', async t => {
  const f = await relay(t);
  const ios = await f.start();
  await ios.handle({ action:'register', installation, alert }, ctx);
  const prior = f.snap.events[0];
  const wait = { thread:f.thread, id:'question', kind:'answer' };
  f.snap.events = [wait];
  await ios.poll();
  f.snap.events = [prior];
  await ios.poll();
  f.snap.events = [prior, wait];
  await ios.poll();
  assert.deepEqual(f.sent.map(row => row.event.id), ['question', 'question']);
  f.advance(8 * 24 * 3600000);
  f.snap.events.push({ thread:f.thread, id:'expired', kind:'completed' });
  await ios.poll();
  assert.equal(f.sent.length, 2);
});

test('真实 HTTP 私网直连注册要求同账号复核且禁止网页调用', async t => {
  const f = await relay(t);
  const ios = await f.start();
  const tailnetHost = 'example.tailnet.ts.net:10443';
  let owner = false, verified = false;
  const identifyOwner = async () => owner ? { key:'owner', recheck:async()=>verified } : undefined;
  identifyOwner.platformKey = async () => 'owner';
  const server = mobileServer({}, { ios, tailnetHost, identifyOwner });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections()});
  async function register(extra={}) {
    const { request } = await import('node:http');
    return new Promise((resolve,reject) => {
      const req = request({
        method:'POST', host:'127.0.0.1',port:server.address().port,path:'/api/native/ios',
        headers:{Host:tailnetHost,'X-Mobile-Request':'1','X-TailAgent-iOS':bundle,
          'Content-Type':'application/json','X-Owner-Generation':generation,...extra}
      }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error',reject);
      req.end(JSON.stringify({action:'register',installation,alert}));
    });
  }
  assert.equal(await register(),403);
  owner = true;
  assert.equal(await register(),403);
  verified = true;
  assert.equal(await register({ Origin:'https://'+tailnetHost }),403);
  assert.equal(await register({ 'X-Owner-Generation':'stale' }),409);
  assert.equal(await register(),200);
});

async function completionFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'tailagent-grace-'));
  let time = 1_800_000_000_000;
  const now = () => time;
  const thread = { id: randomUUID(), name: '修复任务同步', updatedAt: time / 1000, status: 'running', unread: false };
  const turn = { id: 'turn-a', status: 'completed', completedAt: time / 1000 };
  const shared = {
    notificationThreads: async () => ({ threads: [{...thread}], signals: [] }),
    notificationTurn: async () => ({...turn})
  };
  const sent = [], checks = [];
  const workspace = {
    notificationStatus: async () => session,
    markUnread: async (_, rows) => {
      for (const row of rows) row.unreadReply = { turnId: turn.id, itemId: 'answer' };
      return rows.map(row => ({ thread: row, turnId: turn.id }));
    },
    async unreadTurn(account, id) {
      assert.equal(account, scope);
      assert.equal(id, thread.id);
      checks.push(time);
      return thread.unread ? turn.id : undefined;
    }
  };
  const provider = { bundle, close(){}, async send(msg) { sent.push(msg); return 'ok'; } };
  const ios = await createIOSNotifications({ root, workspace, shared, provider, now });
  ios.start({platformKey:async ()=>'owner'});
  t.after(async () => { ios.close(); await rm(root, {recursive:true,force:true}); });
  await ios.handle({action:'register',installation,alert,titles:'1'}, ctx);
  time += 10000;
  thread.updatedAt = turn.completedAt = time / 1000;
  thread.status = 'idle';
  thread.unread = true;
  return { ios, thread, turn, sent, checks, workspace, provider, shared, advance:ms => time+=ms, root };
}

test('读取任务期间撤权的置顶不会进入 iOS 快照、实时活动或角标', async t => {
  const f = await completionFixture(t);
  Object.assign(f.thread, { sharedPin: true, notificationPin: true });
  let revoked = false;
  f.shared.notificationTurn = async () => {
    revoked = true;
    return f.turn;
  };
  f.workspace.markUnread = async () => {
    assert.equal(revoked, true);
    return [];
  };
  const snap = await f.ios.handle(null, { ...ctx, titles: true });
  assert.deepEqual(snap.events, []);
  assert.deepEqual(snap.state, { ...base, tasks: [] });
  assert.equal(snap.badge, 0);
  assert(!JSON.stringify(snap).includes(f.thread.id));
});

test('共享置顶只通知仍授权的完成回复，即使允许显示标题也脱敏', async t => {
  const f = await completionFixture(t);
  Object.assign(f.thread, { sharedPin: true, notificationPin: true, status: 'waitingApproval' });
  f.shared.resolveReadablePin = async () => null;
  await f.ios.poll();
  assert.deepEqual(f.sent, []);
  f.thread.status = 'idle';
  f.advance(7000);
  await f.ios.poll();
  assert.deepEqual(f.sent, []);
  f.shared.resolveReadablePin = async () => f.thread;
  await f.ios.poll();
  await f.ios.poll();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].event.kind, 'completed');
  assert.match(f.sent[0].event.title, /^任务 #/);
  assert(!JSON.stringify(f.sent).includes(f.thread.name));
  const snap = await f.ios.handle(null, { ...ctx, titles: true });
  assert.equal(snap.events[0].id, f.sent[0].event.id);
  assert.equal(snap.events[0].thread, f.thread.id);
  assert(!JSON.stringify(snap).includes(f.thread.name));
  f.shared.notificationThreads = async () => ({ threads: [], signals: [] });
  assert.deepEqual((await f.ios.handle(null, ctx)).events, []);
});

test('完成后五秒内电脑读过，即使设备快照仍为未读也不再提醒',async t=>{
  const f = await completionFixture(t);
  await f.ios.poll();
  const pending = await f.ios.handle(null,{...ctx,titles:true});
  assert.equal(pending.events[0].delivery, 'pending');
  assert.equal(pending.retryAfterMs, 5000);
  assert.equal(pending.events[0].title, f.thread.name);
  f.advance(4999);
  await f.ios.poll();
  assert.deepEqual(f.checks,[]);
  assert.deepEqual(f.sent,[]);
  f.thread.unread = false;
  f.advance(1);
  await f.ios.poll();
  assert.equal(f.checks.length, 1);
  assert.equal((await f.ios.handle(null,ctx)).events[0].delivery, 'read');
  f.thread.unread = true;
  f.advance(8000);
  await f.ios.poll();
  assert.deepEqual(f.sent,[]);
});

test('五秒后仍未读才发送一次，标题不会写入订阅文件',async t=>{
  const f = await completionFixture(t);
  await f.ios.poll();
  f.advance(4999);
  await f.ios.poll();
  assert.equal(f.sent.length,0);
  f.advance(1);
  await f.ios.poll();
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].event.title,f.thread.name);
  assert.equal((await f.ios.handle(null,ctx)).events[0].delivery,'send');
  assert(!JSON.stringify(f.sent).includes(f.thread.id));
  assert(!JSON.stringify(f.sent).includes(f.turn.id));
  assert(!(await readFile(join(f.root,'devices.json'),'utf8')).includes(f.thread.name));
  await f.ios.poll();
  assert.equal(f.sent.length,1);
});

test('未读复核失败时暂缓，重试发现已换轮不发送旧通知', async t=>{
  const f = await completionFixture(t);
  f.advance(7000);
  f.workspace.unreadTurn = async () => { throw Error('offline'); };
  await f.ios.poll();
  assert.equal(f.sent.length,0);
  f.workspace.unreadTurn = async () => 'turn-b';
  await f.ios.poll();
  assert.equal(f.sent.length,0);
});

test('APNs 超时重试时电脑已读，取消补发',async t=>{
  const f = await completionFixture(t);
  f.provider.send = async msg => { f.sent.push(msg); return 'retry'; };
  f.advance(6500);
  await f.ios.poll();
  assert.equal(f.sent.length,1);
  f.thread.unread=false;
  f.advance(12000);
  await f.ios.poll();
  assert.equal(f.checks.length,2);
  assert.equal(f.sent.length,1);
});

test('锁屏按待批准、待回答、进行中排序，标题按设备选择，永不从路径或消息取名',async t=>{
  const f = await completionFixture(t);
  const threads = ['running','waitingBoth','waitingAnswer','running'].map((status,index)=>({
    id:randomUUID(),status,updatedAt:index,preview:'private preview',
    name:['/Users/person/file','批准构建','回答问题','同步会话'][index]
  }));
  const workspace={ notificationStatus:async()=>session,markUnread:async()=>{} };
  const shared={ notificationThreads:async()=>({threads, signals:[]}) };
  const ios=await createIOSNotifications({root:f.root,shared,workspace});
  t.after(()=>ios.close());
  const redacted = await ios.handle(null,ctx);
  assert(redacted.state.tasks.every(r=>/^任务 #[\w-]{5}$/.test(r.title)));
  assert(!JSON.stringify(redacted).includes('批准构建'));
  const visible = await ios.handle(null,{...ctx,titles:true});
  assert.deepEqual(visible.state.tasks.map(t=>t.title),['批准构建','回答问题','同步会话']);
  assert(!JSON.stringify(visible).includes('private'));
  f.thread.name = '/Users/person/file';
  await f.ios.poll();
  f.advance(6000);
  await f.ios.poll();
  assert.match(f.sent[0].event.title,/^任务 #/);
  assert(!JSON.stringify(f.sent).includes('/Users/'));
});

test('标题按设备隔离，审批不等待五秒，实时活动结束保留具体任务',async t=>{
  const f=await completionFixture(t);
  await f.ios.handle({action:'register',installation,alert,live,titles:'1'},ctx);
  const second='dd'.repeat(32);
  await f.ios.handle({action:'register',installation:randomUUID(),alert:second},ctx);
  f.thread.status='waitingApproval';
  f.advance(3000);
  await f.ios.poll();
  assert.equal(f.sent.find(m=>m.token===alert).event.title,f.thread.name);
  assert.match(f.sent.find(m=>m.token===second).event.title,/^任务 #/);
  assert.equal(f.sent.find(m=>m.token===live).state.tasks[0].title,f.thread.name);
  f.thread.status='idle';
  f.advance(3000);
  await f.ios.poll();
  const end=f.sent.filter(m=>m.token===live).at(-1);
  assert.equal(end.state.result,'completed');
  assert.equal(end.state.tasks[0].title,f.thread.name);
  const payload=appleMessage({...f.sent.find(m=>m.token===alert),bundle,now:Date.now()});
  assert.equal(JSON.parse(payload.body).aps.alert.title,f.thread.name);
});
