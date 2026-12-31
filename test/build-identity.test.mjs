import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {sourceId,deploymentInfo} from '../src/build-identity.mjs'

test('source identity ignores checkout line endings but tracks nested code changes',t=>{
  const root=mkdtempSync(join(tmpdir(),'build-id-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'routes'))
  const file=join(root,'routes','api.mjs')
  writeFileSync(file,'a\r\n')
  const before=sourceId(root)
  writeFileSync(file,'a\n')
  assert.equal(sourceId(root),before)
  writeFileSync(file,'b\n')
  assert.notEqual(sourceId(root),before)
})

test('live shell and loaded backend remain distinguishable across a web-only switch',async()=>{
  const base='a'.repeat(40),backend='123456789abc'
  let body='<script src="/assets/index-12345678.js"></script><link href="/assets/index-abcdefgh.css">'
  const serve=async()=>({status:200,body})
  assert.deepEqual(await deploymentInfo(serve,backend),{backend,web:'12345678.abcdefgh'})
  body+='<meta name="tailagent-build" content="'+base+'-dirty:bbbbbbbbbbbb">'
  assert.deepEqual(await deploymentInfo(serve,backend),{
    backend,web:'12345678.abcdefgh',base,modified:true,expectedBackend:'bbbbbbbbbbbb'
  })
  assert.deepEqual(await deploymentInfo(async()=>{throw Error()},backend),{backend})
})
