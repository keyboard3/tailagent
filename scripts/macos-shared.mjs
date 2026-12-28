import { execFileSync } from 'node:child_process';
import { accessSync, constants, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { buildRoot } from '../src/install-root.mjs';

import { relayPort } from '../src/relay-port.mjs';

export const server = 'local.tailagent.codex-server';
const web = 'local.tailagent.web', legacy = 'local.mobidesk-relay', health = 'local.tailagent.shared-health';
const labels = [server, web, legacy, health];
const binary = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const launch = (...args) => execFileSync('/bin/launchctl', args, { stdio: ['ignore','ignore','pipe'] });
const convert = (format, input) => execFileSync('/usr/bin/plutil', ['-convert', format, '-o', '-', '--', '-'], { input });
const encode = value => convert('xml1', JSON.stringify(value)).toString('base64');
const decode = data => JSON.parse(convert('json', Buffer.from(data, 'base64')));

function read(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw Error('Expected a regular file: ' + path);
  return readFileSync(path).toString('base64');
}

function replace(path, data) {
  if (data === null) return unlinkSync(path);
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600, flush: true });
  renameSync(temp, path);
}

export function manager(home, root = buildRoot, node = process.execPath) {
  const agents = join(home, 'Library/LaunchAgents');
  const dir = join(home, 'Library/Application Support/TailAgent/shared');
  const manifest = join(dir, 'installation.json');
  const file = label => join(agents, label + '.plist');
  const state = () => {
    const bytes = read(manifest);
    return bytes ? JSON.parse(Buffer.from(bytes, 'base64')) : null;
  };
  function check(saved) {
    if (!saved) throw Error('Shared startup is not installed.');
    for (const label of labels) {
      if (read(file(label)) !== saved.installed[label]) throw Error('Configuration changed, refusing to overwrite ' + file(label));
    }
  }
  function plan(before, host) {
    if (before[web] && before[legacy]) throw Error('Two Relay login agents found. Resolve the duplicate before installing.');
    const relay = before[legacy] ? legacy : web;
    const old = label => {
      if (!before[label]) return {};
      const job = decode(before[label]);
      if (job.Label !== label) throw Error('Unexpected launch agent: ' + label);
      return job;
    };
    const previous = old(relay);
    const socket = join(home, '.codex/app-server-control/tailagent.sock');
    const args = [binary, 'app-server', '--listen', 'unix://' + socket];
    if (before[server] && JSON.stringify(old(server).ProgramArguments) !== JSON.stringify(args))
      throw Error('A different Codex server is configured.');
    if (before[health]) {
      const [shell, script] = old(health).ProgramArguments ?? [];
      const path = script && relative(join(home, 'Library/Application Support/TailAgent'), script);
      if (shell !== '/bin/sh' || !/^shared-[a-z0-9-]+\/health\.sh$/.test(path))
        throw Error('Unrecognized shared health agent.');
    }
    const common = { RunAtLoad: true, LimitLoadToSessionType: 'Aqua', Umask: 0o077, ThrottleInterval: 15 };
    const env = { PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', ...previous.EnvironmentVariables, HOME: home };
    if (process.env.MOBILE_RELAY_PORT !== undefined) env.MOBILE_RELAY_PORT = String(relayPort);
    if (host) env.MOBILE_TAILNET_HOST = host;
    return {
      ...before,
      [server]: encode({ ...common, Label: server, ProgramArguments: args, WorkingDirectory: home,
        KeepAlive: true, StandardErrorPath: join(dir, 'server.err') }),
      [relay]: encode({ ...common, Label: relay, WorkingDirectory: root, EnvironmentVariables: env,
        KeepAlive: { SuccessfulExit: false },
        ProgramArguments: ['/bin/sh', 'scripts/macos-shared-start.sh', node],
        StandardOutPath: join(dir, 'web.log'), StandardErrorPath: join(dir, 'web.err') }),
      [health]: encode({ ...common, Label: health, WorkingDirectory: root, StartInterval: 60,
        EnvironmentVariables: { MOBILE_RELAY_PORT: env.MOBILE_RELAY_PORT ?? String(relayPort) },
        ProgramArguments: [node, 'scripts/macos-shared-ready.mjs', 'health', join(dir, 'health.txt')] })
    };
  }

  // Change login files only. Existing GUI jobs and in-flight turns live until logout.
  function configure(action, host) {
    if (!['install','uninstall'].includes(action)) throw Error('Unknown operation');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    mkdirSync(agents, { recursive: true, mode: 0o700 });
    const lock = join(dir, 'install.lock');
    mkdirSync(lock, { mode: 0o700 });
    try {
      const saved = state();
      if (saved) check(saved);
      if (!saved && action === 'uninstall') return;
      const current = Object.fromEntries(labels.map(label => [label, read(file(label))]));
      const original = saved?.original ?? current;
      const installing = action === 'install';
      const next = installing ? plan(original, host ?? saved?.host) : original;
      // Retain the last known-good configuration even if writing a plist is interrupted.
      const backup = join(dir, 'previous.json');
      replace(backup, Buffer.from(JSON.stringify({ current, saved })).toString('base64'));
      const changed = [];
      try {
        for (const label of labels) {
          if (current[label] === next[label]) continue;
          replace(file(label), next[label]);
          changed.push(label);
        }
        replace(manifest, installing ? Buffer.from(JSON.stringify({ original, installed: next, host: host ?? saved?.host })).toString('base64') : null);
      } catch (err) {
        for (const label of changed.reverse()) replace(file(label), current[label]);
        throw err;
      }
      unlinkSync(backup);
    } finally { rmdirSync(lock); }
  }
  function start() {
    const saved = state();
    check(saved);
    const domain = 'gui/' + process.getuid();
    launch('print', domain);
    for (const label of labels) {
      try { launch('print', domain + '/' + label); } catch (error) {
        if (error.status === 113 || error.status === 3) continue;
        throw error;
      }
      throw Error(label + ' is already loaded. Log out and back in to activate the new configuration.');
    }
    for (const label of labels) if (saved.installed[label]) launch('bootstrap', domain, file(label));
  }
  function port() {
    const saved = state();
    if (!saved || process.env.MOBILE_RELAY_PORT !== undefined) return relayPort;
    check(saved);
    const job = decode(saved.installed[web] || saved.installed[legacy]);
    const value = Number(job.EnvironmentVariables?.MOBILE_RELAY_PORT ?? relayPort);
    if (!Number.isInteger(value) || value < 1 || value > 65535) throw Error('Invalid Relay port');
    return value;
  }
  return { configure, start, port, installed: () => Boolean(state()) };
}

export async function status() {
  try {
    const res = await fetch('http://127.0.0.1:' + manager(homedir()).port() + '/api/shared/status', {
      headers: { 'X-Mobile-Request': '1' }, signal: AbortSignal.timeout(6000), redirect: 'error'
    });
    if (res.ok) return (await res.json()).available === true ? 'shared' : 'desktop-disconnected';
  } catch {}
  return 'relay-unavailable';
}

async function main(action) {
  if (process.platform !== 'darwin' || !process.getuid()) throw Error('Run as the signed-in macOS user without sudo.');
  const service = manager(homedir());
  if (action === 'status') {
    console.log('Managed login configuration:', service.installed(), 'Current connection:', await status());
    return;
  }
  if (action === 'start') {
    service.start();
    console.log('Launch requested. Check npm run shared:status after Desktop opens.');
    return;
  }
  if (action === 'install') {
    accessSync(binary, constants.X_OK);
    accessSync(join(buildRoot, 'dist/index.html'), constants.R_OK);
    await import('ws');
    await import('web-push');
  }
  service.configure(action, process.env.MOBILE_TAILNET_HOST);
  console.log('Login configuration updated. Log out and back in to apply. Running services were left untouched.');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
}
