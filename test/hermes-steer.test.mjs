import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { createPlatforms as main } from '../src/platforms.mjs'
import { createPlatforms as companion } from '../platform-companion/src/platforms.mjs'
import { createRoutes } from '../src/http-routes.mjs'
import { createCompanion } from '../platform-companion/src/server.mjs'

const url = '/platforms/hermes'
const direct = { authorize: async () => {} }
const key = 'internal-admission'
const token = 'ticket-1'

test('HTTP routes accept direct Hermes session posts and never cache or echo the payload', async () => {
  const host = 'device.owner.ts.net:10444'
  const data = { action: 'steer', epoch: 'epoch', runId: 'run', steerId: token, text: 'private text' }
  const path = url + '/' + 'a'.repeat(43)
  const identify = async () => ({ key: 'owner' })
  const platforms = { request: async (route, body) => {
    assert.equal(route, path)
    assert.deepEqual(body, data)
    return { steerStatus: 'accepted' }
  } }
  const mainRoute = createRoutes({ tailnetHost: host, identify, owner: platforms })
  const { server } = createCompanion({ host, identify, platforms, assets: async () => {} })
  for (const [route, prefix] of [[mainRoute, '/api/owner'], [server.listeners('request')[0], '/api']]) {
    const headers = { host, origin: 'https://' + host, 'content-type': 'application/json', 'x-mobile-request': '1' }
    const req = { method: 'POST', url: prefix + path, headers, headersDistinct: { host: [host] },
      socket: { localPort: 10444 }, async *iterator() { yield Buffer.from(JSON.stringify(data)) } }
    const response = { setHeader(name, value) { this[name] = value }, writeHead(code) { this.status = code },
      end(body) { this.body = body } }
    await route(req, response)
    assert.equal(response.status, 200)
    assert.equal(response['Cache-Control'], 'no-store')
    assert.deepEqual(JSON.parse(response.body), { steerStatus: 'accepted' })
    if (prefix === '/api') {
      for (const other of ['/platforms/deepseek/' + 'a'.repeat(43), '/file-preview', url, path + '/1']) {
        await route({ ...req, url: prefix + other }, response)
        assert.equal(response.status, 403)
      }
    }
  }
})

