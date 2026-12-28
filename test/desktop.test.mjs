import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectDesktop } from '../src/desktop.mjs';

const desktop = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
const helper = '/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/159.0/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)';
const bundledCodex = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const spot = '/Applications/ChatGPT.app/Contents/Resources/Spot.app/Contents/MacOS/Spot';
const socketPath = '/private/tmp/Shared Test.sock';
const header = 'Address Type Recv-Q Send-Q Inode Conn Refs Nextref rxbytes txbytes rhiwat shiwat process:pid state options gencnt flags flags1 usecnt rtncnt fltrs Addr';

function row(id, peer, pid, path = '', listening = false, name = 'codex') {
  return id + ' stream 0 0 ' + (listening ? 'a099' : '0') + ' ' + peer +
    ' 0 0 10 20 8192 8192 ' + name + ':' + pid + ' 00102 ' +
    (listening ? '00000002' : '00000000') + ' 000001 00000001 00000000 2 0 000000' + (path ? ' ' + path : '');
}

function fixture({
  desktopPid = 100,
  helperPid = 101,
  daemonPid = 300,
  helperPath = helper,
  peerPid = helperPid,
  peerConnection = 'b310',
  daemonExecutable = '/opt/codex/bin/codex',
  daemonCommand = daemonExecutable + ' app-server --managed-daemon',
  running = true,
  independent = false,
  stdioOutput,
  socketRows
} = {}) {
  const processes = [
    daemonPid + ' 1 ' + daemonExecutable,
    helperPid + ' ' + desktopPid + ' ' + helperPath,
    ...(running ? [desktopPid + ' 1 ' + desktop] : []),
    ...(independent ? ['450 ' + helperPid + ' ' + bundledCodex] : [])
  ];
  const rows = socketRows ?? [
    row('a300', '0', daemonPid, socketPath, true),
    row('b310', 'c110', daemonPid, socketPath),
    row('c110', peerConnection, peerPid, '', false, 'Codex (Aperitif)')
  ];
  if (independent) rows.push(row('b450', 'c450', 450), row('c450', 'b450', helperPid));
  return {
    platform: 'darwin',
    run: async (file, args) => {
      if (file.endsWith('/netstat')) return [header, ...rows].join('\n');
      if (file.endsWith('/lsof')) return stdioOutput ?? 'p450\nf0\ntunix\nn->0xc450\nf1\ntunix\nn->0xc450\n';
      if (args[1] === '-axo') return processes.join('\n');
      if (args[2] === '450') return bundledCodex + ' -c features.code_mode_host=true app-server --analytics-default-enabled';
      assert.equal(args[2], String(daemonPid));
      return daemonCommand;
    },
    resolvePath: async (path) => path.replace(/^\/tmp\//, '/private/tmp/')
  };
}

const check = async (expected, options) => {
  const result = await inspectDesktop('/tmp/Shared Test.sock', fixture(options));
  assert.equal(result.mode, expected, result.reason);
  assert(result.reason.length > 0);
};

test('identifies a reciprocal connection to the selected shared app-server across PID changes', async () => {
  await check('shared');
  await check('shared', { desktopPid: 4901, helperPid: 4910, daemonPid: 3800 });
});

test('rejects a root process, Spot and a helper from a different app', async () => {
  await check('unknown', { peerPid: 100 });
  await check('unknown', { helperPath: spot });
  await check('unknown', { helperPath: helper.replace('/ChatGPT.app/', '/Other.app/') });
});

test('requires the listener, a reciprocal peer, and an app-server process', async () => {
  await check('unknown', { peerConnection: 'b311' });
  await check('unknown', { daemonExecutable: '/opt/local/bin/node' });
  await check('unknown', { daemonCommand: '/opt/codex/bin/codex --version' });
  await check('unknown', { socketRows: [row('a300', '0', 300, socketPath, true)] });
  await check('unknown', { socketRows: [
    row('a300', '0', 301, socketPath, true),
    row('b310', 'c110', 300, socketPath),
    row('c110', 'b310', 101)
  ] });
});

test('identifies independent app-server from stdio peers and official process ownership', async () => {
  await check('independent', { independent: true, socketRows: [] });
  await check('unknown', { independent: true, socketRows: [], helperPath: spot });
  await check('unknown', { independent: true, socketRows: [], stdioOutput: 'p450\nf0\ntunix\nn->0xc450\n' });
  await check('unknown', { independent: true });
});

test('reports absent Desktop and returns unknown on unavailable diagnostics', async () => {
  await check('not-running', { running: false });
  const unsupported = await inspectDesktop(socketPath, { platform: 'linux' });
  assert.equal(unsupported.mode, 'unknown');
  const unavailable = await inspectDesktop(socketPath, { ...fixture(), run: async () => { throw new Error('unavailable'); } });
  assert.equal(unavailable.mode, 'unknown');
});

test('ignores unreadable listeners outside the daemon before resolving paths', async () => {
  const env = fixture();
  const run = env.run, resolvePath = env.resolvePath;
  env.run = async (file, args) => {
    const result = await run(file, args);
    return file.endsWith('/netstat') ? result + '\n' + row('aaa1', '0', 1, '/restricted', true) : result;
  };
  env.resolvePath = path => {
    if (path === '/restricted') throw Object.assign(new Error(), {code:'EACCES'});
    return resolvePath(path);
  };
  assert.equal((await inspectDesktop(socketPath,env)).mode,'shared');
});

test('only the bundled shared server supplies a trusted writer PID', async () => {
  const inspect = options => inspectDesktop('/tmp/Shared Test.sock', fixture(options));
  assert.equal((await inspect({ daemonExecutable: bundledCodex })).serverPid, 300);
  assert.equal((await inspect({})).serverPid, undefined);
});

test('managed service requires the unique official listener, not merely a matching path', async () => {
  const { verifyManagedListener } = await import('../src/desktop.mjs');
  const rows = [header, row('a100', '0', 300, socketPath, true), row('a102','0',100,'/system/private',true)];
  const options = {
    resolvePath: async path => {
      assert.equal(path, socketPath);
      return path;
    },
    run: async (file, args) => file.endsWith('netstat') ? rows.join('\n')
      : args.includes('-p') ? bundledCodex + ' app-server --listen unix://' + socketPath
      : '300 1 ' + bundledCodex
  };
  assert.equal(await verifyManagedListener(socketPath, 300, options), true);
  assert.equal(await verifyManagedListener(socketPath, 301, options), false);
  rows.push(row('a101', '0', 301, socketPath, true));
  assert.equal(await verifyManagedListener(socketPath, 300, options), false);
});
