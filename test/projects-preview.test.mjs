import { test } from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,realpath,symlink,rm,rename,unlink} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {createOwnerSession} from '../src/owner-session.mjs'
import {changePreview} from '../src/change-preview.mjs'

async function setup(t){
  const home=await mkdtemp(join(await realpath(tmpdir()),'md-projects-'))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const root=join(home,'dev'),existing=join(root,'existing'),outside=join(home,'outside')
  for(const d of [root,existing,join(root,'.private'),join(root,'node_modules'),outside])await mkdir(d)
  const account={userId:'local',accountId:'test',sessionId:'one'}
  const rows=[],projects=[],starts=[]
  let identity=account
  const client={alive:true,pid:88,async request(method,p){
    if(method==='project/list')return {data:projects,nextCursor:null}
    if(method==='project/create'){
      const project={id:randomUUID(),name:p.name,roots:p.roots}
      projects.push(project)
      return {project}
    }
    if(method==='thread/start'){
      starts.push(p)
      const thread={id:randomUUID(),cwd:p.cwd,projectId:p.projectId??null,status:{type:'idle'},ephemeral:false,turns:[]}
      rows.unshift(thread)
      return {thread}
    }
    if(method==='turn/start')return {turn:{id:randomUUID()}}
    throw Error(method)
  }}
  const options={account,client,verify:async()=>identity,host:{running:async()=>false,owners:async()=>[88]},lookup:async()=>rows,
    projectOptions:{roots:[root],scratchBase:join(home,'scratch')},directory:join(home,'receipts')}
  const s=createOwnerSession(options)
  const {folders:[folder]}=await s.manageProject({action:'browse'})
  return {s,root,existing,outside,options,folder,projects,starts,change:()=>{identity={...account,accountId:'other'}}}
}
const submit=(s,key)=>s.create({clientId:randomUUID(),text:'hello',projectKey:key})
test('zero history → add, create, reload, bind native project and keep unassigned chats out of projects',async t=>{
  const {s,root,folder,options,starts,projects}=await setup(t)
  const initial=await s.projects()
  assert.equal(initial.projects.length,0)
  const {folders}=await s.manageProject({action:'browse',key:folder.key})
  assert.deepEqual(folders.map(f=>f.name),['existing'])
  assert.ok(!JSON.stringify(folders).includes(root))
  const add=await s.manageProject({action:'add',key:folders[0].key})
  assert.deepEqual(await s.manageProject({action:'add',key:folders[0].key}),add)
  const {project}=await s.manageProject({action:'create',key:folder.key,name:'空项目'})
  assert.equal(projects.length,2)
  assert.equal((await createOwnerSession(options).projects()).projects.length,2)
  assert.equal((await submit(s,project.key)).state,'accepted')
  assert.deepEqual(starts[0],{cwd:join(root,'空项目'),projectId:projects[1].id,ephemeral:false})
  assert.equal((await submit(s,initial.temporary.key)).state,'accepted')
  assert.equal(starts[1].projectId,undefined)
  assert.equal((await s.projects()).projects.length,2)
  assert.equal((await s.list()).threads.find(t=>!t.project)?.project,'')
})
test('reject browser paths, reserved names, stale handles, links and changed accounts',async t=>{
  const {s,root,existing,outside,folder,projects,change}=await setup(t)
  for(const name of ['','..','../escape','x\\y','AUX.txt','folder:stream','ends.','.git','D:/dev','/tmp','C:foo','a\u202eb']){
    await assert.rejects(s.manageProject({action:'create',key:folder.key,name}))
  }
  await assert.rejects(s.manageProject({action:'add',key:folder.key}))
  await assert.rejects(s.manageProject({action:'create',key:folder.key,name:'existing'}))
  await assert.rejects(s.manageProject({action:'add',key:folder.key,cwd:outside}))
  const {folders:[dir]}=await s.manageProject({action:'browse',key:folder.key})
  await rename(existing,join(root,'original'))
  await symlink(outside,existing,process.platform==='win32'?'junction':'dir')
  try {
    await assert.rejects(s.manageProject({action:'add',key:dir.key}))
    const fresh=await s.manageProject({action:'browse',key:folder.key})
    assert.deepEqual(fresh.folders.map(f=>f.name),['original'])
  } finally { await unlink(existing) }
  change()
  await assert.rejects(s.manageProject({action:'create',key:folder.key,name:'another'}))
  assert.equal(projects.length,0)
})
test('changes stay after the preceding public message when the same turn continues',()=>{
  const edit=id=>({id,type:'fileChange',status:'completed',changes:[{path:'demo.js',kind:{type:'add'},diff:'demo'}]})
  const visible=[{id:'user'},{id:'note'},{id:'followup'},{id:'answer'}]
  const items=[edit('a'),visible[0],edit('b'),{id:'hidden'},edit('c'),visible[1],edit('d'),...visible.slice(2)]
  assert.deepEqual(changePreview({items},visible).files.map(f=>f.afterItemId),[null,'user','user','note'])
})
test('only completed visible file edits, no commands, secret paths, or duplicate items; cap long diffs',()=>{
  const edit={type:'fileChange',id:'x',status:'completed',changes:[{path:'src/test.js',kind:{type:'update'},diff:'@@ -1 +1 @@\n-old\n+new'}]}
  for(const other of [{type:'commandExecution'},{status:'declined'},{status:'failed'},{status:'inProgress'},{moderation:{moderated:true}}])
    assert.equal(changePreview({items:[{...edit,...other}]}),undefined)
  const files=changePreview({items:[edit,edit,{...edit,id:'y',changes:[{path:'private/.env.local',kind:{type:'add'},diff:'not public'},
    {path:'new.js',kind:{type:'add'},diff:'x\n'.repeat(2000)}]}]}).files
  assert.equal(files.length,2)
  assert.equal(files[1].truncated,true)
  assert.equal(files[1].text.split('\n').length,400)
})
