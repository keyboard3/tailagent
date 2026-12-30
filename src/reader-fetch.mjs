import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'

const decompress = promisify(gunzip)

const maxRedirects = 5
const timeoutMs = 12_000
const htmlLimit = 2 * 1024 * 1024
const imageLimit = 5 * 1024 * 1024
const htmlTypes = new Set(['text/html', 'application/xhtml+xml'])
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'])
const redirectStatuses = new Set([301, 302, 303, 307, 308])

const nonPublic = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) {
  nonPublic.addSubnet(address, bits, 'ipv4')
}
for (const [address, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
]) {
  nonPublic.addSubnet(address, bits, 'ipv6')
}
const globalUnicast = new BlockList()
globalUnicast.addSubnet('2000::', 3, 'ipv6')

function publicAddress(address) {
  const family = isIP(address)
  if (family === 4) return !nonPublic.check(address, 'ipv4')
  return family === 6 && globalUnicast.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6')
}

function publicUrl(input, base) {
  const url = new URL(input, base)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new Error('Reader requires an HTTP(S) URL on its default port without credentials')
  }
  url.hash = ''
  return url
}

async function resolvePublic(hostname, signal) {
  const host = hostname.replace(/^\[|\]$/g, '')
  const family = isIP(host)
  if (family) {
    if (!publicAddress(host)) throw new Error('Reader requires a public IP address')
    return [{ address: host, family }]
  }

  const domain = host.replace(/\.$/, '')
  if (!domain.includes('.') || /\.(?:localhost|local|internal|test|invalid|example|onion|home\.arpa)$/i.test(domain) || domain === 'home.arpa') {
    throw new Error('Reader requires a public hostname')
  }

  signal.throwIfAborted()
  let onAbort
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const addresses = await Promise.race([dns.lookup(host, { all: true }), aborted])
    if (!addresses.length || addresses.some(({ address, family }) => isIP(address) !== family || !publicAddress(address))) {
      throw new Error('Reader requires a public IP address')
    }
    return addresses
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function requestPage(url, addresses, image, signal) {
  const transport = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const request = transport.get(url, {
      agent: false,
      autoSelectFamily: true,
      lookup(_hostname, options, callback) {
        // Preserve the URL's host and TLS identity while connecting only to checked addresses.
        if (options.all) callback(null, addresses)
        else callback(null, addresses[0].address, addresses[0].family)
      },
      headers: {
        'Accept': image ? 'image/avif,image/webp,image/png,image/jpeg,image/gif' : 'text/html,application/xhtml+xml',
        'Accept-Encoding': 'gzip',
        'User-Agent': 'TailAgent Reader',
      },
      signal,
    }, resolve)
    request.once('error', reject)
  })
}

function matchesImageType(type, body) {
  switch (type) {
    case 'image/jpeg': return body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    case 'image/png': return body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    case 'image/gif': return ['GIF87a', 'GIF89a'].includes(body.toString('latin1', 0, 6))
    case 'image/webp':
      return body.toString('latin1', 0, 4) === 'RIFF' && body.toString('latin1', 8, 12) === 'WEBP'
        && ['VP8 ', 'VP8L', 'VP8X'].includes(body.toString('latin1', 12, 16))
    case 'image/avif': {
      if (body.length < 16 || body.toString('latin1', 4, 8) !== 'ftyp') return false
      const boxLength = body.readUInt32BE(0)
      if (boxLength < 16 || boxLength > body.length || boxLength % 4) return false
      if (['avif', 'avis'].includes(body.toString('latin1', 8, 12))) return true
      for (let offset = 16; offset < boxLength; offset += 4) {
        if (['avif', 'avis'].includes(body.toString('latin1', offset, offset + 4))) return true
      }
      return false
    }
    default: return false
  }
}

async function readPage(response, image) {
  if (response.statusCode < 200 || response.statusCode >= 300 || response.statusCode === 206) {
    throw new Error(`Reader upstream returned HTTP ${response.statusCode}`)
  }
  const type = response.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
  if (!(image ? imageTypes : htmlTypes).has(type)) throw new Error('Reader upstream media type is unsupported')
  const encoding = response.headers['content-encoding']?.trim().toLowerCase()
  if (encoding && encoding !== 'identity' && encoding !== 'gzip') throw new Error('Reader upstream content encoding is unsupported')

  const limit = image ? imageLimit : htmlLimit
  if (Number(response.headers['content-length']) > limit) throw new Error('Reader upstream body is too large')
  const chunks = []
  let length = 0
  for await (const chunk of response) {
    length += chunk.length
    if (length > limit) throw new Error('Reader upstream body is too large')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks, length)
  const body = encoding === 'gzip' ? await decompress(bytes, {maxOutputLength: limit}) : bytes
  if (image && !matchesImageType(type, body)) throw new Error('Reader upstream image does not match its media type')
  return { type, body }
}

export async function fetchPublic(urlString, { image = false, signal } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  let url = publicUrl(urlString)

  for (let redirects = 0; ; redirects++) {
    requestSignal.throwIfAborted()
    const addresses = await resolvePublic(url.hostname, requestSignal)
    const response = await requestPage(url, addresses, image, requestSignal)
    try {
      if (redirectStatuses.has(response.statusCode)) {
        if (redirects >= maxRedirects) throw new Error('Reader upstream redirected too many times')
        if (!response.headers.location) throw new Error('Reader upstream redirect is missing its location')
        url = publicUrl(response.headers.location, url)
        continue
      }
      return { url: url.href, ...await readPage(response, image) }
    } finally {
      response.destroy()
    }
  }
}
