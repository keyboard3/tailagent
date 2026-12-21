import test from 'node:test';
import assert from 'node:assert/strict';
import {runCheck} from '../src/lifecycle.mjs';

function fixture(states) {
  const opens = [];
  const options = {
    socket: '/test/socket', retries: 3, sleep: async () => {},
    probe: async () => ({ok: true}), inspect: async () => ({mode: states.shift()}),
    open: async path => opens.push(path)
  };
  return {opens, check: overrides => runCheck({...options, ...overrides})};
}

test('doctor never launches and a second client observes current state', async () => {
  const f = fixture(['not-running', 'independent', 'shared', 'unknown']);
  for (const state of ['not-running', 'independent', 'shared', 'unknown'])
    assert.equal((await f.check()).state, state);
  assert.deepEqual(f.opens, []);
});
test('ordinary restart and daemon outage never inherit the last shared result', async () => {
  const f = fixture(['shared','independent','unknown']);
  for (const state of ['shared','independent','unknown'])
    assert.equal((await f.check()).state, state);
  assert.equal((await f.check({probe:async()=>({ok:false})})).state,'daemon-unavailable');
  assert.deepEqual(f.opens, []);
});
