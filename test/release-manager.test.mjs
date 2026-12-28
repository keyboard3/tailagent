import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {probeRelease} from '../src/release-manager.mjs'

const shared='/api/shared/workspace'
const windows={host:'Windows',sharedWorkspace:true,generation:'owner'}
const session={available:true,scope:'a'.repeat(43),generation:'b'.repeat(43)}

function setup(t,{owner=windows,workspace=session,list={threads:[]},managed=true,asset='build'}={}){
  mkdirSync('.tmp',{recursive:true})
  const root=mkdtempSync('.tmp/release-')
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const js='/assets/index-test.js'
  const html='<script src="'+js+'"></script>'
  mkdirSync(join(root,'dist','assets'),{recursive:true})
  writeFileSync(join(root,'dist','index.html'),html)
  writeFileSync(join(root,'dist',js),'build')
  const requests=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const path=new URL(url).pathname
    requests.push({path,options})
    if(path==='/')return new Response(html)
    if(path===js)return new Response(asset)
    if(path==='/api/owner/status')return Response.json(owner)
    if(path==='/api/owner/maintenance')return Response.json({managed})
    if(path===shared+'/status')return Response.json(workspace)
    if(path===shared+'/threads')return list instanceof Response?list:Response.json(list)
    throw Error(path)
  })
  return {requests,run:origin=>probeRelease(root,{origin,attempts:1})}
}

test('Windows shared release requires a generation-bound read of the real list route',async t=>{
  const {requests,run}=setup(t,{list:{threads:[{id:'thread'}]}})
  assert.equal(await run(),true)
  assert.deepEqual(requests.slice(-2).map(r=>r.path),[shared+'/status',shared+'/threads'])
  assert.equal(requests.at(-1).options.headers['X-Owner-Generation'],session.generation)
  const initial=requests[0].options.signal
  const connection=requests.at(-1).options.signal
  assert.notEqual(initial,connection)
  for(const {options,path} of requests){
    assert.equal(options.headers['X-Mobile-Request'],'1')
    assert.equal(options.method??'GET','GET')
    assert.equal(options.body,undefined)
    assert.equal(options.signal,path.startsWith(shared+'/')?connection:initial)
  }
})

for(const [name,options,expected] of [
  ['empty list',{},true],
  ['unavailable workspace',{workspace:{...session,available:false}},false],
  ['missing generation',{workspace:{...session,generation:''}},false],
  ['changed generation',{list:new Response(null,{status:409})},false],
  ['malformed list',{list:{threads:{}}},false],
  ['unmanaged service',{managed:false},false],
  ['wrong release asset',{asset:'old'},false],
  ['legacy Windows',{owner:{host:'Windows',generation:'owner'}},true],
  ['shared Mac',{owner:{...windows,host:'Mac'}},true]
]){
  test(name,async t=>{
    const {run,requests}=setup(t,options)
    assert.equal(await run(),expected)
    if(options.owner||options.asset||options.managed===false)
      assert.ok(requests.every(r=>!r.path.startsWith(shared)))
  })
}

test('private route checks do not fetch conversation data',async t=>{
  const {run,requests}=setup(t)
  assert.equal(await run('https://relay.invalid'),true)
  assert.ok(requests.every(r=>!r.path.startsWith(shared)))
})
