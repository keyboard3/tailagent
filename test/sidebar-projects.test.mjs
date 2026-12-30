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
const { groupProjects, deviceLabels, deviceProjects } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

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
  const old = process.env.TAILAGENT_PROJECT_ROOTS
  process.env.TAILAGENT_PROJECT_ROOTS = process.cwd()
  t.after(() => {
    if (old === undefined) delete process.env.TAILAGENT_PROJECT_ROOTS
    else process.env.TAILAGENT_PROJECT_ROOTS = old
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

test('all devices keep separate project folders, aliases and empty projects across renames', () => {
  const row = { platform:'codex', host:'Mac', device:'', scope:'me', project:'demo', projectKey:'one', updatedAt:1 }
  const other = { ...row, device:'remote', scope:'remote:me' }
  const feed = [row,other,{...row,projectKey:'root',running:true},{...other,scope:'old'},{...row,platform:'hermes'}]
  const catalogs = [row,other].map(r=>({...r,projects:[{key:'one',name:'demo',aliases:['root']},{key:'two',name:'empty'}]}))
  const labels=deviceLabels(catalogs)
  assert.notEqual(labels.get(''), labels.get('remote'))
  const folders=deviceProjects(catalogs,feed,String)
  assert.deepEqual(folders.map(g=>g.rows.length),[2,0,1,0])
  assert.equal(new Set(folders.map(g=>g.identity)).size,4)
  const renamed=deviceProjects(catalogs.map(r=>({...r,host:'工作电脑'})),feed,String)
  assert.deepEqual(renamed.map(g=>g.identity),folders.map(g=>g.identity))
})

test('removed directories stay out of inferred groups but bind again to a registered project', () => {
  const rows = [{ projectKey:'dir', project:'demo', skipFolderFallback:true }]
  assert.deepEqual(groupProjects([],rows,String),[])
  assert.deepEqual(groupProjects([{key:'new',name:'demo',aliases:['dir']}],rows,String)[0].rows,rows)
})

test('removal rechecks registered roots and deletes only the selected project ID', async t => {
  const old = process.env.TAILAGENT_PROJECT_ROOTS
  process.env.TAILAGENT_PROJECT_ROOTS = process.cwd()
  t.after(() => {
    if (old === undefined) delete process.env.TAILAGENT_PROJECT_ROOTS
    else process.env.TAILAGENT_PROJECT_ROOTS = old
  })
  const id = randomUUID(), key = hashProjectKey('project:'+id)
  const root = {path:join(process.cwd(),'test')}
  const target = {id,name:'demo',roots:[root]}
  const other = {...target,id:randomUUID()}
  let data = [target,other]
  const controls = sharedControls({
    identity:async()=>({userId:'u',accountId:'a',sessionId:'s'}),
    available:async()=>true,events:{epoch:'1'},
    client:{async request(method,params){
      if(method==='project/list')return {data,nextCursor:null}
      assert.equal(method,'project/delete')
      assert.deepEqual(params,{projectId:id})
      data = [other]
    }}
  })
  const remove = view => controls.removeProject(key,view,async()=>{})
  const preview = await remove(null)
  target.roots.push({path:homedir()})
  await assert.rejects(remove(preview))
  target.roots.pop()
  target.name='changed'
  await assert.rejects(remove(preview))
  assert.equal(data.length,2)
  await remove(await remove(null))
  assert.deepEqual(data,[other])
})
