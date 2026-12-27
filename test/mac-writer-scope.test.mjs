import assert from 'node:assert/strict';
import test from 'node:test';
import { normalize } from 'node:path';
import { macWriterScope } from '../src/mac-writer-scope.mjs';

const home = '/Users/example';
const instance = '501:100:1765590000.25';
const app = '/Applications/ChatGPT.app/Contents';
const desktop = app + '/MacOS/ChatGPT';
const helper = app + '/Frameworks/Codex Framework.framework/Versions/159.0/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)';
const server = app + '/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const daemon = home + '/.codex/packages/app-server-daemon/releases/0.177.1-aarch64-apple-darwin/bin/../CodexCLI.app/Contents/MacOS/codex';
const socket = home + '/.codex/app-server-control/app-server-control.sock';
const started = 'Sat Dec 12 23:52:12 2026';
const header = 'Address Type Recv-Q Send-Q Inode Conn Refs Nextref rxbytes txbytes rhiwat shiwat process:pid state options gencnt flags flags1 usecnt rtncnt fltrs Addr';

function row(id, peer, pid, path = '') {
  const options = peer === 0 ? 2 : 0;
  return `${id} stream 0 0 0 ${peer} 0 0 10 20 8192 8192 codex:${pid} 00102 ${options} 1 1 0 2 0 0 ${path}`.trimEnd();
}

function fixture({
  daemonPath = daemon, uid = {}, parent = {}, extra = [], missing = false, badSignature = false,
  record = { pid: 300, processStartTime: started }, changed = false, managed = true, target = socket
} = {}) {
  const processes = { 100: desktop, 101: helper, 200: server, 300: daemonPath };
  const parents = { 100: 1, 101: 100, 200: 101, 300: 1, ...parent };
  const sockets = [header, row('a200', 'b101', 200), row('b101', 'a200', 101)];
  if (!missing) sockets.push(row('a300', 0, 300, target));
  return {
    platform: 'darwin',
    getUser: () => ({ uid: 501, homedir: home }),
    resolvePath: async path => path === socket ? target : normalize(path),
    stat: async () => ({ isFile: () => true, uid: 501, nlink: 1, size: 100 }),
    read: async path => {
      assert.equal(path, home + '/.codex/app-server-daemon/daemon.pid');
      return JSON.stringify(record);
    },
    run: async (file, args) => {
      if (file === '/usr/sbin/netstat') return [...sockets, ...extra].join('\n');
      if (file === '/usr/sbin/lsof') return 'p200\nf0\ntunix\nn->0xb101\nf1\ntunix\nn->0xb101\n';
      if (file === '/usr/bin/codesign') {
        assert.deepEqual(args, [
          '--verify', '--strict', '-R',
          '=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2" and identifier "codex"',
          normalize(daemonPath)
        ]);
        if (badSignature) throw new Error('Invalid signature');
        return '';
      }
      assert.equal(file, '/bin/ps');
      if (args[1] === '-axo') {
        return Object.entries(processes).map(([pid, path]) =>
          `${pid} ${parents[pid]} ${uid[pid] ?? 501} ${started}    ${path}`).join('\n');
      }
      const pid = args[2];
      if (args.at(-1) === 'command=') {
        if (pid === '200') return server + ' app-server --analytics-default-enabled';
        return daemonPath + ' app-server --listen unix://' + socket +
          ' --analytics-default-enabled' + (managed ? ' --managed-daemon' : '');
      }
      const stale = pid === '300' && changed;
      const launch = stale ? started.replace('12 2026', '13 2026') : started;
      return `${uid[pid] ?? 501} ${parents[pid]} ${launch}    ${processes[pid]}`;
    }
  };
}

const scope = options => macWriterScope({ home, instance }, fixture(options));

test('binds both writers to their observed process generations and sockets', async () => {
  const result = await scope();
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    serverPid: 200, daemonPid: 300, serverStart: started, helperPid: 101, helperStart: started,
    peers: ['b101', 'b101'], daemonStart: started, daemonSocket: 'a300'
  });
});

test('rejects another desktop, user, or unverified independent connection', async () => {
  await assert.rejects(macWriterScope({ home, instance: '501:999:1765590000.25' }, fixture()));
  await assert.rejects(macWriterScope({ home, instance: '502:100:1765590000.25' }, fixture()));
  for (const pid of [100, 101, 200]) await assert.rejects(scope({ uid: { [pid]: 502 } }));
  await assert.rejects(scope({ parent: { 200: 100 } }));
  await assert.rejects(scope({ extra: [row('c300', 'd101', 300), row('d101', 'c300', 101, socket)] }));
});

test('accepts the default control symlink only for the same user and a complete socket name', async () => {
  const target = '/private/tmp/codex-daemon-501/' + 'a'.repeat(64);
  assert.equal((await scope({ target })).daemonPid, 300);
  assert.equal((await scope({ target: target.replace('501', '502') })).daemonPid, null);
  assert.equal((await scope({ target: target.slice(0, -1) })).daemonPid, null);
});

test('keeps the independent server but excludes unverified daemon writers', async () => {
  for (const options of [
    { missing: true }, { uid: { 300: 502 } }, { parent: { 300: 101 } },
    { daemonPath: '/opt/codex' }, { badSignature: true }, { managed: false },
    { record: { pid: 301, processStartTime: started } },
    { record: { pid: 300, processStartTime: 'stale' } }, { changed: true },
    { extra: [row('c301', 0, 301, socket)] },
    { extra: [row('c300', 'd101', 300), row('d101', 'c300', 101)] }
  ]) {
    const result = await scope(options);
    assert.equal(result.serverPid, 200);
    assert.equal(result.daemonPid, null, JSON.stringify(options));
  }
});
