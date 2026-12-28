import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {mobileServer} from '../src/http.mjs';

const desktopScope = 'd'.repeat(43);
const ownerScope = 'o'.repeat(43);
const generation = 'e0d71ea2-44b9-4942-adf5-554d275b447a';
const input = {action: 'subscribe', subscription: {endpoint: 'mock'}};

async function fixture(t, {windows = true, enabled = true} = {}) {
  const state = {desktopChecks: 0, legacy: [], ownerChecks: [], handled: []};
  const gateway = {
    async scope() {
      state.desktopChecks++;
      return {scope: desktopScope};
    }
  };
  const owner = {
    legacy(req) {
      state.legacy.push(req.method);
      return () => {};
    },
    async pushScope(context) {
      state.ownerChecks.push(context);
      if (context.generation !== generation) {
        throw Object.assign(new Error('owner denied'), {statusCode: 403, publicMessage: 'owner denied'});
      }
      return ownerScope;
    }
  };
  const push = enabled ? {
    publicKey: 'test-key',
    async handle(body, channel) {
      state.handled.push({body, channel});
      return {subscribed: true};
    }
  } : undefined;
  const web = {
    async serveAsset(path) {
      assert.equal(path, '/sw.js');
      return {status: 200, headers: {'Content-Type': 'text/javascript'}, body: '/* service worker */'};
    }
  };
  const server = mobileServer(gateway, {windows, owner, push, web});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = headers => fetch(origin + '/api/push', {headers});
  const post = (headers, requestOrigin = origin) => fetch(origin + '/api/push', {
    method: 'POST',
    headers: {origin: requestOrigin, 'x-mobile-request': '1', 'content-type': 'application/json', ...headers},
    body: JSON.stringify(input)
  });
  const worker = () => fetch(origin + '/sw.js');
  return {state, get, post, worker};
}

test('Windows desktop confirms the live scope on both push methods', async t => {
  const {state, get, post, worker} = await fixture(t);
  const response = await worker();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '/* service worker */');
  assert.equal((await get()).status, 403);
  assert.equal((await post()).status, 403);
  const stale = {'x-mobile-scope': 's'.repeat(43)};
  for (const response of [await get(stale), await post(stale)]) {
    assert.ok([403, 409].includes(response.status));
  }
  assert.deepEqual(state.handled, []);

  state.desktopChecks = 0;
  state.legacy.length = 0;
  const headers = {'x-mobile-scope': desktopScope};
  const key = await get(headers);
  assert.equal(key.status, 200);
  assert.deepEqual(await key.json(), {publicKey: 'test-key'});
  const subscription = await post(headers);
  assert.equal(subscription.status, 200);
  assert.deepEqual(await subscription.json(), {subscribed: true});
  assert.equal(state.desktopChecks, 2);
  assert.deepEqual(state.legacy, ['GET', 'POST']);
  assert.deepEqual(state.handled, [{body: input, channel: {desktopScope}}]);
  assert.deepEqual(state.ownerChecks, []);

  assert.equal((await post(headers, 'https://another.example')).status, 403);
  assert.equal(state.handled.length, 1);
});

test('Web owner push checks the generation and never falls through to desktop authorization', async t => {
  const {state, get, post} = await fixture(t);
  const headers = {'x-owner-generation': generation, 'x-mobile-request': '1'};
  const key = await get(headers);
  assert.equal(key.status, 200);
  assert.deepEqual(await key.json(), {publicKey: 'test-key'});
  const subscription = await post(headers);
  assert.equal(subscription.status, 200);
  assert.deepEqual(await subscription.json(), {subscribed: true});
  assert.equal(state.ownerChecks.length, 2);
  for (const context of state.ownerChecks) {
    assert.equal(context.local, true);
    assert.equal(context.generation, generation);
  }
  assert.deepEqual(state.handled, [{body: input, channel: {ownerScope}}]);

  const stale = {...headers, 'x-owner-generation': '3cb68a92-92bd-4691-9f84-40d89f912442', 'x-mobile-scope': desktopScope};
  assert.equal((await get(stale)).status, 403);
  assert.equal((await post(stale)).status, 403);
  assert.equal((await get({'x-owner-generation': generation})).status, 403);
  assert.equal((await post({...headers, 'x-mobile-request': '0'})).status, 403);
  assert.equal((await post(headers, 'https://another.example')).status, 403);
  assert.deepEqual(state.legacy, []);
  assert.equal(state.desktopChecks, 0);
  assert.equal(state.handled.length, 1);
});

test('Mac desktop push preserves its existing route and same-origin check', async t => {
  const {state, get, post} = await fixture(t, {windows: false});
  assert.equal((await get()).status, 200);
  assert.equal((await post()).status, 200);
  assert.equal((await post(undefined, 'https://another.example')).status, 403);
  assert.deepEqual(state.handled.map(({body}) => body), [input]);
  assert.deepEqual(state.legacy.slice(0, 2), ['GET', 'POST']);
  assert.deepEqual(state.ownerChecks, []);
  assert.equal(state.desktopChecks, 0);
});

test('Windows without a push service keeps notification routes unavailable', async t => {
  const {get, post, worker} = await fixture(t, {enabled: false});
  const headers = {'x-mobile-scope': desktopScope};
  assert.equal((await worker()).status, 403);
  assert.equal((await get(headers)).status, 403);
  assert.equal((await post(headers)).status, 403);
});
