import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, writeFile, appendFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { checkDesktopIdle, recheckMacIdle } from '../src/owner-idle.mjs';
import { startHandoff } from '../src/owner-handoff.mjs';
import { pairLocks, checkGuardianInit } from '../src/mac-idle-evidence.mjs';

const account = {userId:'user',accountId:'workspace',sessionId:'login'};
const id = n => '11111111-1111-7111-8111-' + String(n).padStart(12,'0');
const version7 = time => {
  const hex = time.toString(16).padStart(12,'0');
  return hex.slice(0,8)+'-'+hex.slice(8)+'-7888-8888-888888888888';
};
const child=id(1), parent=id(2), daemon=id(3), guard=id(4);
const event = (type,extra={}) => ({type:'event_msg',payload:{type,...extra}});
const terminal=event('task_complete',{turn_id:'turn'});
const line=value=>JSON.stringify(value)+'\n';
const guardianMeta={type:'session_meta',payload:{id:guard,source:{subagent:{other:'guardian'}}}};
const item={type:'compaction',id:'cmp_test',encrypted_content:'opaque',
  internal_chat_message_metadata_passthrough:{turn_id:id(65)}};
const keys='approval_policy approvals_reviewer collaboration_mode cwd disabled_plugin_ids guardian_retention model model_provider_id permission_profile personality reasoning_effort reasoning_summary requested_approvals_reviewer runtime_workspace_roots service_tier';
const settings={thread_id:guard,thread_settings:Object.fromEntries(keys.split(' ').map(k=>[k,null]))};
const boot=[guardianMeta,{type:'response_item',payload:item},event('thread_settings_applied',settings)];

test('only the exact empty Guardian initialization is recognized',()=>{
  let status='completed';
  const history={prepare:()=>({all:()=>[{status,thread_id:child,completed_at:1}]})};
  const validate=(rows,bounded=false)=>checkGuardianInit(Buffer.from(rows.map(line).join('')),bounded,guard,history);
  validate(boot);
  assert.throws(()=>validate(boot,true));
  assert.throws(()=>validate([guardianMeta,{type:'response_item',payload:{...item,content:'unexpected'}},boot[2]]));
  assert.throws(()=>validate([guardianMeta,boot[1],event('thread_settings_applied',{...settings,thread_id:child})]));
  status='inProgress';
  assert.throws(()=>validate(boot));
  status='completed';
  assert.throws(()=>validate([...boot,event('task_started')]));
  assert.throws(()=>validate([guardianMeta,{type:'response_item',payload:{type:'message'}},boot[2]]));
  assert.throws(()=>validate([{type:'session_meta',payload:{id:guard,source:'cli'}},...boot.slice(1)]));
});

test('requires an old, unique, newly minted companion lock',()=>{
  const now=Date.now(), born=now-120000, missing=version7(born);
  const stamp=ms=>({size:'0',born:String(ms*1e6),modified:String(ms*1e6)});
  const pair=new Map([[child,stamp(born-120)],[missing,stamp(born)]]);
  const run=(map,clock=now)=>pairLocks(map,new Set([missing]),clock);
  assert.equal(run(pair).get(missing),child);
  assert.throws(()=>run(pair,born+500));
  assert.throws(()=>run(new Map(pair).set(parent,stamp(born-90))));
  assert.throws(()=>run(new Map(pair).set(child,stamp(born-2000))));
  assert.throws(()=>run(new Map(pair).set(missing,stamp(born+5000))));
  assert.throws(()=>run(new Map(pair).set(missing,{...stamp(born),size:'1'})));
});

