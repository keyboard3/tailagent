import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, rm, writeFile, link, symlink, realpath, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWindowsGuard } from '../src/windows-guard.mjs';
import { queryWindowsLock } from '../src/windows-lock.mjs';

const id = '12345678-abcd-1234-5678-123456789abc';
const desktop = {
  home:'C:\\Users\\中文 名', executable:'C:\\Store\\app\\resources\\codex.exe',
  desktopVersion:'26.1.2.3', session:'interactive',
  generation:'41/42/638765432112345678/' + 'A'.repeat(64)
};
const discover = async () => ({...desktop});

test('settings require exclusive transient writer and open uses fixed thread URI',async()=>{
  let activation;
  for (const owners of [[43,44],[43],[43,42],[43,44,42],null]) {
    const {ownsThread,openThread}=createWindowsGuard({discover,query:async()=>({probe:43,owners}),
      activate:async data=>{activation=data;}});
    assert.equal(await ownsThread(id,desktop,44),owners?.length===2 && owners.includes(44));
    assert.equal(await ownsThread(id,desktop,42),false);
    await assert.rejects(openThread(id+'?prompt=test',desktop));
    await openThread(id,desktop);
    assert.equal(activation.uri,'codex://threads/'+id);
  }
});

test('a missing lock, an orphan and a Desktop holder have distinct evidence', async () => {
  for (const [owners, loaded] of [[null, false], [[43], false], [[42,43], true]]) {
    const {windowsGuard} = createWindowsGuard({
      discover, query:async (home, thread) => {
        assert.equal(home, desktop.home);
        assert.equal(thread, id);
        return {probe:43, owners};
      }
    });
    const result = await windowsGuard(id.toUpperCase(), desktop);
    assert.equal(result.ok, true);
    assert.equal(result.loaded, loaded);
  }
});

test('unknown holders, incomplete samples and query errors block submission', async () => {
  for (const owners of [[41,43], [42,43,44], [], [42], [43,0], [43,'42'], 43, undefined]) {
    const {windowsGuard} = createWindowsGuard({discover, query:async () => ({probe:43, owners})});
    assert.equal((await windowsGuard(id, desktop)).ok, false);
  }
  const {windowsGuard} = createWindowsGuard({discover, query:async () => { throw new Error('PRIVATE'); }});
  const result = await windowsGuard(id, desktop);
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.reason, /PRIVATE/);
});

test('a changed Desktop, invalid path or malformed ID cannot pass the guard or wake', async () => {
  const {windowsGuard, wakeWindows} = createWindowsGuard({
    discover, query:async () => ({probe:43, owners:null}), activate:async () => {}
  });
  for (const change of [
    {session:'session-zero'}, {desktopVersion:'26.1.2.4'}, {executable:'other'},
    {generation:desktop.generation.replace('42/', '43/')}, {home:'C:\\Users\\Other'}
  ]) {
    assert.equal((await windowsGuard(id, {...desktop,...change})).ok, false);
    await assert.rejects(wakeWindows(id, {...desktop,...change}));
  }
  for (const badId of [id + '\n', '../' + id, id + '?', null]) {
    assert.equal((await windowsGuard(badId, desktop)).ok, false);
    await assert.rejects(wakeWindows(badId, desktop));
  }
  const invalid = {...desktop,home:'C:\\Users\\..\\Other'};
  const bad = createWindowsGuard({discover:async () => invalid, query:async () => ({probe:43, owners:null})});
  assert.equal((await bad.windowsGuard(id, invalid)).ok, false);
});

test('a restart during the owner query invalidates the sample even with a reused PID', async () => {
  let current = desktop;
  const {windowsGuard} = createWindowsGuard({
    discover:async () => current,
    query:async () => {
      current = {...desktop,generation:desktop.generation.replace('678/', '679/')};
      return {probe:43, owners:[42,43]};
    }
  });
  assert.equal((await windowsGuard(id, desktop)).ok, false);
});

test('wake hands one exact URI to the injected launcher and propagates failure', async () => {
  const launches = [];
  const {wakeWindows} = createWindowsGuard({
    discover, activate:async data => {
      launches.push(data);
      if (launches.length > 1) throw new Error('PRIVATE');
    }
  });
  await wakeWindows(id.toUpperCase(), desktop);
  assert.deepEqual(launches, [{
    parent:41, child:42, ticks:'638765432112345678', uri:'codex://threads/wake/' + id
  }]);
  await assert.rejects(wakeWindows(id, desktop), error => !error.message.includes('PRIVATE'));
  assert.equal(launches.length, 2);
});

test('warm lock worker reopens handles and observes subsequent owner changes', {
  skip:process.platform !== 'win32'
}, async t=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),'warm-lock-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const folder=join(home,'.codex','thread-writer-locks');
  const file=join(folder,id+'.lock');
  await mkdir(folder,{recursive:true});
  const first=await queryWindowsLock(home,id);
  assert.equal(first.owners,null);
  await writeFile(file,'');
  const handle=await open(file,'r+');
  try {
    const next=await queryWindowsLock(home,id);
    assert.equal(next.probe,first.probe);
    assert.ok(next.owners.includes(process.pid));
    assert.ok(next.owners.includes(next.probe));
  } finally { await handle.close(); }
  assert.deepEqual((await queryWindowsLock(home,id)).owners,[first.probe]);
  await link(file,join(folder,'alias'));
  await assert.rejects(queryWindowsLock(home,id));
  await unlink(join(folder,'alias'));
  const recover=await queryWindowsLock(home,id);
  assert.deepEqual(recover.owners,[recover.probe]);
});

test('Windows native lock probe sees its own handle and a foreign opener in an isolated tree', {
  skip:process.platform !== 'win32'
}, async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'relay-lock-'));
  t.after(() => rm(home, {recursive:true, force:true}));
  const folder = join(home, '.codex', 'thread-writer-locks');
  const file = join(folder, id + '.lock');
  const query = () => queryWindowsLock(home, id, home);
  await mkdir(folder, {recursive:true});
  assert.equal((await query()).owners, null);
  await writeFile(file, '');
  const sample = await query();
  assert.deepEqual(sample.owners, [sample.probe]);
  const handle = await open(file, 'r+');
  try {
    const held = await query();
    assert.ok(held.owners.includes(held.probe));
    assert.ok(held.owners.includes(process.pid));
  } finally {
    await handle.close();
  }
  await link(file, join(folder, 'alias'));
  await assert.rejects(query());
  await rm(folder, {recursive:true});
  const target = join(home, 'other');
  await mkdir(target);
  await symlink(target, folder, 'junction');
  try { await assert.rejects(query()); }
  finally { await unlink(folder); }
});
