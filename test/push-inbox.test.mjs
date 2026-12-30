import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { generateVAPIDKeys } from 'web-push'
import { createPush } from '../src/push.mjs'

const scope = 'a'.repeat(43), other = 'b'.repeat(43)
const subscription = () => ({
  endpoint: 'https://fcm.googleapis.com/test/' + randomUUID(),
  keys: { auth: randomBytes(16).toString('base64url'), p256dh: generateVAPIDKeys().publicKey }
})
async function until(ready) {
  const timeout = AbortSignal.timeout(30000)
  while (!ready()) { timeout.throwIfAborted(); await wait(25) }
}

async function fixture(t, mode) {
  const tmp = join(import.meta.dirname, '../.tmp')
  await mkdir(tmp, { recursive: true })
  const parent = await mkdtemp(join(tmp, 'inbox-notices-'))
  const state = { scope, polls: 0, requests: [], threads: [], sent: [], codes: [] }
  const owner = { mode, async pushRequests() {
    state.polls++
    return { scope: state.scope, requests: state.requests }
  } }
  const gateway = {
    async scope() { return { scope: state.scope } },
    forScope(current) {
      assert.equal(current, state.scope)
      return {
        async list() { state.polls++; return { scope: current, threads: state.threads } },
        async replies() { throw Error('reply feed unavailable') },
      }
    }
  }
  let service
  state.start = async () => {
    service?.close()
    service = await createPush({ root: join(parent, 'state'), gateway, owner, interval: 15,
      subject: 'mailto:test@example.test', async send(device, payload) {
        state.sent.push({ endpoint: device.endpoint, payload: JSON.parse(payload) })
        return { statusCode: state.codes.shift() ?? 201 }
      } })
    return service
  }
  state.cycles = async () => {
    const initial = state.polls
    await until(() => state.polls >= initial + 3)
  }
  t.after(async () => { service?.close(); await rm(parent, { recursive: true, force: true }) })
  return state
}

test('Web requests are scoped, opaque, deduplicated per request across restart and removed on unsubscribe', async t => {
  const state = await fixture(t, 'phone')
  const device = subscription()
  const service = await state.start()
  await service.handle({ action: 'subscribe', subscription: device }, { ownerScope: scope })
  assert.deepEqual(await service.handle({ action: 'sync', subscription: device }, { ownerScope: other }), { subscribed: false })
  assert.deepEqual(await service.handle({ action: 'sync', subscription: device }, { desktopScope: scope }), { subscribed: false })
  const threadId = randomUUID()
  state.requests = ['waitingApproval','waitingAnswer','waitingApproval'].map(kind =>
    ({ key: randomUUID(), kind, threadId, title: 'private', command: 'hidden' }))
  state.scope = other
  await state.cycles()
  assert.equal(state.sent.length, 0)
  state.scope = scope
  await state.cycles()
  const restarted = await state.start()
  await state.cycles()
  assert.deepEqual(state.sent.map(s => s.payload.kind), state.requests.map(r => r.kind))
  for (const { payload } of state.sent) {
    assert.deepEqual(Object.keys(payload).sort(), ['destination','details','eventId','kind'])
    const original = state.requests[state.sent.findIndex(row => row.payload === payload)]
    assert.equal(payload.destination, [scope,threadId,payload.kind,createHash('sha256').update(original.key).digest('hex')].join('/'))
    assert.ok(!JSON.stringify(payload).includes(original.key))
    assert.deepEqual(payload.details, { title: 'private', text: '' })
    assert.match(payload.eventId, /^[a-f0-9-]{36}$/)
    assert.ok(state.requests.every(r => r.key !== payload.eventId))
  }
  assert.equal(new Set(state.sent.map(s => s.payload.eventId)).size, 3)
  await restarted.handle({ action: 'unsubscribe', subscription: device }, { ownerScope: scope })
  state.requests.push({ key: randomUUID(), kind: 'waitingAnswer' })
  await wait(100)
  assert.equal(state.sent.length, 3)
})

test('desktop waiting intervals survive unknown status and reply feed failures, but reset on confirmed resolution', async t => {
  const state = await fixture(t, 'desktop')
  const service = await state.start()
  const id = randomUUID()
  await service.handle({ action: 'subscribe', subscription: subscription() }, { desktopScope: scope })
  const pending = { id, running: true, attention: 'waitingAnswer' }
  state.threads = [pending, { ...pending, id: randomUUID(), sharedPin: true }]
  await state.cycles()
  state.threads = [{ id, attentionUnknown: true }]
  await state.cycles()
  state.threads = [pending]
  await state.cycles()
  assert.equal(state.sent.length, 1)
  state.threads = [{ id, running: false }]
  await state.cycles()
  state.threads = [{ ...pending, attention: 'waitingBoth' }]
  await state.cycles()
  assert.deepEqual(state.sent.map(s => s.payload.kind), ['waitingAnswer','waitingAnswer','waitingApproval'])
  assert.notEqual(state.sent[0].payload.eventId, state.sent[1].payload.eventId)
})

test('a transient failure reuses the notification tag, and a resolved request is never retried', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const state = await fixture(t, 'phone')
  const service = await state.start()
  await service.handle({ action: 'subscribe', subscription: subscription() }, { ownerScope: scope })
  state.codes = [503, 503]
  state.requests = ['waitingAnswer','waitingApproval'].map(kind => ({ kind, key: randomUUID() }))
  await state.cycles()
  assert.equal(state.sent.length, 2)
  state.requests.pop()
  now += 31000
  await state.cycles()
  assert.equal(state.sent.length, 3)
  assert.deepEqual(state.sent[2].payload, state.sent[0].payload)
})
