import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createGateway } from '../src/gateway.mjs'
import { sharedControls } from '../src/shared-controls.mjs'
import { hashProjectKey } from '../src/shared-display.mjs'

const source = await readFile(new URL('../web/src/sidebarProjects.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const { groupProjects } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

test('empty Desktop projects keep their order, legacy roots bind only when unique, and later pages fill the same group', async t => {
  const root = join(homedir(), 'develop', 'sample')
  const data = [root,root,root+'2'].map(path => ({ id: randomUUID(), name: 'same', roots: [{ path }] }))
  const gateway = createGateway({ transport: {
    close() {},
    async request(method, params) {
      if (method === 'project/list') {
        assert.equal(params.sortKey, 'position')
        return { data, nextCursor: null }
      }
      return { data: [], nextCursor: params.sectionId ? null : 'more' }
    }
  } })
  t.after(() => gateway.close())
  const { projects, threads, nextCursor } = await gateway.list(null, { chatsOnly: true })
  assert.equal(nextCursor,'more')
  assert.ok(!JSON.stringify(projects).includes(root))
  const keys = data.map(p => hashProjectKey('project:'+p.id))
  const groups = () => groupProjects(projects,threads,x=>x)
  assert.deepEqual(groups().map(p=>p.key),keys)
  assert.deepEqual(groups().map(p=>p.rows.length),[0,0,0])
  threads.push({ projectKey: keys[1], project: 'same' },
    { projectKey: hashProjectKey('cwd:'+root+'2'), project: 'same' },
    { projectKey: hashProjectKey('cwd:'+root), project: 'same', updatedAt: 1 })
  assert.deepEqual(groups().map(p=>p.rows.length),[0,1,1,1])
})

test('shared picker binds an empty Desktop project to its own creation key without a source thread', async t => {
  const cwd = join(process.cwd(), 'test')
  const id = randomUUID()
  const old = process.env.MOBIDESK_PROJECT_ROOTS
  process.env.MOBIDESK_PROJECT_ROOTS = process.cwd()
  t.after(() => {
    if (old === undefined) delete process.env.MOBIDESK_PROJECT_ROOTS
    else process.env.MOBIDESK_PROJECT_ROOTS = old
  })
  const controls = sharedControls({
    identity: async () => ({ userId:'user',accountId:'account',sessionId:'session' }),
    available: async () => true, events: { epoch: 'one' }, recent: async () => [],
    models: async () => ({ models: [] }),
    client: { async request(method) {
      assert.equal(method,'project/list')
      return { data: [{id,name:'empty',roots:[{path:cwd},{path:homedir()}]}], nextCursor:null }
    } }
  })
  const { projects } = await controls.options()
  const rows = projects.filter(p=>!p.temporary)
  assert.equal(rows.length,1)
  assert.equal(rows[0].groupKey,hashProjectKey('project:'+id))
  assert.notEqual(rows[0].key,rows[0].groupKey)
  assert.equal(rows[0].source,'')
  assert.ok(!JSON.stringify(rows).includes(cwd))
})
