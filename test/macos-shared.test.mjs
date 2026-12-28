import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { manager, server } from '../scripts/macos-shared.mjs';

const mac = { skip: process.platform !== 'darwin' };
function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 'Shared test '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agents = join(home, 'Library/LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const file = label => join(agents, label + '.plist');
  const get = label => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert','json','-o','-',file(label)]));
  return { service: manager(home, join(home, 'project & code'), '/test node/bin/node'), home, get, file, agents };
}

test('macOS shared login jobs preserve absolute paths, support reinstall and clean uninstall', mac, t => {
  const { service, home, get, agents } = sandbox(t);
  service.configure('install', 'example.ts.net:10443');
  service.configure('install');
  assert.equal(readdirSync(agents).length, 3);
  assert.equal(get(server).KeepAlive, true);
  assert.equal(get(server).ProgramArguments.at(-1), 'unix://' + home + '/.codex/app-server-control/app-server-control.sock');
  const web = get('local.tailagent.web');
  assert.equal(web.WorkingDirectory, join(home, 'project & code'));
  assert.equal(web.EnvironmentVariables.MOBILE_TAILNET_HOST, 'example.ts.net:10443');
  assert.equal(web.ProgramArguments.at(-1), '/test node/bin/node');
  assert.equal(get('local.tailagent.shared-health').StartInterval, 60);
  service.configure('uninstall');
  service.configure('uninstall');
  assert.deepEqual(readdirSync(agents), []);
});

for (const label of ['local.mobidesk-relay','local.tailagent.web']) {
  test('restore original login file byte for byte: ' + label, mac, t => {
    const { service, file, get, agents } = sandbox(t);
    const old = JSON.stringify({ Label: label, EnvironmentVariables: { MOBILE_TAILNET_HOST: 'old.ts.net:10443' } });
    writeFileSync(file(label), old);
    service.configure('install');
    assert.equal(get(label).EnvironmentVariables.MOBILE_TAILNET_HOST, 'old.ts.net:10443');
    service.configure('install', 'new.ts.net:10443');
    assert.equal(get(label).EnvironmentVariables.MOBILE_TAILNET_HOST, 'new.ts.net:10443');
    service.configure('uninstall');
    assert.deepEqual(readdirSync(agents), [label + '.plist']);
    assert.equal(readFileSync(file(label),'utf8'), old);
  });
}

test('do not replace foreign jobs or overwrite subsequent manual edits', mac, t => {
  const { service, file, agents } = sandbox(t);
  writeFileSync(file(server), JSON.stringify({ Label: server, ProgramArguments: ['/other'] }));
  assert.throws(() => service.configure('install'), /different Codex/);
  assert.deepEqual(readdirSync(agents), [server + '.plist']);
  rmSync(file(server));
  service.configure('install');
  writeFileSync(file(server), 'changed');
  for (const action of ['install','uninstall']) assert.throws(() => service.configure(action), /Configuration changed/);
  assert.equal(readFileSync(file(server),'utf8'), 'changed');
});
