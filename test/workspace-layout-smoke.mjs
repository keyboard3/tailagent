// Verify the desktop-controlled workspace without taking over a real machine.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { mobileServer } from '../src/http.mjs'

const threads = ['首次连接与故障诊断', '优化手机扫码流程', '整理发布记录', '更新使用指南'].map((title, i) => ({
  id: randomUUID(), title, project: i < 3 ? '/projects/TailAgent' : '/projects/Docs', updatedAt: Date.now() / 1000 - i * 3600,
}))
const turns = [{ id: randomUUID(), status: 'completed', items: [
  { id: randomUUID(), kind: 'user', text: '手机扫码后连不上电脑，先检查什么？' },
  { id: randomUUID(), kind: 'answer', text: '先看手机能否打开连接页，这一步可以区分网络问题和配对问题。\n\n1. **打不开页面**。确认电脑已启动服务，手机和电脑能通过同一网络互相访问。\n2. **页面能打开，但配对失败**。在电脑上刷新二维码，再用手机扫码。\n\n下一步建议检查电脑端的连接状态。' },
] }]
const records = await mkdtemp(join(tmpdir(), 'workspace-layout-'))
const server = mobileServer({
  projects: async () => ({ projects: [] }),
  list: async () => ({ threads, nextCursor: null }),
  history: async () => ({ turns, writable: true, reason: '', nextCursor: null }),
  replies: async () => ({ now: Date.now(), replies: [] }),
}, { records, dist: process.env.WORKSPACE_LAYOUT_SMOKE_DIST })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ channel: 'chrome' })
  const status = { host: 'Mac', mode: 'desktop', generation: randomUUID(), local: true, paired: true, trusted: true }
  for (const [width, height, colorScheme] of [[1200, 760, 'light'], [390, 844, 'dark'], [320, 640, 'light']]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme })
    page.setDefaultTimeout(6000)
    await page.route('**/api/owner/status', route => route.fulfill({ json: status }))
    await page.goto('http://127.0.0.1:' + server.address().port)
    await page.locator('.owner-new').waitFor()
    await page.locator('.thread-button').filter({ hasText: threads[0].title }).first().click()
    await page.locator('.workspace-composer textarea').waitFor()
    await page.locator('.composer-caption .quick-trigger').waitFor()
    assert.equal(await page.locator('.sidebar-footer .quick-trigger').count(), 0)
    assert.equal(await page.locator('.workspace-heading h1').innerText(), threads[0].title)
    assert.match(await page.locator('.workspace-heading .breadcrumb').innerText(), /桌面主控/)
    for (const selector of ['.workspace-heading', '.workspace-composer', '.composer-caption', '.composer button[type=submit]']) {
      const rect = await page.locator(selector).boundingBox()
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= height, selector)
    }
    if (process.env.WORKSPACE_PREVIEW) await page.screenshot({ path: '.tmp/desktop-control-' + width + '.png', animations: 'disabled' })
    await page.close()
  }
  console.log('PASS desktop control heading and composer at 1200, 390 and 320px')
} finally {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  await rm(records, { recursive: true, force: true })
}
