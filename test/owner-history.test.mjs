import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,realpath,rm,writeFile} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {ownedRows} from '../src/owner-session.mjs'

async function historyFixture(t){
  const {DatabaseSync}=await import('node:sqlite')
  const home=await mkdtemp(join(await realpath(tmpdir()),'web-history-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const pathFor=id=>join(home,'.codex','sessions','2026','12','21',`rollout-2026-12-21T10-20-30-${id}.jsonl`)
  await mkdir(dirname(pathFor('example')),{recursive:true})
  const db=new DatabaseSync(join(home,'.codex','state_5.sqlite'))
  db.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,source TEXT,archived INTEGER,attached_thread_parent_id TEXT,creator_user_id TEXT,creator_account_id TEXT)')
  return {home,db,pathFor}
}

test('Web history defaults to strict, optional expanded scope still checks RPC and thread identity', async t=>{
  const {home,db,pathFor}=await historyFixture(t)
  const id='01234567-89ab-cdef-0123-456789abcdef'
  const path=pathFor(id)
  db.prepare('INSERT INTO threads VALUES(?,?,?,0,NULL,NULL,NULL)').run(id,path,'vscode')
  db.close()
  const row={id,path,source:'vscode',ephemeral:false,parentThreadId:null,section:null}
  let visible=true
  const client={request:async(method,params)=>{
    assert.equal(method,'thread/list');assert.equal(params.currentAccountOnly,strict)
    return {data:visible?[row]:[],nextCursor:null}
  }}
  let strict=true
  const get=target=>ownedRows(client,{userId:'u',accountId:'a'},target,home,strict)
  const meta=payload=>writeFile(path,JSON.stringify({type:'session_meta',payload})+'\n')
  await meta({id})
  assert.deepEqual(await get(null),[])
  strict=false
  assert.deepEqual(await get(null),[row])
  assert.deepEqual(await get(id),[{...row,desktopIneligible:true}])
  await meta({id,creator_user_id:'old',creator_account_id:'old'})
  assert.deepEqual(await get(id),[{...row,desktopIneligible:true}])
  await meta({id,creator_user_id:'u',creator_account_id:'a'})
  assert.deepEqual(await get(id),[row])
  visible=false
  assert.deepEqual(await get(id),[])
  visible=true
  await meta({id:'wrong'})
  assert.deepEqual(await get(null),[])
})

test('both history scopes cap pinned and recent threads independently across pages',async t=>{
  const {home,db,pathFor}=await historyFixture(t)
  const rows=[]
  const insert=db.prepare("INSERT INTO threads VALUES(?,?,?,0,NULL,'u','a')")
  try{
    db.exec('BEGIN')
    for(let i=0;i<202;i++){
      const id='01234567-89ab-cdef-0123-'+String(i).padStart(12,'0')
      const path=pathFor(id)
      const section=i%2?{id:'01984de2-8f74-7c91-a3b2-5c5e937cf318',position:i}:null
      rows.push({id,path,source:'vscode',ephemeral:false,parentThreadId:null,section})
      insert.run(id,path,'vscode')
      await writeFile(path,JSON.stringify({type:'session_meta',payload:{id,creator_user_id:'u',creator_account_id:'a'}})+'\n')
    }
    db.exec('COMMIT')
  }finally{db.close()}
  const client={request:async(method,{cursor,limit})=>{
    const start=Number(cursor)
    return {data:rows.slice(start,start+limit),nextCursor:start+limit<rows.length?String(start+limit):null}
  }}
  for(const strict of [true,false]){
    const result=await ownedRows(client,{userId:'u',accountId:'a'},null,home,strict)
    assert.deepEqual(result,[...rows.filter(r=>r.section).slice(0,100),...rows.filter(r=>!r.section).slice(0,100)])
  }
})
