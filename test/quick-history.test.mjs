import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const compile = async path => ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
const platform = moduleUrl(await compile('../web/src/platform.ts'))
const history = (await compile('../web/src/recent.ts')).replace("'./platform'", JSON.stringify(platform))
const storage = () => {
  const values = new Map()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
}

test('history follows explicit arrivals and separates the active device from other devices', async t => {
  t.mock.method(Date, 'now', () => now)
  let now = 1_800_000_000_000
  const globals = { document: { documentElement: { hasAttribute: () => false } },
    location: new URL('http://localhost/'), sessionStorage: storage(), localStorage: storage() }
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => { for (const key of Object.keys(globals)) delete globalThis[key] })
  const { activate, aimThread, acrossDevices, changeDevice, forgetDevice, takeVisitTarget, visit } =
    await import(moduleUrl(history))

  aimThread('codex', 'local', 'automatic')
  assert.equal(activate('codex', 'local'), 'automatic')
  assert.equal(takeVisitTarget('codex', 'local', 'automatic'), false)
  assert.deepEqual(acrossDevices('codex'), [])

  visit('codex', 'older', 'Local title')
  ++now
  changeDevice('peer', 'Peer')
  aimThread('deepseek', 'peer:external', 'newer', undefined, true)
  assert.equal(activate('deepseek', 'peer:external'), 'newer')
  assert.equal(takeVisitTarget('deepseek', 'peer:external', 'newer'), true)
  assert.equal(takeVisitTarget('deepseek', 'peer:external', 'newer'), false)
  visit('deepseek', 'newer', 'Peer title')
  assert.deepEqual(acrossDevices('deepseek').map(row => [row.id, row.device]), [['newer', undefined], ['older', '']])

  changeDevice('', 'Local')
  activate('codex', 'local', false)
  assert.deepEqual(acrossDevices('codex').map(row => [row.id, row.device]), [['newer', 'peer'], ['older', undefined]])
  assert.equal(JSON.stringify(globals.localStorage.getItem('tailagent:opened:codex:local')).includes('Local title'), false)
  now += 31 * 60 * 1000
  assert.deepEqual(acrossDevices('codex').map(row => row.id), ['older'])
  forgetDevice('peer')
  now += 7 * 24 * 60 * 60 * 1000
  assert.deepEqual(acrossDevices('codex'), [])
})
