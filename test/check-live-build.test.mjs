import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {checkLiveBuild} from '../scripts/check-live-build.mjs'

async function fixture(t){
  const dist=await mkdtemp(join(tmpdir(),'relay-build-check-'))
  t.after(()=>rm(dist,{recursive:true,force:true}))
  await mkdir(join(dist,'assets'))
  const html='<script type="module" src="/assets/index-a.js"></script><link rel="stylesheet" href="/assets/index-b.css">'
  const files={'/':html,'/assets/index-a.js':'web','/assets/index-b.css':'styles','/sw.js':'worker'}
  for(const [path,data] of Object.entries(files)){
    await writeFile(join(dist,path==='/'?'index.html':path.slice(1)),data)
  }
  const ok={runtime:'ready',assistant:'ready',network:'ready',https:'ready'}
  const routes={...files,'/api/owner/status':{local:true,host:'Mac'},'/api/first-connection':ok}
  const calls=[]
  const run=()=>checkLiveBuild(dist,async (url,options)=>{
    const {pathname,origin}=new URL(url)
    calls.push([origin,pathname,options.method,options.redirect,options.headers['X-Mobile-Request']])
    const data=routes[pathname]
    if(data===undefined)throw Error('unavailable')
    return typeof data==='string'?new Response(data):Response.json(data)
  })
  return {run,routes,calls}
}

test('an unmanaged Mac can verify a local build without credentials or maintenance access',async t=>{
  const {run,calls}=await fixture(t)
  assert.deepEqual(await run(),{js:true,css:true,worker:true,local:true,connection:true})
  assert.deepEqual(calls.map(c=>c[1]),['/','/assets/index-a.js','/assets/index-b.css','/sw.js',
    '/api/owner/status','/api/first-connection'])
  for(const [origin,,method,redirect,header] of calls){
    assert.deepEqual([origin,method,redirect,header],['http://127.0.0.1:4327','GET','error','1'])
  }
})

test('a changed entry, stale bytes and missing worker fail independently without following online paths',async t=>{
  const {run,routes,calls}=await fixture(t)
  routes['/']=routes['/'].replace('index-a.js','index-old.js')
  routes['/assets/index-b.css']='old'
  delete routes['/sw.js']
  assert.deepEqual(await run(),{js:false,css:false,worker:false,local:true,connection:true})
  assert.equal(calls.some(c=>c[1].endsWith('.js')&&c[1]!=='/sw.js'),false)
})

test('connection readiness is separate from matching web assets and requires a local owner',async t=>{
  const {run,routes,calls}=await fixture(t)
  routes['/api/first-connection'].https='tls'
  assert.deepEqual(await run(),{js:true,css:true,worker:true,local:true,connection:false})
  calls.length=0
  routes['/api/owner/status'].local=false
  assert.deepEqual(await run(),{js:true,css:true,worker:true,local:false,connection:false})
  assert.equal(calls.some(c=>c[1]==='/api/first-connection'),false)
})
