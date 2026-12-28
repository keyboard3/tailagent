import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createOwnerHost } from '../src/owner-host.mjs';
import { writersReleased } from '../src/owner-idle.mjs';
import { checkWorker } from '../src/windows-check-worker.mjs';

const thread = '12345678-1234-1234-1234-123456789abc';
const winHome = 'C:\\Users\\Fixture';
const winExecutable = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe';
const winInstance = 'S-1-5-21-1234-5678-9999-1001:1:444:133444555666777888';
const macHome = '/Users/fixture';
const macApp = '/Applications/ChatGPT.app';
const macExecutable = macApp + '/Contents/MacOS/ChatGPT';
const macCodex = macApp + '/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const macInstance = '501:444:1700000000.125';
const macFile = macHome + '/.codex/thread-writer-locks/' + thread + '.lock';
const result = (stdout = '') => ({ stdout, stderr: '' });

test('post-exit scan requires a stable lock directory and distinguishes unowned files from live writers', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'handoff-locks-')));
  t.after(() => rm(home, {recursive:true, force:true}));
  const locks = join(home, '.codex', 'thread-writer-locks');
  await mkdir(locks, {recursive:true});
  await writeFile(join(locks, '.coordination.lock'), '');
  await writeFile(join(locks, thread+'.lock'), '');
  assert.equal(await writersReleased(home, async id => {
    assert.equal(id, thread);
    return [42];
  }), false);
  assert.equal(await writersReleased(home, async () => {
    await writeFile(join(locks, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.lock'), '');
    return [];
  }), false);
  await assert.rejects(writersReleased(home, async () => { throw Error('unknown'); }));
  assert.equal(await writersReleased(home, async () => []), true);
});

function windowsFixture(options = {}) {
  return createOwnerHost({
    platform: 'win32',
    env: { USERPROFILE: winHome, SystemRoot: 'C:\\Windows' },
    getUser: () => ({ homedir: winHome }),
    run: async () => assert.fail('unexpected Windows command'),
    queryLock: async () => assert.fail('unexpected Windows lock query'),
    ...options
  });
}

function macFixture(options = {}) {
  return createOwnerHost({
    platform: 'darwin',
    env: { HOME: macHome },
    getUser: () => ({ homedir: macHome, uid: 501 }),
    resolvePath: async file => file,
    executableAccess: async () => {},
    stat: async file => file === macFile
      ? { isFile: () => true, nlink: 1, dev: 2, ino: 3 }
      : { isDirectory: () => true },
    run: async () => assert.fail('unexpected macOS command'),
    ...options
  });
}

