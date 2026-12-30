import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { fetchPublic } from '../src/reader-fetch.mjs'

const publicV4 = { address: '8.8.8.8', family: 4 }
const publicV6 = { address: '2606:4700::1111', family: 6 }

function fixture(t, responses, lookup = () => [publicV4, publicV6]) {
  const calls = []
  t.mock.method(dns, 'lookup', async (hostname, options) => {
    assert.equal(options.all, true)
    return lookup(hostname)
  })
  for (const transport of [http, https]) {
    t.mock.method(transport, 'get', (url, options, onResponse) => {
      const response = responses.shift()
      assert.ok(response, `unexpected request to ${url}`)
      assert.equal(options.agent, false)
      assert.equal(options.headers['Accept-Encoding'], 'gzip')
      options.lookup(url.hostname, { all: true }, (error, addresses) => {
        assert.ifError(error)
        calls.push({ url: url.href, addresses })
      })
      const { statusCode = 200, headers = { 'content-type': 'text/html' }, chunks = [Buffer.from('<p>Article</p>')] } = response
      const stream = Object.assign(Readable.from(chunks), { statusCode, headers })
      queueMicrotask(() => onResponse(stream))
      return new EventEmitter()
    })
  }
  return calls
}

test('rejects non-web schemes, credentials, alternate ports and non-public IP literals', async t => {
  const calls = fixture(t, [])
  for (const url of ['file:///index.html', 'https://name:pass@example.com', 'http://example.com:8080']) {
    await assert.rejects(fetchPublic(url), /default port without credentials/)
  }
  for (const host of [
    '0.0.0.0', '10.1.2.3', '100.64.1.2', '127.0.0.1', '127.1', '0x7f000001', '169.254.169.254',
    '172.31.2.3', '192.0.0.1', '192.0.2.1', '192.168.1.1', '198.18.1.2', '198.51.100.1',
    '203.0.113.1', '224.0.0.1', '240.0.0.1', '[::1]', '[::ffff:7f00:1]', '[::ffff:8.8.8.8]',
    '[64:ff9b::a00:1]', '[100::1]', '[2001::1]', '[2001:db8::1]', '[2002:7f00:1::1]',
    '[3fff::1]', '[fd00::1]', '[fe80::1]', '[ff02::1]',
  ]) {
    await assert.rejects(fetchPublic(`http://${host}`), /public IP address/, host)
  }
  for (const host of ['localhost.', 'test.local', 'private.internal', 'x.home.arpa']) {
    await assert.rejects(fetchPublic(`https://${host}`), /public hostname/, host)
  }
  assert.deepEqual(calls, [])
})

test('pins all checked address candidates and resolves the redirect separately', async t => {
  const calls = fixture(t, [
    { statusCode: 302, headers: { location: 'https://articles.example.com/path#anchor' } },
    { statusCode: 308, headers: { location: '../page' } },
    { headers: { 'content-type': 'Text/HTML; charset=UTF-8' } },
  ], hostname => hostname === 'www.example.com' ? [publicV4] : [publicV6])
  const page = await fetchPublic('http://www.example.com:80/from#anchor')
  assert.deepEqual(calls, [
    { url: 'http://www.example.com/from', addresses: [publicV4] },
    { url: 'https://articles.example.com/path', addresses: [publicV6] },
    { url: 'https://articles.example.com/page', addresses: [publicV6] },
  ])
  assert.equal(page.url, 'https://articles.example.com/page')
  assert.equal(page.type, 'text/html')
  assert.equal(page.body.toString(), '<p>Article</p>')
})

test('does not connect when a redirected hostname has a private DNS candidate', async t => {
  const calls = fixture(t, [{ statusCode: 302, headers: { location: 'http://other.example.com' } }],
    hostname => hostname === 'www.example.com' ? [publicV4] : [publicV6, { address: '10.0.0.1', family: 4 }])
  await assert.rejects(fetchPublic('https://www.example.com'), /public IP address/)
  assert.equal(calls.length, 1)
})

test('stops a redirect loop after five hops', async t => {
  const responses = Array.from({ length: 6 }, () => ({ statusCode: 302, headers: { location: '/loop' } }))
  const calls = fixture(t, responses)
  await assert.rejects(fetchPublic('https://www.example.com/loop'), /redirected too many times/)
  assert.equal(calls.length, 6)
})

test('enforces type and size limits before returning a body', async t => {
  const calls = fixture(t, [
    { headers: { 'content-type': 'text/plain' } },
    { headers: { 'content-type': 'text/html', 'content-encoding': 'unknown' } },
    { headers: { 'content-type': 'text/html', 'content-length': String(2 * 1024 * 1024 + 1) } },
    { chunks: [Buffer.alloc(2 * 1024 * 1024), Buffer.from('x')] },
    { headers: { 'content-type': 'image/svg+xml' } },
    { headers: { 'content-type': 'image/png' }, chunks: [Buffer.from('<svg>')] },
    { headers: { 'content-type': 'image/gif' }, chunks: [Buffer.from('GIF89a')] },
  ])
  const url = 'https://www.example.com/article'
  await assert.rejects(fetchPublic(url), /media type is unsupported/)
  await assert.rejects(fetchPublic(url), /content encoding is unsupported/)
  await assert.rejects(fetchPublic(url), /body is too large/)
  await assert.rejects(fetchPublic(url), /body is too large/)
  await assert.rejects(fetchPublic(url, { image: true }), /media type is unsupported/)
  await assert.rejects(fetchPublic(url, { image: true }), /does not match its media type/)
  assert.deepEqual(await fetchPublic(url, { image: true }), { url, type: 'image/gif', body: Buffer.from('GIF89a') })
  assert.equal(calls.length, 7)
})

test('decodes gzip and rejects corrupt or oversized output', async t => {
  const url = 'https://www.example.com/page'
  const headers = {'content-type': 'text/html', 'content-encoding': 'gzip'}
  fixture(t, [gzipSync('正文'), Buffer.from('bad'), gzipSync(Buffer.alloc(2 * 1024 ** 2 + 1))]
    .map(chunk => ({headers, chunks: [chunk]})))
  assert.equal((await fetchPublic(url)).body.toString(), '正文')
  await assert.rejects(fetchPublic(url), {code: 'Z_DATA_ERROR'})
  await assert.rejects(fetchPublic(url), {code: 'ERR_BUFFER_TOO_LARGE'})
})

test('aborts while waiting for DNS', async t => {
  const controller = new AbortController()
  const reason = new Error('caller aborted')
  const calls = fixture(t, [], () => new Promise(() => {}))
  const pending = fetchPublic('https://www.example.com', { signal: controller.signal })
  controller.abort(reason)
  await assert.rejects(pending, error => error === reason)
  assert.deepEqual(calls, [])
})

test('fetches a public MDN page', { skip: process.env.TAILAGENT_READER_LIVE !== '1' }, async () => {
  const result = await fetchPublic('https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API')
  assert.equal(result.type, 'text/html')
  assert.equal(new URL(result.url).hostname, 'developer.mozilla.org')
  assert.match(result.body.toString(), /Fetch API/)
})
