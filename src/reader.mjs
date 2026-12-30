import {fetchPublic} from './reader-fetch.mjs'
import {gzip} from 'node:zlib'
import {promisify} from 'node:util'

const compress = promisify(gzip)

let active = 0

export async function serveReader(req, res, url) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (!url || url.length > 4096 || active >= 8) {
    res.writeHead(active >= 8 ? 429 : 400).end()
    return
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  res.once('close', cancel)
  active++
  try {
    const image = req.headers['x-reader-image'] === '1'
    const page = await fetchPublic(url, {image, signal: controller.signal})
    if (image) {
      res.writeHead(200, {'Content-Type': page.type}).end(page.body)
      return
    }
    // Only return JSON. The reader rebuilds a small set of inert elements.
    const charset = /charset\s*=\s*["']?([\w.-]+)/i.exec(page.type)?.[1]
      ?? /<meta\b[^>]*?charset\s*=\s*["']?([\w.-]+)/i.exec(page.body.toString('latin1', 0, 1024))?.[1]
    let decoder
    try { decoder = new TextDecoder(charset) } catch { decoder = new TextDecoder() }
    const json = JSON.stringify({url: page.url, html: decoder.decode(page.body)})
    const gzipAccepted = req.headers['accept-encoding']?.split(',').some(value => value.trim().toLowerCase() === 'gzip')
    const encoded = gzipAccepted && json.length > 1024
    const body = encoded ? await compress(json, {level: 4}) : json
    res.setHeader('Vary', 'Accept-Encoding')
    if (encoded) res.setHeader('Content-Encoding', 'gzip')
    res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'})
    res.end(body)
  } catch {
    if (!res.destroyed && !res.headersSent) res.writeHead(502).end()
  } finally {
    res.off('close', cancel)
    active--
  }
}