async function fixture(t) {
  const home=await realpath(await mkdtemp(join(tmpdir(),'mac-idle-check-')));
  const root=join(home,'.codex'), locks=join(root,'thread-writer-locks');
  const date=join(root,'sessions','2026','12','27');
  const archive=join(root,'archived_sessions');
  const stores=[];
  t.after(async()=>{for(const store of stores)store.close();await rm(home,{recursive:true,force:true});});
  for(const path of [locks,date,archive])await mkdir(path,{recursive:true});
  function db(name,sql){
    const d=new DatabaseSync(join(root,name+'_1.sqlite'));
    stores.push(d);d.exec(sql);return d;
  }
  const state=db('state','CREATE TABLE threads (id TEXT PRIMARY KEY,rollout_path TEXT,creator_user_id TEXT,creator_account_id TEXT,source TEXT,archived INTEGER);CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT,status TEXT)');
  const history=db('thread_history','CREATE TABLE thread_turns (thread_id TEXT,turn_id TEXT,status TEXT,completed_at INTEGER,rollout_ordinal INTEGER);CREATE TABLE thread_items(thread_id TEXT);CREATE TABLE thread_realtime_items(thread_id TEXT);CREATE TABLE thread_history_projection_state(thread_id TEXT)');
  const queue=db('queue','CREATE TABLE queued_items(thread_id TEXT)');
  const goals=db('goals','CREATE TABLE thread_goals(thread_id TEXT,status TEXT)');
  const insert=state.prepare('INSERT INTO threads VALUES (?,?,?,?,?,0)');
  insert.run(parent,'unused','user','workspace','vscode');
  const source={subagent:{thread_spawn:{parent_thread_id:parent}}};
  const path=join(date,'rollout-2026-12-27T01-02-03-'+child+'.jsonl');
  insert.run(child,path,'user','workspace',JSON.stringify(source));
  state.prepare('INSERT INTO thread_spawn_edges VALUES (?,?,?)').run(parent,child,'open');
  history.prepare('INSERT INTO thread_turns VALUES (?,?,?,?,?)').run(child,'turn','completed',1,1);
  const meta={type:'session_meta',payload:{id:child,creator_user_id:'user',creator_account_id:'workspace',parent_thread_id:parent,source}};
  await writeFile(path,[meta,event('task_started'),terminal].map(line).join(''));
  await writeFile(join(locks,child+'.lock'),'');
  await wait(25);
  const missing=version7(Date.now()-30);
  await writeFile(join(locks,missing+'.lock'),'');
  await writeFile(join(locks,daemon+'.lock'),'');
  const f={home,root,archive,path,history,goals,queue,state,missing,scans:0,quits:0,owner:22,running:true};
  const instance='501:888:1780000000';
  const host={platform:'darwin',owners:async key=>f.none?[]:[key===daemon?f.owner:11],
    writersReleased:async()=>true,
    writerScope:async()=>({serverPid:11,daemonPid:22,serverStart:f.start??'first'}),
    inspect:async()=>({running:f.running,instance}),
    requestQuit:async info=>{
      await f.beforeQuit?.();
      if(!await recheckMacIdle({home,instance,host,...info}))return {requested:false};
      f.quits++;f.running=false;return {requested:true};
    }};
  const client={alive:true,request:async method=>{
    assert.equal(method,'accountSession/list');
    if(++f.scans===2)await f.during?.();
    return {activeSessionId:'login',sessions:[{sessionId:'login',userId:'user',selectedWorkspaceAccountId:'workspace',isActive:true}]};
  }};
  const now=Date.now();
  t.mock.timers.enable({apis:['Date'],now:now+120000});
  f.check=()=>checkDesktopIdle({client,account,host,home,instance});
  f.simulate=async()=>{
    let activated=0;
    const job=startHandoff({host,probe:async(_,run)=>run(client,account),home,
      principal:{recheck:async()=>{await f.beforeActivate?.();return true}},
      checkReady(){},activate(){activated++},idle:args=>checkDesktopIdle({...args,home}),wait:async()=>{if(f.running)throw Error('blocked')}});
    await job.done;
    return {activated,quits:f.quits};
  };
  return f;
}

test('simulated Mac handoff reaches only the fake quit after verified completion',async t=>{
  const f=await fixture(t);
  assert.deepEqual(await f.simulate(),{activated:1,quits:1});
});
test('an admitted turn blocks Quit, completion permits it on a new check',async t=>{
  const f=await fixture(t);
  f.history.exec("UPDATE thread_turns SET status='inProgress'");
  assert.deepEqual(await f.simulate(),{activated:0,quits:0});
  f.history.exec("UPDATE thread_turns SET status='completed'");
  assert.deepEqual(await f.simulate(),{activated:1,quits:1});
});
test('new work during observation never reaches the quit action',async t=>{
  const f=await fixture(t);
  f.during=()=>appendFile(f.path,line(event('task_started')));
  assert.deepEqual(await f.simulate(),{activated:0,quits:0});
});
test('blocks new evidence for a companion during observation',async t=>{
  const f=await fixture(t);
  f.during=()=>f.history.prepare('INSERT INTO thread_history_projection_state VALUES (?)').run(f.missing);
  assert.equal((await f.check()).idle,false);
});
for(const [label,change] of Object.entries({
  'foreign writer':f=>{f.owner=999},
  'orphan spawn':f=>f.state.exec('DELETE FROM thread_spawn_edges'),
  'wrong account':f=>f.state.exec("UPDATE threads SET creator_user_id='other'"),
  'pending goal':f=>f.goals.prepare("INSERT INTO thread_goals VALUES (?, 'active')").run(f.missing),
  'pending queue':f=>f.queue.prepare('INSERT INTO queued_items VALUES (?)').run(f.missing),
  'archived rollout':f=>writeFile(join(f.archive,'rollout-'+f.missing+'.jsonl.zst'),''),
  'another terminal turn':f=>appendFile(f.path,line(event('task_complete',{turn_id:'other'}))),
  'activity with no index':f=>f.history.prepare('INSERT INTO thread_items VALUES (?)').run(f.missing),
  'restarted helper':f=>{f.during=()=>{f.start='later'}},
  'an old lock reopening after the second sample':f=>{f.none=true;f.beforeQuit=()=>{f.none=false}},
  'daemon lock becoming a desktop lock':f=>{f.beforeQuit=()=>{f.owner=11}},
  'late queue entry':f=>{f.beforeQuit=()=>f.queue.prepare('INSERT INTO queued_items VALUES (?)').run(child)},
}))test('keeps the Mac running on '+label,async t=>{
  const f=await fixture(t);await change(f);
  assert.deepEqual(await f.simulate(),{activated:0,quits:0});
});