for (const [name, createPlatforms] of Object.entries({ main, companion })) {
  async function setup(t, { channel, desktop = true } = {}) {
    const workspace = await mkdtemp(join(import.meta.dirname, '../.tmp/steer-'))
    const calls = []
    const state = { sessionId: 'view', canonicalSessionId: 'canonical', revision: 1,
      messages: [], running: false, owned: false, waiting: false, unconfirmed: false }
    let emit
    const bridge = {
      outcome: async () => ({ steerStatus: 'accepted', private: key, steerId: token }),
      start: async () => ({ protocolVersion: 1 }),
      close: async () => {},
      async request(method, params) {
        calls.push({ method, params })
        if (method === 'catalog') return { rows: [{ sessionId: 'view', channel }, { sessionId: 'other' }] }
        if (method === 'steer') return bridge.outcome()
        if (method === 'send') Object.assign(state, { revision: 2, submittedAdmission: key,
          admission: key, running: true, owned: true, steerId: token })
        if (method === 'cancel') return { ...state, cancelAccepted: true }
        if (method === 'read' && params.revision === state.revision) return { unchanged: true }
        return { ...state }
      }
    }
    const api = createPlatforms({ workspace, discover: async () => ({ hermes: desktop ? { desktop: {} } : {} }),
      makeClient: ({ onEvent }) => { emit = onEvent; return bridge } })
    const request = (path, data, access = direct) => api.request(path, data, 'owner', undefined, access)
    const { epoch, rows } = await request(url, { action: 'connect' })
    const path = url + '/' + rows[0]?.id
    const call = (data, access) => request(path, data, access)
    t.after(async () => {
      if (api.busy()) {
        Object.assign(state, { running: false, owned: false, admission: undefined, revision: 99 })
        await call()
      }
      await api.close()
      await rm(workspace, { recursive: true, force: true })
    })
    const action = { action: 'steer', epoch, runId: 'missing', steerId: token, text: '补充说明' }
    if (desktop) {
      const open = await call({ action: 'open', epoch })
      assert.equal(open.steerId, undefined)
      if (!channel) {
        const sent = await call({ action: 'send', epoch, revision: 1, text: '原任务' })
        assert.equal(sent.steerId, token)
        assert.ok(!JSON.stringify(sent).includes(key))
        action.runId = sent.runId
      }
    }
    return { action, bridge, calls, state, request, path, call, emit, epoch, rows,
      steers: () => calls.filter(call => call.method === 'steer') }
  }

  test(name + ' steer checks the live ticket and preserves the original stop and unread tracking', async t => {
    const { action, call, path, request, state, steers, epoch, calls } = await setup(t)
    assert.deepEqual(await call(action), { steerStatus: 'accepted' })
    assert.deepEqual(steers(), [{ method: 'steer', params: { sid: 'view', expected: key,
      steerId: token, text: action.text } }])
    assert.deepEqual(await call(action), { steerStatus: 'stale' })
    assert.equal((await request(path + '/2')).steerId, undefined)
    assert.equal(calls.at(-1).params.revision, undefined)
    state.steerId = 'ticket-2'
    state.revision++
    const fresh = await call()
    assert.equal(fresh.steerId, state.steerId)
    assert.equal(fresh.runId, action.runId)
    const cancelled = await call({ action: 'cancel', epoch, runId: action.runId })
    assert.equal(calls.at(-1).params.expected, key)
    assert.equal(cancelled.steerId, undefined)
    assert.deepEqual(await call({ ...action, steerId: state.steerId }), { steerStatus: 'stale' })
    Object.assign(state, { running: false, owned: false, admission: undefined, revision: 4,
      completedAdmission: key, messages: [{ role: 'answer', text: '回复' }] })
    assert.ok((await call()).unreadReply)
    assert.equal(steers().length, 1)
  })

  test(name + ' blocks invalid payloads, indirect access and stale bindings before dispatch', async t => {
    const { action, call, request, path, steers, rows, epoch } = await setup(t)
    for (const invalid of [{ text: ' ' }, { text: 'a'.repeat(16385) }, { text: 'a\0' },
      { text: '\udabc' }, { text: '\udfff' }, { text: null }, { expected: key }, { files: [] },
      { steerId: 'a'.repeat(129) }, { runId: null }, { epoch: undefined }]) {
      await assert.rejects(call({ ...action, ...invalid }), { statusCode: 400 })
    }
    await assert.rejects(request(path + '/2', action), { statusCode: 400 })
    await assert.rejects(request(url, action), { statusCode: 400 })
    for (const access of [{}, { ...direct, proxy: true }]) {
      await assert.rejects(call(action, access), { statusCode: 403 })
      assert.equal((await call({ action: 'open', epoch }, access)).steerId, undefined)
    }
    assert.equal((await request(url + '/activity')).rows[0].steerId, undefined)
    await call({ action: 'open', epoch })
    for (const wrong of [{ epoch: 'other' }, { runId: 'other' }, { steerId: 'other' }])
      assert.deepEqual(await call({ ...action, ...wrong }), { steerStatus: 'stale' })
    assert.deepEqual(await request(url + '/' + rows[1].id, action), { steerStatus: 'stale' })
    assert.equal(steers().length, 0)
  })

  test(name + ' denies channel and ACP steering even with a forged ticket', async t => {
    const channel = await setup(t, { channel: '飞书' })
    Object.assign(channel.state, { running: true, owned: true, admission: key, steerId: token })
    assert.equal((await channel.call({ action: 'open', epoch: channel.epoch })).steerId, undefined)
    await assert.rejects(channel.call(channel.action), { statusCode: 403 })
    const acp = await setup(t, { desktop: false })
    await assert.rejects(acp.request(url + '/' + 'a'.repeat(43), acp.action), { statusCode: 403 })
    assert.equal(channel.steers().length + acp.steers().length, 0)
  })

  test(name + ' rechecks authorization and rejects a changed target or a new wait', async t => {
    const { action, call, state, steers, emit, epoch } = await setup(t)
    let checks = 0
    await assert.rejects(call(action, { authorize: async () => {
      if (++checks === 2) throw Object.assign(new Error('denied'), { statusCode: 403, publicMessage: 'denied' })
    } }), { statusCode: 403 })
    for (const change of [{ admission: 'other' }, { canonicalSessionId: 'other' }, { waiting: true },
      { unconfirmed: true }, { running: false }, { owned: false }, { steerId: undefined }]) {
      const previous = { ...state }
      Object.assign(state, change)
      assert.deepEqual(await call(action), { steerStatus: 'stale' })
      Object.assign(state, previous)
      await call({ action: 'open', epoch })
    }
    checks = 0
    assert.deepEqual(await call(action, { authorize: async () => {
      if (++checks === 2) emit('session/activity', { sessionId: 'view', revision: 3, running: true, waiting: true })
    } }), { steerStatus: 'stale' })
    assert.equal(steers().length, 0)
  })

  test(name + ' lost receipt locks only the original admission and forces a full read', async t => {
    const { action, bridge, call, state, steers, epoch, request, path } = await setup(t)
    const pending = Promise.withResolvers()
    const dispatched = Promise.withResolvers()
    bridge.outcome = () => { dispatched.resolve(); return pending.promise }
    const first = call(action)
    await dispatched.promise
    assert.deepEqual(await call(action), { steerStatus: 'unknown' })
    assert.deepEqual(await call({ ...action, steerId: 'other' }), { steerStatus: 'busy' })
    await assert.rejects(call({ action: 'cancel', epoch, runId: action.runId }))
    pending.reject(new Error('secret ' + key))
    assert.deepEqual(await first, { steerStatus: 'unknown' })
    state.steerId = 'ticket-2'
    assert.equal((await request(path + '/2')).steerId, undefined)
    const reopened = await call({ action: 'open', epoch })
    assert.equal(reopened.steerId, undefined)
    assert.equal(reopened.runId, action.runId)
    assert.deepEqual(await call(action), { steerStatus: 'unknown' })
    assert.equal(steers().length, 1)
    Object.assign(state, { admission: 'new', revision: 3, steerId: 'ticket-3' })
    const next = await call()
    assert.equal(next.steerId, state.steerId)
    assert.notEqual(next.runId, action.runId)
  })

  test(name + ' distinguishes proven refusals from malformed receipts and blocks replay', async t => {
    const { action, bridge, call, state, steers } = await setup(t)
    for (const status of ['rejected', 'busy', 'stale', 'rejected', 'voice_stopped', 'unknown']) {
      if (steers().length === 3) bridge.outcome = async () => { throw Object.assign(new Error(key), { dispatched: false }) }
      else bridge.outcome = async () => ({ steerStatus: status === 'unknown' ? 'ok' : status, text: action.text })
      assert.deepEqual(await call(action), { steerStatus: status })
      assert.equal((await call()).steerId, undefined)
      if (status === 'unknown') break
      assert.deepEqual(await call(action), { steerStatus: 'stale' })
      state.steerId = 'ticket-' + ++state.revision
      action.steerId = (await call()).steerId
    }
    assert.equal(steers().length, 6)
  })
}
