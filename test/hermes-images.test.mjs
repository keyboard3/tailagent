import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {chmod,copyFile,link,lstat,mkdir,mkdtemp,readFile,readdir,rename,rm,symlink,truncate,unlink,writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join,resolve} from 'node:path'
import test from 'node:test'
import {promisify} from 'node:util'
import {createHermesImages} from '../src/hermes-images.mjs'
import {createHermesImages as companion} from '../platform-companion/src/hermes-images.mjs'

const scope='a'.repeat(64)
const other='b'.repeat(64)
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRZsAAAAASUVORK5CYII=','base64')
const files=[new File(['private text'],'notes.txt'),new File([png],'图 (1).PNG'),new File([png],'图 (1).PNG')]
const windows=process.platform==='win32'

function receipt(){
  return {key:randomUUID(),canonical:'session-one',inputId:'c'.repeat(32),admission:'accepted',
    digests:['d'.repeat(64)],items:files.map(({name},i)=>({name,mode:i===1?'image':'path'}))}
}

async function fixture(t,create=createHermesImages){
  const dir=windows?homedir():resolve('.tmp')
  await mkdir(dir,{recursive:true})
  const sandbox=await mkdtemp(join(dir,'hermes-images-'))
  t.after(()=>rm(sandbox,{recursive:true,force:true}))
  const root=join(sandbox,'images')
  return {sandbox,root,store:create({root})}
}

test('Both sites use the same image store implementation',async()=>{
  const source=path=>readFile(new URL('../'+path,import.meta.url),'utf8')
  assert.equal(await source('src/hermes-images.mjs'),await source('platform-companion/src/hermes-images.mjs'))
})

for(const [name,create] of Object.entries({main:createHermesImages,companion})){
  test(name+' restores only images at their original indices, including paths, after reopening',async t=>{
    const {root,store}=await fixture(t,create)
    const input=receipt()
    assert.deepEqual(await store.list(scope),[])
    const saved=await store.save(scope,input,files)
    assert.deepEqual(saved,{...input,indices:[1,2],createdAt:saved.createdAt,bytes:png.length*2})
    assert.ok(Number.isSafeInteger(saved.createdAt)&&saved.createdAt>0)
    const reopened=create({root})
    assert.deepEqual(await reopened.list(scope),[saved])
    assert.deepEqual(await reopened.list(other),[])
    assert.equal(await reopened.remove(other,[saved.key]),0)
    await assert.rejects(reopened.read(other,saved.key,1))
    await assert.rejects(reopened.read(scope,saved.key,0))
    const batch=join(root,scope,saved.key)
    const names=await readdir(batch)
    assert.equal(names.length,3)
    const metadata=await readFile(join(batch,names.find(name=>name.endsWith('.manifest'))),'utf8')
    assert.ok(!metadata.includes('private text')&&!metadata.includes(png.toString('base64')))
    for(const index of saved.indices){
      const result=await reopened.read(scope,saved.key,index)
      assert.deepEqual(result,{mime:'image/png',data:png.toString('base64')})
    }
    const second=await reopened.save(scope,receipt(),files)
    await reopened.save(other,input,files)
    assert.equal(await reopened.remove(scope,[saved.key,saved.key]),1)
    assert.equal(await reopened.remove(scope,[saved.key]),0)
    assert.deepEqual(await reopened.list(scope),[second])
    assert.equal((await reopened.list(other)).length,1)
    assert.deepEqual(await reopened.read(other,saved.key,2),{mime:'image/png',data:png.toString('base64')})
  })
}

test('Rejects malformed keys and records, wrong names, missing bytes and forged image formats',async t=>{
  const {root,store}=await fixture(t)
  const input=receipt()
  for(const patch of [{key:'../outside'},{key:input.key+'\n'},{inputId:'wrong'},{admission:' '},
    {canonical:'a\0b'},{digests:[]},{digests:Array(9).fill(scope)},{digests:['123']},
    {items:input.items.slice(1)},{items:input.items.map(item=>({...item,mode:'image'}))}]){
    await assert.rejects(store.save(scope,{...input,...patch},files))
  }
  for(const bad of [new File(['html'],files[2].name),new File([png],'other.png')])
    await assert.rejects(store.save(scope,input,[files[0],files[1],bad]))
  await assert.rejects(store.save('../other',input,files))
  await assert.rejects(store.remove(scope,[input.key,'../other']))
  await assert.rejects(lstat(root),{code:'ENOENT'})
})

test('A new process can reopen a completed batch and ignores an unfinished one',async t=>{
  const {root,store}=await fixture(t)
  const saved=await store.save(scope,receipt(),files)
  if(!windows){
    const interrupted=join(root,scope,randomUUID())
    await mkdir(interrupted,{mode:0o700})
    await writeFile(join(interrupted,'1.bin'),png,{mode:0o600})
  }
  const script=`
    import {createHermesImages} from './src/hermes-images.mjs'
    const [root,scope,key]=process.argv.slice(1)
    const store=createHermesImages({root})
    console.log(JSON.stringify([await store.list(scope),await store.read(scope,key,1)]))
  `
  const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',script,root,scope,saved.key],
    {cwd:new URL('../',import.meta.url)})
  assert.deepEqual(JSON.parse(stdout),[[saved],{mime:'image/png',data:png.toString('base64')}])
})

