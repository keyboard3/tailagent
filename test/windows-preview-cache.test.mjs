import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import {readFile} from 'node:fs/promises'
const source = await readFile(new URL('../web/src/previewCache.ts',import.meta.url),'utf8')
const js = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
const {createPreviewCache} = await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))
const a = 'a'.repeat(43), b = 'b'.repeat(43)
const row = i => ({id:'00000000-0000-0000-0000-'+String(i).padStart(12,'0'), title:'thread '+i,project:'project',updatedAt:i,canPin:true})
const turns = text => [{id:'t',status:'completed',items:[{id:'i',kind:'answer',text,clientId:'secret',images:[{url:'secret'}],files:['secret']},{id:'q',kind:'user',text:'secret',questions:[{}]}]}]
function setup(t) {
  const data = new Map()
  const store = {setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k),removeItem:k=>data.delete(k)}
  const open = (storage=store) => {
    const c = createPreviewCache(storage)
    t.after(()=>c.clear())
    return c
  }
  const c=open()
  c.activate(a)
  c.writeList(a,{threads:[row(1),{...row(2),sharedPin:true}]},[{key:'p',name:'work'}])
  c.writeDetail(a,row(1),turns('first'))
  c.remember(a,row(1),{anchor:'item-1',offset:-24})
  return {data,open,c}
}
test('cold reopen after verification restores only text and a reading bookmark',t=>{
  const {data,open}=setup(t), d=open()
  assert.equal(d.last(a),undefined)
  assert.equal(d.directory(a),undefined)
  assert.equal(d.detail(a,row(1).id),undefined)
  d.activate(a)
  assert.equal(d.directory(a).threads.length,1)
  assert.equal(d.last(a).thread.id,row(1).id)
  assert.deepEqual(d.last(a).bookmark,{anchor:'item-1',offset:-24})
  assert.equal(d.detail(a,row(1).id)[0].items[0].text,'first')
  assert.doesNotMatch([...data.values()][0],/secret|canPin|clientId|images|files|questions|sharedPin/)
})
test('expiry is per snapshot and a read never extends the lifetime',t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const {open,c}=setup(t)
  now+=1799999
  c.writeDetail(a,row(2),turns('second'))
  const d=open()
  d.activate(a)
  assert.ok(d.last(a))
  now++
  assert.equal(d.last(a),undefined)
  assert.equal(d.directory(a),undefined)
  assert.equal(d.detail(a,row(1).id),undefined)
  assert.ok(d.detail(a,row(2).id))
  const e=open()
  e.activate(a)
  assert.equal(e.last(a),undefined)
  assert.ok(e.detail(a,row(2).id))
})
test('an account change purges old snapshots and late callbacks do not write them back',t=>{
  const {c,open,data}=setup(t)
  c.activate(b)
  c.writeDetail(a,row(2),turns('late'))
  c.remember(a,row(1))
  assert.equal(data.size,0)
  const d=open()
  d.activate(a)
  assert.equal(d.last(a),undefined)
  assert.equal(d.detail(a,row(1).id),undefined)
})
test('at most five private conversations, updated with newest stream text',t=>{
  const {c,open}=setup(t)
  for(let i=2;i<=6;i++) c.writeDetail(a,row(i),turns('other'))
  c.writeDetail(a,row(2),turns('updated'))
  c.writeDetail(a,{...row(7),sharedPin:true},turns('shared'))
  const d=open()
  d.activate(a)
  assert.equal(d.detail(a,row(1).id),undefined)
  assert.equal(d.detail(a,row(7).id),undefined)
  assert.equal(d.detail(a,row(2).id)[0].items[0].text,'updated')
  for(let i=3;i<=6;i++)assert.ok(d.detail(a,row(i).id))
})
test('revocation, manual clear and unavailable storage are safe',t=>{
  const {c,open,data}=setup(t)
  c.forget(a,row(1).id)
  assert.equal(c.last(a),undefined)
  assert.equal(c.directory(a).threads.length,0)
  assert.equal(c.detail(a,row(1).id),undefined)
  c.disable()
  c.activate(a)
  c.writeDetail(a,row(1),turns('ignored'))
  assert.equal(data.size,0)
  const fail=()=>{throw Error('no storage')}
  const d=open({getItem:fail,setItem:fail,removeItem:fail})
  d.activate(a)
  d.writeDetail(a,row(1),turns('memory'))
  assert.ok(d.detail(a,row(1).id))
})
test('size limits, invalid JSON, cross-tab invalidation',t=>{
  const {c,open,data}=setup(t)
  c.writeDetail(a,row(1),turns('x'.repeat(100001)))
  assert.equal(c.detail(a,row(1).id),undefined)
  c.writeDetail(a,row(2),Array(18).fill(turns('short')[0]))
  assert.equal(c.detail(a,row(2).id).length,12)
  const key=[...data.keys()][0]
  data.set(key,'{bad')
  const d=open()
  d.activate(a)
  assert.equal(d.last(a),undefined)
  c.sync({key,newValue:null})
  assert.equal(c.last(a),undefined)
  c.writeDetail(a,row(1),turns('late'))
  assert.equal(data.size,0)
})