test('Windows detects a verified Store installation when the desktop is closed or open', async () => {
  let running = false;
  const host = windowsFixture({
    run: async (file, args, options) => {
      assert.equal(file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
      assert.equal(options.cwd, 'C:\\Windows\\System32');
      assert.equal(options.windowsHide, true);
      assert.match(Buffer.from(args.at(-1), 'base64').toString('utf16le'), /\[Console\]::In\.ReadToEnd\(\)/);
      const script = options.input;
      assert.match(script, /Get-AppxPackage -Name OpenAI\.Codex/);
      assert.match(script, /\$package\.SignatureKind -ne 'Store'/);
      assert.match(script, /GetOwnerSid/);
        assert.match(script, /\$inspectOnly = \$true/);
        assert.match(script, /-IncludeUserName/);
        assert.match(script, /\$proc\.SessionId -ne \$row\.SessionId/);
        assert.match(script, /\$account\.Translate\(\[Security\.Principal\.SecurityIdentifier\]\)\.Value -eq \$sid/);
      assert.match(script, /Get-VerifiedDesktopInstance/);
      assert.doesNotMatch(script, /-AllUsers|Start-Process/);
      return result(JSON.stringify({ running, executable: winExecutable, instance: running ? winInstance : null }));
    }
  });
  assert.equal(host.platform, 'win32');
  assert.deepEqual(await host.inspect(), { running: false, executable: winExecutable, instance: null });
  running = true;
  assert.deepEqual(await host.inspect(), { running: true, executable: winExecutable, instance: winInstance });
});

test('Windows check worker samples independently and replaces failed or reconfigured children', {
  skip: process.platform !== 'win32'
}, async () => {
  const env = { ...process.env, PSMODULEPATH: 'C:\\untrusted', TAILAGENT_INSPECT_FIXTURE: 'before' };
  const inspect = checkWorker('', `
if ($data.fail) { throw 'Fixture failure' }
@{ pid=$PID; value=$data.value; fixture=$env:TAILAGENT_INSPECT_FIXTURE; modulePath=$env:PSModulePath } | ConvertTo-Json -Compress
`, { desktop: true, env });

  const [first, second] = await Promise.all([inspect({ value: 1 }), inspect({ value: 2 })]);
  assert.equal(first.pid, second.pid);
  assert.deepEqual([first.value, second.value], [1, 2]);
  assert.equal(first.modulePath, win32.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'));
  assert.equal(first.fixture, 'before');

  await assert.rejects(inspect({ fail: true }), /Windows check unavailable/);
  const recovered = await inspect({ value: 3 });
  assert.notEqual(recovered.pid, first.pid);
  assert.equal(recovered.value, 3);

  env.TAILAGENT_INSPECT_FIXTURE = 'after';
  const reconfigured = await inspect({ value: 4 });
  assert.notEqual(reconfigured.pid, recovered.pid);
  assert.equal(reconfigured.fixture, 'after');
});

test('Windows refuses an unverified executable, home or process probe', async () => {
  await assert.rejects(windowsFixture({
    run: async () => result(JSON.stringify({ running: false, executable: 'C:\\Users\\Fixture\\codex.exe', instance: null }))
  }).inspect(), /无法确认 Windows/);
  await assert.rejects(windowsFixture({
    run: async () => { throw new Error('sensitive command details'); }
  }).inspect(), /无法核对 Windows/);
  await assert.rejects(windowsFixture({
    env: { USERPROFILE: winHome, CODEX_HOME: 'C:\\other' }
  }).inspect(), /默认的 Codex 数据目录/);
});

test('Windows refuses mismatched or malformed instance evidence', async () => {
  for (const sample of [{ running: false, instance: winInstance }, { running: true, instance: 'any-pid' }]) {
    await assert.rejects(windowsFixture({
      run: async () => result(JSON.stringify({ ...sample, executable: winExecutable }))
    }).inspect(), /无法确认 Windows/);
  }
  const host = windowsFixture({
    run: async () => result(JSON.stringify({ running: true, instance: null, executable: winExecutable }))
  });
  assert.deepEqual(await host.inspect(), { running: true, executable: winExecutable, instance: null });
  assert.equal((await host.requestQuit(await host.inspect())).requested, false);
});

test('Windows distinguishes a normal quit, a window close, and an unverifiable attempt', async () => {
  let state = 'quit-requested';
  let commands = 0;
  const host = windowsFixture({
    run: async (_, __, { input }) => {
      commands++;
      assert.match(input, /GetOwnerSid/);
      assert.match(input, /\$inspectOnly = \$false/);
      assert.ok(input.includes(Buffer.from(winInstance).toString('base64')));
      assert.ok(input.includes(Buffer.from(winExecutable).toString('base64')));
      return result(state);
    }
  });
  const info = { running: true, executable: winExecutable, instance: winInstance };
  assert.equal((await host.requestQuit(info)).requested, true);
  state = 'window-close-requested';
  const close = await host.requestQuit(info);
  assert.equal(close.requested, true);
  assert.match(close.reason, /关闭 Codex 窗口.*系统托盘/);
  for (const unavailable of ['unverified', 'no-window', 'unexpected']) {
    state = unavailable;
    assert.equal((await host.requestQuit(info)).requested, false);
  }
  assert.equal((await host.requestQuit({ ...info, instance: "malformed'\n" })).requested, false);
  assert.equal((await host.requestQuit({ ...info, executable: winHome + '\\codex.exe' })).requested, false);
  assert.equal(commands, 5);
});

test('Windows excludes only the verified lock probe itself', async () => {
  let evidence = { probe: 21, owners: [14, 21, 33, 14] };
  const host = windowsFixture({
    queryLock: async (home, id) => {
      assert.equal(home, winHome);
      assert.equal(id, thread);
      return evidence;
    }
  });
  assert.deepEqual(await host.owners(thread.toUpperCase()), [14, 33]);
  evidence = { probe: 21, owners: [21] };
  assert.deepEqual(await host.owners(thread), []);
  evidence = { probe: 21, owners: null };
  assert.deepEqual(await host.owners(thread), []);
  evidence = { probe: 21, owners: [14] };
  await assert.rejects(host.owners(thread), /无法确认 Windows 写锁占用/);
  evidence = { owners: null };
  await assert.rejects(host.owners(thread), /无法确认 Windows 写锁探测/);
  await assert.rejects(host.owners('../' + thread), /会话 ID 无效/);
});

test('macOS checks the OpenAI signature and only accepts the expected app for the local UID', async () => {
  let processes = ' 0 1 /sbin/launchd\n 502 222 ' + macExecutable + '\n 501 333 /usr/bin/node\n';
  const verified = [];
  const host = macFixture({
    run: async (file, args) => {
      if (file === '/usr/bin/codesign') {
        const signature = '=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"';
        const requirement = args[4] === macApp
          ? signature + ' and (identifier "com.openai.codex" or identifier "com.openai.chat")'
          : signature;
        assert.deepEqual(args, ['--verify', '--strict', '-R', requirement, args[4]]);
        verified.push(args[4]);
        return result();
      }
      if (file === '/bin/launchctl') {
        assert.deepEqual(args, ['managername']);
        return result('Aqua\n');
      }
      if (file === '/usr/bin/osascript') {
        assert.deepEqual(args.slice(4), ['inspect', '501', '444', macApp, macExecutable, '']);
        return result(macInstance);
      }
      assert.equal(file, '/bin/ps');
      assert.deepEqual(args, ['-ww', '-axo', 'uid=,pid=,comm=']);
      return result(processes);
    }
  });
  assert.equal(host.platform, 'darwin');
  assert.deepEqual(await host.inspect(), { running: false, executable: macCodex, instance: null });
  assert.deepEqual(verified, [macApp, macCodex]);
  processes += ' 501 444 ' + macExecutable + '\n';
  assert.deepEqual(await host.inspect(), { running: true, executable: macCodex, instance: macInstance });
  processes += ' 501 666 ' + macExecutable + '\n';
  assert.deepEqual(await host.inspect(), { running: true, executable: macCodex, instance: null });
  processes += ' 501 555 /tmp/ChatGPT.app/Contents/MacOS/ChatGPT\n';
  await assert.rejects(host.inspect(), /发现其他位置的 ChatGPT/);
});

test('macOS AppKit inspection accepts both official IDs and rejects ambiguous or mismatched instances', async () => {
  const app = {
    bundleIdentifier: 'com.openai.codex',
    processIdentifier: 444,
    terminated: false,
    bundleURL: { path: macApp },
    executableURL: { path: macExecutable },
    launchDate: { timeIntervalSince1970: 1700000000.125 }
  };
  const legacy = { ...app, bundleIdentifier: 'com.openai.chat' };
  let apps = [app];
  const host = macFixture({
    run: async (file, args) => {
      if (file === '/usr/bin/codesign') return result();
      if (file === '/bin/ps') return result(' 501 444 ' + macExecutable + '\n');
      if (file === '/bin/launchctl') return result('Aqua');
      assert.equal(file, '/usr/bin/osascript');
      const query = runInNewContext(args[3] + '\nrun', {
        ObjC: { import: () => {}, unwrap: value => value },
        $: {
          NSFileManager: { defaultManager: {
            attributesOfItemAtPathError: () => ({ objectForKey: () => ({ integerValue: 501 }) })
          } },
          NSWorkspace: { sharedWorkspace: { runningApplications: {
            count: apps.length, objectAtIndex: index => apps[index]
          } } }
        }
      });
      return result(query(args.slice(4)));
    }
  });
  assert.equal((await host.inspect()).instance, macInstance);
  apps = [legacy];
  assert.equal((await host.inspect()).instance, macInstance);
  for (const candidates of [
    [app, legacy],
    [{ ...app, bundleIdentifier: 'com.openai.other' }],
    [{ ...app, processIdentifier: 445 }],
    [{ ...app, bundleURL: { path: '/tmp/ChatGPT.app' } }],
    [{ ...app, executableURL: { path: '/tmp/ChatGPT' } }]
  ]) {
    apps = candidates;
    assert.deepEqual(await host.inspect(), { running: true, executable: macCodex, instance: null });
  }
});

test('macOS requests quit only after rechecking the signed same-session instance', async () => {
  let instance = macInstance;
  let domain = 'Aqua';
  let response = 'quit-requested';
  const operations = [];
  let signatures = 0;
  const host = macFixture({
    run: async (file, args) => {
      if (file === '/usr/bin/codesign') {
        signatures++;
        return result();
      }
      if (file === '/bin/ps') return result(' 501 444 ' + macExecutable + '\n');
      if (file === '/bin/launchctl') return result(domain);
      assert.equal(file, '/usr/bin/osascript');
      const [operation, uid, pid, bundle, executable, expected] = args.slice(4);
      operations.push(operation);
      assert.deepEqual([uid, pid, bundle, executable], ['501', '444', macApp, macExecutable]);
      if (operation === 'inspect') return result(instance);
      assert.equal(operation, 'quit');
      assert.equal(expected, macInstance);
      assert.equal(signatures, 4);
      return result(response);
    }
  });
  const snapshot = await host.inspect();
  assert.equal((await host.requestQuit(snapshot)).requested, true);
  assert.deepEqual(operations, ['inspect', 'inspect', 'quit']);
  response = 'unverified';
  operations.length = 0;
  signatures = 2;
  assert.equal((await host.requestQuit(snapshot)).requested, false);
  assert.deepEqual(operations, ['inspect', 'quit']);
  instance = '501:444:1700000001.125';
  operations.length = 0;
  assert.equal((await host.requestQuit(snapshot)).requested, false);
  assert.deepEqual(operations, ['inspect']);
  domain = 'Background';
  operations.length = 0;
  assert.deepEqual(await host.inspect(), { running: true, executable: macCodex, instance: null });
  assert.equal((await host.requestQuit(snapshot)).requested, false);
  assert.deepEqual(operations, []);
});

test('macOS refuses to use a relocated binary or bad signature', async () => {
  await assert.rejects(macFixture({
    resolvePath: async () => '/tmp/codex'
  }).inspect(), /无法确认 macOS 官方应用路径/);
  await assert.rejects(macFixture({
    run: async () => ({ stdout: '', stderr: 'invalid signature' })
  }).inspect(), /无法确认主机命令/);
});

test('macOS treats all lsof descriptors as potential owners and distinguishes unavailable evidence', async () => {
  let evidence = result('p12\nf11\nf12\np34\nf7\np12\nf3\n');
  const host = macFixture({
    run: async (file, args) => {
      assert.equal(file, '/usr/sbin/lsof');
      assert.deepEqual(args, ['-nP', '-Fpf', '--', macFile]);
      if (evidence instanceof Error) throw evidence;
      return evidence;
    }
  });
  assert.deepEqual(await host.owners(thread), [12, 34]);
  evidence = Object.assign(new Error('no matches'), { code: 1, stdout: '', stderr: '' });
  assert.deepEqual(await host.owners(thread), []);
  evidence = Object.assign(new Error('denied'), { code: 1, stdout: '', stderr: 'permission denied' });
  await assert.rejects(host.owners(thread), /denied/);
  evidence = result('p12\np34\nf7\n');
  await assert.rejects(host.owners(thread), /无法确认 macOS 写锁占用/);
});

test('macOS refuses non-file, redirected or replaced locks and tolerates missing locks', async () => {
  const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
  assert.deepEqual(await macFixture({ stat: async () => { throw missing; } }).owners(thread), []);
  await assert.rejects(macFixture({
    resolvePath: async file => file === macFile ? '/tmp/lock' : file
  }).owners(thread), /写锁路径异常/);
  let inode = 3;
  await assert.rejects(macFixture({
    stat: async file => file === macFile
      ? { isFile: () => true, nlink: 1, dev: 2, ino: inode++ }
      : { isDirectory: () => true },
    run: async () => result('p12\nf11\n')
  }).owners(thread), /写锁发生变化/);
});

test('quit without a verified snapshot stays manual and reopen is only executed on request', async () => {
  const commands = [];
  const windows = windowsFixture({
    run: async (_, __, { input: script }) => {
      commands.push('windows');
      assert.match(script, /Get-AppxPackageManifest/);
      assert.match(script, /shell:AppsFolder\\\$appId/);
      return result('opened\n');
    }
  });
  const mac = macFixture({
    run: async (file, args) => {
      commands.push(file);
      if (file === '/usr/bin/open') assert.deepEqual(args, ['-a', macApp]);
      else assert.equal(file, '/usr/bin/codesign');
      return result();
    }
  });
  for (const host of [windows, mac]) {
    const quit = await host.requestQuit();
    assert.equal(quit.requested, false);
    assert.match(quit.reason, /退出/);
  }
  assert.deepEqual(commands, []);
  await windows.reopen();
  await mac.reopen();
  assert.deepEqual(commands, ['windows', '/usr/bin/codesign', '/usr/bin/codesign', '/usr/bin/open']);
});
