import test from 'node:test'
import assert from 'node:assert/strict'
import {discoverPlatforms} from '../src/platform-discovery.mjs'

const bundled='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const options={platform:'darwin',home:'/Users/test',env:{PATH:'/workspace/bin',HOME:'/Users/test'}}

test('discovers bundled DeepSeek ACP with a fixed system PATH',async()=>{
  const found=await discoverPlatforms({...options,available:async file=>file===bundled})
  assert.deepEqual(found.deepseek,{
    executable:bundled,acpArgs:['--profile','acp'],
    env:{HOME:'/Users/test',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}
  })
})

test('keeps existing dsh priority and ignores workspace PATH',async()=>{
  const legacy='/Users/test/.local/bin/dsh'
  const found=await discoverPlatforms({...options,available:async file=>[legacy,bundled].includes(file)})
  assert.equal(found.deepseek.executable,legacy)
  const missing=await discoverPlatforms({...options,available:async file=>file==='/workspace/bin/dsh'})
  assert.equal(missing.deepseek,undefined)
})
