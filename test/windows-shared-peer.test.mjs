import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {inspectLocalProcess, inspectLoopbackPeer} from '../src/windows-shared-peer.mjs';

test('Windows peer identity matches the live process and expires on exit', {
  skip: process.platform !== 'win32'
}, async t => {
  const server = createServer();
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const connected = once(server, 'connection');
  const child = spawn(process.execPath, ['-e',
    "require('node:net').connect(Number(process.argv[1]), '127.0.0.1')",
    String(server.address().port)], {windowsHide: true});
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const [socket] = await connected;
  t.after(() => socket.destroy());
  const identity = await inspectLocalProcess(child.pid);
  assert.equal(identity.pid, child.pid);
  assert.equal(identity.executable.toLowerCase(), process.execPath.toLowerCase());
  assert.deepEqual(await inspectLoopbackPeer(socket), identity);
  assert.deepEqual(await inspectLocalProcess(child.pid), identity);
  const exited = once(child, 'exit');
  socket.end();
  await exited;
  await assert.rejects(inspectLoopbackPeer(socket));
  await assert.rejects(inspectLocalProcess(child.pid));
});
