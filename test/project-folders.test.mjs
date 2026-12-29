import {test} from 'node:test'
import assert from 'node:assert/strict'
import {homedir,tmpdir} from 'node:os'
import {delimiter,dirname,join,parse,sep} from 'node:path'
import {mkdir,mkdtemp,realpath,rename,rm,symlink,unlink,writeFile,stat} from 'node:fs/promises'
import * as main from '../src/project-folders.mjs'
import * as companion from '../platform-companion/src/project-folders.mjs'

const authorize=async()=>{}
const linkType=process.platform==='win32'?'junction':'dir'
async function fixture(t){
  const home=await mkdtemp(join(await realpath(tmpdir()),'project-folders-'))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  const root=join(home,'work')
  const existing=join(root,'existing')
  const outside=join(home,'outside')
  await mkdir(existing,{recursive:true})
  await mkdir(outside)
  return {home,root,existing,outside}
}

for(const [label,api] of Object.entries({main,companion})){
  test(label+' respects explicit roots and includes common defaults only when unset',t=>{
    const key='TAILAGENT_PROJECT_ROOTS'
    const original=process.env[key]
    t.after(()=>{
      if(original===undefined)delete process.env[key]
      else process.env[key]=original
    })
    delete process.env[key]
    const defaults=api.defaultRoots()
    for(const name of ['Developer','dev','work','projects'])assert.ok(defaults.includes(join(homedir(),name)))
    const proxyDefaults=api.defaultRoots(true)
    assert.deepEqual(proxyDefaults.slice(0,2),['Developer','dev'].map(name=>join(homedir(),name)))
    assert.ok(!proxyDefaults.includes(join(homedir(),'work')))
    assert.ok(proxyDefaults.slice(2).every(path=>/(?:dev|developer|projects)$/i.test(path)))
    const root=join(tmpdir(),'explicit')
    process.env[key]=['relative',root].join(delimiter)
    assert.deepEqual(api.defaultRoots(),[root])
    assert.deepEqual(api.defaultRoots(true),[root])
    process.env[key]=''
    assert.deepEqual(api.defaultRoots(),[])
    assert.deepEqual(api.defaultRoots(true),[])
  })

  test(label+' limits roots, returns opaque handles and resolves only selected projects',async t=>{
    const {home,root,existing,outside}=await fixture(t)
    await mkdir(join(root,'.private'))
    await mkdir(join(root,'node_modules'))
    await writeFile(join(root,'file'),'')
    const link=join(home,'linked')
    await symlink(root,link,linkType)
    t.after(()=>unlink(link).catch(()=>{}))
    const roots=[root,root+sep,join(root,'.'),homedir(),dirname(homedir()),parse(root).root,
      link,join(link,'existing'),join(home,'missing'),'relative']
    const folders=api.createProjectFolders({scope:'one',roots})
    const manage=data=>folders.manage(data,authorize)
    const browse=key=>manage(key?{action:'browse',key}:{action:'browse'})
    const first=await browse()
    assert.equal(first.folders.length,1)
    const [base]=first.folders
    assert.deepEqual(base,{key:base.key,name:'work',root:true})
    const child=await browse(base.key)
    assert.equal(child.folders.length,1)
    const [folder]=child.folders
    assert.deepEqual(folder,{key:folder.key,name:'existing',root:false})
    await assert.rejects(folders.resolveProject(folder.key,authorize))
    await assert.rejects(manage({action:'add',key:base.key}))
    await assert.rejects(manage({action:'add',key:folder.key,cwd:outside}))
    const added=await manage({action:'add',key:folder.key})
    assert.deepEqual(await manage({action:'add',key:folder.key}),added)
    const created=await manage({action:'create',key:base.key,name:'新项目'})
    for(const [result,name,path] of [[added,'existing',existing],[created,'新项目',join(root,'新项目')]]){
      assert.deepEqual(result,{project:{key:result.project.key,name}})
      assert.match(result.project.key,/^[\w-]{43}$/)
      assert.equal(await folders.resolveProject(result.project.key,authorize),path)
      assert.ok(!JSON.stringify(result).includes(home))
    }
    assert.ok(!JSON.stringify([first,child]).includes(home))
    const other=api.createProjectFolders({scope:'two',roots})
    await other.manage({action:'browse'},authorize)
    await assert.rejects(other.resolveProject(added.project.key,authorize))
    await assert.rejects(other.manage({action:'browse',key:base.key},authorize))
    await assert.rejects(manage({action:'create',key:base.key,name:'existing'}))
  })

  test(label+' expires idle directory and project keys independently and never revives old keys',async t=>{
    const {root,existing}=await fixture(t)
    const idle=30*60*1000
    let now=0
    const folders=api.createProjectFolders({scope:'one',roots:[root],now:()=>now})
    const manage=data=>folders.manage(data,authorize)
    const select=async()=>{
      const {folders:[base]}=await manage({action:'browse'})
      const {folders:[child]}=await manage({action:'browse',key:base.key})
      const {project}=await manage({action:'add',key:child.key})
      return {base,child,project}
    }
    const old=await select()
    now=idle-1
    assert.equal(await folders.resolveProject(old.project.key,authorize),existing)
    now=idle
    await assert.rejects(manage({action:'browse',key:old.base.key}),{statusCode:409})
    await assert.rejects(manage({action:'add',key:old.child.key}),{statusCode:409})
    const fresh=await select()
    assert.notEqual(fresh.base.key,old.base.key)
    assert.notEqual(fresh.child.key,old.child.key)
    assert.equal(fresh.project.key,old.project.key)
    await assert.rejects(manage({action:'add',key:old.child.key}),{statusCode:409})
    now=2*idle-1
    await manage({action:'browse',key:fresh.base.key})
    now=2*idle
    await assert.rejects(folders.resolveProject(old.project.key,authorize),{statusCode:409})
    const next=await select()
    assert.notEqual(next.project.key,old.project.key)
    await assert.rejects(folders.resolveProject(old.project.key,authorize),{statusCode:409})
    assert.equal(await folders.resolveProject(next.project.key,authorize),existing)
    const registry=api.folderRegistry({scope:'codex',roots:[root]})
    const [original]=await registry.available()
    now+=idle
    assert.deepEqual(await registry.available(),[original])
    assert.equal((await registry.resolve(original.key)).path,root)
  })

  test(label+' rejects expiry during authorization before creating a directory',async t=>{
    const {root}=await fixture(t)
    let now=0,checks=0
    const folders=api.createProjectFolders({scope:'one',roots:[root],now:()=>now})
    const {folders:[base]}=await folders.manage({action:'browse'},authorize)
    await assert.rejects(folders.manage({action:'create',key:base.key,name:'late'},async()=>{
      if(++checks===2)now=30*60*1000
    }),{statusCode:409})
    await assert.rejects(stat(join(root,'late')),{code:'ENOENT'})
  })

  test(label+' refuses unsafe names and checks each request before filesystem changes',async t=>{
    const {root}=await fixture(t)
    const folders=api.createProjectFolders({scope:'one',roots:[root]})
    await assert.rejects(folders.manage({action:'browse'}),{statusCode:403})
    const {folders:[base]}=await folders.manage({action:'browse'},authorize)
    const create=name=>({action:'create',key:base.key,name})
    for(const name of ['','..','../escape','x\\y','AUX.txt','folder:stream','ends.','.git','D:/dev','/tmp','C:foo','a\u202eb']){
      await assert.rejects(folders.manage(create(name),authorize))
    }
    let checks=0
    await assert.rejects(folders.manage(create('denied'),async()=>++checks<2),{statusCode:403})
    await assert.rejects(stat(join(root,'denied')),{code:'ENOENT'})
    const {project}=await folders.manage(create('valid'),authorize)
    await assert.rejects(folders.resolveProject(project.key),{statusCode:403})
    await assert.rejects(folders.resolveProject(project.key,async()=>false),{statusCode:403})
  })

  test(label+' rejects replaced directories and linked parents even after selection',async t=>{
    const {home,root,existing,outside}=await fixture(t)
    const folders=api.createProjectFolders({scope:'one',roots:[root]})
    const manage=data=>folders.manage(data,authorize)
    const {folders:[base]}=await manage({action:'browse'})
    const {folders:[child]}=await manage({action:'browse',key:base.key})
    const {project}=await manage({action:'add',key:child.key})
    await rename(existing,join(root,'original'))
    await mkdir(existing)
    await assert.rejects(folders.resolveProject(project.key,authorize))
    await assert.rejects(manage({action:'add',key:child.key}))
    await rename(root,join(home,'original'))
    await symlink(outside,root,linkType)
    try{
      await assert.rejects(manage({action:'create',key:base.key,name:'escape'}))
      await assert.rejects(stat(join(outside,'escape')),{code:'ENOENT'})
      assert.deepEqual(await manage({action:'browse'}),{folders:[]})
    }finally{await unlink(root)}
  })
}
