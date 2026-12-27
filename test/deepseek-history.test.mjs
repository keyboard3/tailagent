import {test} from 'node:test'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync,symlinkSync,linkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import * as zlib from 'node:zlib'
import {createDeepSeekHistory} from '../src/deepseek-history.mjs'

const supportsZstd=typeof zlib.zstdCompressSync==='function'
const options={skip:!supportsZstd}
const row={sessionId:'session-a',cwd:resolve('/project')}
const frame=(...records)=>zlib.zstdCompressSync(Buffer.from(records.map(record=>JSON.stringify(record)+'\n').join('')))
const header=(fields={})=>({type:'session',version:4,id:row.sessionId,cwd:row.cwd,
  createdAt:1700000000000,isSeeded:false,delegationDepth:0,...fields})
const event=(seq,type,data)=>({seq,time:1700000000000+seq*1000,type,data,surfaceOp:'append'})
const text=text=>({type:'text',text})
const user=(seq,value,kind='user')=>event(seq,'user/message',{role:'user',source:{kind},content:[text(value)]})
const answer=(seq,...content)=>event(seq,'assistant/message',{message:{role:'assistant',source:{kind:'model'},content}})
const title=(seq,title)=>event(seq,'session/title',{title,source:{kind:'provider'}})

function setup(t){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'deepseek-history-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const project='--'+row.cwd.replace(/[\\/:]+/g,'-').replace(/^-+/,'')+'--'
  const dir=join(root,'sessions',project,row.sessionId)
  mkdirSync(dir,{recursive:true})
  const file=join(dir,'session.v4.jsonl.zstd')
  return {root,dir,file,history:createDeepSeekHistory(root)}
}

test('unsupported runtimes and invalid roots safely yield no local data',async()=>{
  const history=createDeepSeekHistory('relative')
  assert.deepEqual(await history.metadata([row]),new Map())
  assert.equal(await history.read(row),undefined)
  if(!supportsZstd){
    const unavailable=createDeepSeekHistory(realpathSync(tmpdir()))
    assert.deepEqual(await unavailable.metadata([row]),new Map())
    assert.equal(await unavailable.read(row),undefined)
  }
})

test('uses latest generation and only visible append-origin text across frames',options,async t=>{
  const {dir,file,history}=setup(t)
  writeFileSync(join(dir,'session.v3.jsonl.zstd'),Buffer.concat([frame(header({version:3})),frame(user(0,'old'))]))
  const hidden=user(4,'hidden')
  hidden.data.hidden=true
  const replacement=user(5,'model-only')
  replacement.surfaceOp={op:'replace',startSeq:0,endSeq:0}
  writeFileSync(file,Buffer.concat([
    frame(header()),frame(user(0,'question'),user(1,'rules','agent-instructions'),user(2,'context','runtime-context')),
    frame(user(3,'catalog','skill-catalog'),hidden,replacement,event(6,'system/message',{text:'system'}),
      event(7,'tool/result',{text:'tool'}),answer(8,{type:'reasoning',text:'private'},text('one'),
        {type:'tool-call',text:'tool'},text('two'),{...text('hidden'),hidden:true}),title(9,'old'),title(10,'current'))
  ]))
  const meta={title:'current',updatedAt:1700000010}
  assert.deepEqual(await history.metadata([row]),new Map([[row.sessionId,meta]]))
  assert.deepEqual(await history.read(row),{...meta,partial:false,messages:[
    {role:'user',text:'question'},{role:'answer',text:'onetwo'}
  ]})
  rmSync(file)
  assert.deepEqual((await history.read(row)).messages,[{role:'user',text:'old'}])
})

test('rejects forged, delegated and conflicting headers even with cached metadata',options,async t=>{
  const {file,history}=setup(t)
  writeFileSync(file,Buffer.concat([frame(header()),frame(title(0,'cached'))]))
  assert.equal((await history.metadata([row])).get(row.sessionId).title,'cached')
  const collision={...row,cwd:row.cwd.replace('project','project/')}
  assert.deepEqual(await history.metadata([row,collision]),new Map())
  for(const fields of [{id:'different'},{cwd:collision.cwd},{parentSession:'other'},{origin:'subagent'},
    {delegationDepth:1},{version:3}]){
    writeFileSync(file,Buffer.concat([frame(header(fields)),frame(user(0,'secret'))]))
    assert.equal(await history.read(row),undefined)
    assert.deepEqual(await history.metadata([row]),new Map())
  }
})

test('rejects concatenated logs, broken frames and sequence discontinuities',options,async t=>{
  const {file,history}=setup(t)
  const valid=Buffer.concat([frame(header()),frame(user(0,'secret'))])
  for(const data of [Buffer.concat([valid,valid]),Buffer.concat([valid,frame(user(0,'duplicate'))]),
    Buffer.concat([valid,Buffer.from('junk')]),valid.subarray(0,-2),frame(header(),user(0,'invalid'))]){
    writeFileSync(file,data)
    assert.equal(await history.read(row),undefined)
    assert.deepEqual(await history.metadata([row]),new Map())
  }
})

test('rejects hard links, linked directories and path traversal',options,async t=>{
  const {root,dir,file,history}=setup(t)
  const outside=join(root,'other')
  mkdirSync(outside)
  const target=join(outside,'session.v4.jsonl.zstd')
  writeFileSync(target,Buffer.concat([frame(header()),frame(user(0,'secret'))]))
  linkSync(target,file)
  assert.equal(await history.read(row),undefined)
  rmSync(dir,{recursive:true})
  symlinkSync(outside,dir,'junction')
  assert.equal(await history.read(row),undefined)
  assert.deepEqual(await history.metadata([row]),new Map())
  assert.equal(await history.read({...row,sessionId:'..'}),undefined)
  assert.equal(await createDeepSeekHistory(join(root,'other')+'/..').read(row),undefined)
})

test('retains the newest bounded messages and flags both truncation modes',options,async t=>{
  const {file,history}=setup(t)
  const events=Array.from({length:405},(_,seq)=>user(seq,String(seq)))
  writeFileSync(file,Buffer.concat([frame(header()),frame(...events)]))
  const recent=await history.read(row)
  assert.equal(recent.partial,true)
  assert.equal(recent.messages.length,400)
  assert.equal(recent.messages[0].text,'5')
  assert.equal(recent.messages.at(-1).text,'404')
  writeFileSync(file,Buffer.concat([frame(header()),frame(user(0,'a'.repeat(800001)))]))
  const long=await history.read(row)
  assert.equal(long.partial,true)
  assert.equal(long.messages[0].text.length,800000)
})

test('large logs expose a verified title from a bounded prefix',options,async t=>{
  const {file,history}=setup(t)
  const prefix=Buffer.concat([frame(header()),frame(title(0,'first'))])
  const payload=randomBytes(5*1024*1024).toString('base64')
  const later=frame(event(1,'tool/result',{payload}),title(2,'changed'))
  writeFileSync(file,Buffer.concat([prefix,later]))
  assert.equal((await history.metadata([row])).get(row.sessionId).title,'first')
  assert.equal((await history.read(row)).title,'changed')
  assert.equal((await history.metadata([row])).get(row.sessionId).title,'changed')
})

test('never displays messages with unknown visibility',options,async t=>{
  const {file,history}=setup(t)
  const msg=user(0,'private')
  delete msg.surfaceOp
  writeFileSync(file,Buffer.concat([frame(header()),frame(msg)]))
  const result=await history.read(row)
  assert.equal(result.partial,true)
  assert.deepEqual(result.messages,[])
})
