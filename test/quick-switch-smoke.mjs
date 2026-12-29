// Run after npm run build.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const origin = 'https://relay.invalid'
const dist = process.env.QUICK_SWITCH_SMOKE_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
const asset = createWebAssets({ dist, windows: true })
const status = { mode: 'phone', host: 'Mac', generation: randomUUID(), scope: 'm'.repeat(43),
  paired: true, trusted: true, workspace: true, platforms: true, platformOverview: true, activityRevision: 1 }
const platformScope = 'e'.repeat(43)
const [restored, first, second, last, pending] = ['自动恢复', '先打开', '后打开', '当前会话', '待批准'].map(title =>
  ({ id: randomUUID(), title, project: '', updatedAt: 1 }))
pending.attention = 'waitingApproval'
pending.updatedAt = 2
const deepseek = { id: randomUUID(), title: '从未访问的 DeepSeek 会话', project: '', updatedAt: 999 }
const threads = [restored, first, second, last, pending]

const browser = await chromium.launch({ channel: 'msedge' })
const errors = []
try {
  const page = await browser.newPage({ ...devices['Pixel 7'], deviceScaleFactor: 1, serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error))
  await page.addInitScript(({ key, id }) => localStorage.setItem(key, id), {
    key: ['tailagent', 'phone', status.host, status.scope, 'selected', ''].map(encodeURIComponent).join(':'),
    id: restored.id
  })
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (!path.startsWith('/api/')) return route.fulfill(await asset(path))
    if (path.endsWith('/live')) return route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
    const data = {
      '/api/owner/status': status,
      '/api/owner/platforms': { scope: platformScope, installed: ['deepseek'] },
      '/api/owner/platforms/hermes': { scope: platformScope, rows: [] },
      '/api/owner/platforms/deepseek': { scope: platformScope, rows: [deepseek] },
      '/api/owner/threads': { threads, activityRevision: status.activityRevision },
      '/api/owner/models': { models: [] },
      '/api/owner/account': { limits: [] }
    }[path]
    const detail = threads.find(row => path === '/api/owner/threads/' + row.id)
    if (detail) return route.fulfill({ json: { turns: [], requests: [], settings: {}, activeId: null } })
    return data ? route.fulfill({ json: data }) : route.fulfill({ status: 404, json: {} })
  })
  const quick = page.getByRole('button', { name: '快速切换会话', exact: true })
  const panel = page.locator('.quick-panel[open]')
  const row = title => panel.locator('.quick-row').filter({ hasText: title })
  const close = () => panel.getByRole('button', { name: '关闭常用会话' }).click()
  const all = () => panel.getByRole('button', { name: '全部会话' }).click()
  const names = () => panel.locator('.quick-name').evaluateAll(nodes => nodes.map(node => node.firstChild.textContent.trim()))
  async function select(thread) {
    await quick.click()
    await all()
    await row(thread.title).click()
    await page.getByRole('heading', { name: thread.title, exact: true }).waitFor()
  }
  await page.goto(origin)
  await page.getByRole('heading', { name: restored.title, exact: true }).waitFor()
  await quick.click()
  await row(pending.title).waitFor()
  assert.deepEqual(await names(), [pending.title])
  await all()
  await panel.getByRole('searchbox').fill('DeepSeek')
  await row(deepseek.title).waitFor()
  await close()
  for (const thread of [first, second, last]) await select(thread)

  first.updatedAt = 9999
  first.running = true
  ++status.activityRevision
  await quick.click()
  await row(first.title).getByText('运行中', { exact: true }).waitFor()
  assert.deepEqual(await names(), [pending.title, second.title, first.title])
  await close()
  const saved = await page.evaluate(scope => {
    const key = 'tailagent:opened:codex:' + scope
    const rows = JSON.parse(localStorage.getItem(key))
    const age = 60 * 60 * 1000
    localStorage.setItem(key, JSON.stringify(rows.map(row => ({ ...row, at: row.at - age }))))
    sessionStorage.removeItem(key)
    return rows
  }, status.scope)
  assert.deepEqual(saved.map(row => row.id), [last.id, second.id, first.id])
  assert.ok(saved.every(row => Object.keys(row).sort().join(',') === 'at,id'))
  await page.reload()
  await page.getByRole('heading', { name: restored.title, exact: true }).waitFor()
  await quick.click()
  await row(pending.title).waitFor()
  assert.deepEqual(await names(), [pending.title, last.title, second.title, first.title])
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