test('Serializes competing stores and preserves the winning batch',async t=>{
  const {root,store}=await fixture(t)
  const input=receipt()
  const second=createHermesImages({root})
  const results=await Promise.allSettled([store.save(scope,input,files),second.save(scope,input,files)])
  assert.equal(results[0].status,'fulfilled')
  assert.equal(results[1].status,'rejected')
  assert.deepEqual(await second.list(scope),[results[0].value])
  const [first,cleanup,read]=await Promise.allSettled([
    store.read(scope,input.key,2),second.remove(scope,[input.key]),store.read(scope,input.key,2)])
  assert.equal(first.status,'fulfilled')
  assert.equal(cleanup.value,1)
  assert.equal(read.status,'rejected')
})

test('Checks persistent capacity across scopes before writing another batch',{skip:windows},async t=>{
  const {root,store}=await fixture(t)
  const {key}=await store.save(scope,receipt(),files)
  await truncate(join(root,scope,key,'1.bin'),1024**3)
  const next=createHermesImages({root})
  await assert.rejects(next.save(other,receipt(),files),{statusCode:507})
  assert.deepEqual(await next.list(other),[])
})

test('Rejects altered bytes, replaced files and hard links even after reopening',{skip:windows},async t=>{
  const {root,store}=await fixture(t)
  const {key}=await store.save(scope,receipt(),files)
  const path=join(root,scope,key,'1.bin')
  const reopened=createHermesImages({root})
  const damaged=Buffer.from(png)
  damaged[damaged.length-1]^=1
  await writeFile(path,damaged)
  await assert.rejects(reopened.read(scope,key,1))
  await assert.rejects(reopened.remove(scope,[key]))
  await writeFile(path,png)
  await link(path,path+'.link')
  await assert.rejects(reopened.read(scope,key,1))
  await unlink(path+'.link')
  await rename(path,path+'.old')
  await copyFile(path+'.old',path)
  await assert.rejects(reopened.read(scope,key,1))
  await assert.rejects(reopened.remove(scope,[key]))
  assert.deepEqual(await readFile(path),png)
})

test('Rejects changed metadata and moved batches across scopes',{skip:windows},async t=>{
  const {root,store}=await fixture(t)
  const {key}=await store.save(scope,receipt(),files)
  const batch=join(root,scope,key)
  const marker=join(batch,(await readdir(batch)).find(name=>name.endsWith('.manifest')))
  const original=await readFile(marker,'utf8')
  await writeFile(marker,original.replace('session-one','session-two'))
  await assert.rejects(store.list(scope))
  await assert.rejects(store.read(scope,key,1))
  await writeFile(marker,original)
  await mkdir(join(root,other),{mode:0o700})
  await rename(batch,join(root,other,key))
  await assert.rejects(store.list(other))
  await assert.rejects(store.read(other,key,1))
  await assert.rejects(store.remove(other,[key]))
})

test('Refuses unsafe roots, non-private entries and symlinks without touching the target',{skip:windows},async t=>{
  const {sandbox,root,store}=await fixture(t)
  const outside=join(sandbox,'outside')
  await mkdir(outside,{mode:0o700})
  await symlink(outside,root)
  await assert.rejects(store.save(scope,receipt(),files))
  await assert.rejects(store.list(scope))
  assert.deepEqual(await readdir(outside),[])
  await unlink(root)
  const {key}=await store.save(scope,receipt(),files)
  const batch=join(root,scope,key)
  const path=join(batch,'1.bin')
  for(const dir of [root,join(root,scope),batch]){
    assert.equal((await lstat(dir)).mode&0o777,0o700)
    await chmod(dir,0o755)
    await assert.rejects(store.read(scope,key,1))
    await chmod(dir,0o700)
  }
  await chmod(path,0o644)
  await assert.rejects(store.read(scope,key,1))
  await unlink(path)
  const target=join(outside,'keep')
  await writeFile(target,png,{mode:0o600})
  await symlink(target,path)
  await assert.rejects(store.read(scope,key,1))
  await assert.rejects(store.remove(scope,[key]))
  assert.deepEqual(await readFile(target),png)
})

test('Allows a cleanup retry after partial deletion without touching a different batch',{skip:windows},async t=>{
  const {root,store}=await fixture(t)
  const {key}=await store.save(scope,receipt(),files)
  const next=await store.save(scope,receipt(),files)
  await unlink(join(root,scope,key,'1.bin'))
  const reopened=createHermesImages({root})
  assert.deepEqual(await reopened.list(scope),[next])
  const retry=(await reopened.list(scope,{cleanup:true})).find(r=>r.key===key)
  assert.deepEqual(retry.indices,[2])
  assert.equal(await reopened.remove(scope,[retry.key]),1)
  assert.deepEqual(await reopened.list(scope),[next])
})
