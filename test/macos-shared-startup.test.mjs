import test from 'node:test';
import assert from 'node:assert/strict';
import { claimLogin, createMacSharedStartup } from '../src/mac-shared-startup.mjs';

function fixture(mode = 'independent') {
  const actions = [];
  const info = { running: true, instance: 'one' };
  const options = {
    record: async () => {}, managed: true, attempts: 3, wait: async () => {}, claim: async () => true,
    ready: async () => 12, pid: async () => 12,
    inspect: async () => ({ mode, serverPid: mode === 'shared' ? 12 : 11 }),
    host: {
      inspect: async () => ({ ...info, running: mode !== 'not-running' }),
      writersReleased: async () => true,
      requestQuit: async () => {
        actions.push('quit');
        mode = 'not-running';
        return { requested: true };
      }
    },
    open: async () => { actions.push('open'); mode = 'shared'; },
    idle: async () => ({ idle: true, macEvidence: { holders: [[1]], scope: { serverPid: 11 } }, witnesses: [] }),
    recheck: async () => true
  };
  return { options, actions, info, change: value => { mode = value; } };
}

test('unset GUI variable can return exit 1, but diagnostic errors block startup', async () => {
  let value;
  const command = async (_, action, key, next) => {
    if (action === 'managername') return 'Aqua';
    if (action === 'setenv') value = next;
    if (!value) throw Object.assign(Error(), { code: 1, stderr: '', stdout: '' });
    return value;
  };
  assert.equal(await claimLogin(command), true);
  assert.equal(await claimLogin(command), false);
  await assert.rejects(claimLogin(async (_, action) => {
    if (action === 'managername') return 'Aqua';
    throw Object.assign(Error(), { code: 1, stderr: 'denied' });
  }));
});

test('shared login and subsequent Relay restart never quit or open Desktop', async () => {
  const { options, actions, change } = fixture('shared');
  let first = true;
  options.claim = async () => { const claimed = first; first = false; return claimed; };
  const startup = createMacSharedStartup(options);
  await startup.start();
  assert.equal(startup.status().phase, 'ready');
  change('independent');
  const restarted = createMacSharedStartup(options);
  await restarted.start();
  assert.equal(restarted.status().phase, 'failed');
  assert.deepEqual(actions, []);
});

test('unmanaged startup only checks the shared connection', async () => {
  const { options, actions } = fixture('shared');
  const startup = createMacSharedStartup({ ...options, managed: false });
  await startup.start();
  assert.equal(await startup.available(), true);
  assert.equal(startup.status(), undefined);
  assert.deepEqual(actions, []);
});

test('wait for every task including new arrivals, then repeat idle check on changed evidence', async () => {
  const { options, actions } = fixture();
  const original = options.idle;
  const tasks = [['A', 'B'], ['B'], ['B', 'C'], ['C']];
  options.idle = async () => tasks.length
    ? { idle: false, reason: '忙碌', blockers: tasks.shift().map(title => ({ title })) }
    : original();
  let checks = 0;
  options.recheck = async () => ++checks > 1;
  const seen = [];
  const waiting = createMacSharedStartup({ ...options, wait: async () => {
    assert.deepEqual(actions, []);
    seen.push(waiting.status().blockers?.map(row => row.title));
  } });
  const job = waiting.start();
  assert.equal(waiting.start(), job);
  await job;
  assert.deepEqual(seen, [['A', 'B'], ['B'], ['B', 'C'], ['C'], undefined]);
  assert.equal(waiting.status().phase, 'ready');
  assert.deepEqual(actions, ['quit', 'open']);
});

test('absent desktop opens once and is not relaunched after a later exit', async () => {
  const { options, actions, change } = fixture('not-running');
  const startup = createMacSharedStartup(options);
  await startup.start();
  change('not-running');
  assert.equal(await startup.available(), false);
  await startup.start();
  assert.deepEqual(actions, ['open']);
});

for (const [scenario, setup, expected] of [
  ['unavailable service', ({ options }) => { options.ready = async () => { throw Error(); }; }, []],
  ['unknown identity', ({ info }) => { info.instance = null; }, []],
  ['quit refused', ({ options, actions }) => {
    options.host.requestQuit = async () => { actions.push('quit'); return { requested: false }; };
  }, ['quit']],
  ['locked', ({ options }) => { options.host.writersReleased = async () => false; }, ['quit']],
  ['wrong PID', ({ options }) => { options.pid = async () => 88; }, ['quit', 'open']]
]) {
  test(scenario + ' stops with diagnostics and no repeated actions', async () => {
    const context = fixture();
    setup(context);
    const startup = createMacSharedStartup(context.options);
    await startup.start();
    assert.equal(startup.status().phase, 'failed');
    assert.deepEqual(context.actions, expected);
  });
}

test('a final activity change retries before sending a single quit', async () => {
  const { options, actions } = fixture();
  const quit = options.host.requestQuit;
  let first = true;
  options.host.requestQuit = async () => {
    if (!first) return quit();
    first = false;
    return { requested: false, changed: true };
  };
  const startup = createMacSharedStartup(options);
  await startup.start();
  assert.deepEqual(actions, ['quit', 'open']);
});

test('only a recorded quit permits reopening after a Relay crash', async () => {
  for (const claim of [false, 'quit:501:100:123']) {
    const { options, actions } = fixture('not-running');
    options.claim = async () => claim;
    const startup = createMacSharedStartup(options);
    await startup.start();
    assert.deepEqual(actions, claim ? ['open'] : []);
  }
});
