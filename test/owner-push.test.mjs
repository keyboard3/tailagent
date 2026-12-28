import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {createOwnerMode} from '../src/owner-mode.mjs'

test('Web notification scope and pending work follow checked account and controller state',async()=>{
  let account={userId:'user',accountId:'account',sessionId:'session'}
  let checked=0,allowed=true,pause,requests=[]
  const owner=createOwnerMode({
    host:{platform:'win32',writersReleased:async()=>true,inspect:async()=>({running:false,executable:'fixture'})},
    makeClient:()=>({alive:true,start:async()=>{},async close(){this.alive=false}}),
    verify:async()=>{checked++;await pause;return account},
    makeSession:()=>({active:new Map(),list:async()=>({threads:[]}),dispose(){},
      canRelease:async()=>{},pushRequests:()=>requests}),
    platforms:{busy:()=>false,close:async()=>{}}
  })
  const ctx={principal:{key:'principal',recheck:async()=>allowed},setTicket(token){this.token=token}}
  const sync=async()=>{ctx.generation=(await owner.request('/status',undefined,ctx)).generation}
  assert.equal(await owner.pushRequests(),undefined)
  await assert.rejects(owner.pushScope(ctx),{statusCode:403})
  await sync()
  await owner.request('/claim',{generation:ctx.generation},ctx)
  await sync()
  await owner.request('/take',{generation:ctx.generation},ctx)
  await sync()

  const baseline=checked
  assert.equal(await owner.pushRequests(),undefined)
  assert.equal(checked,baseline)
  const scope=await owner.pushScope(ctx)
  assert.match(scope,/^[\w-]{43}$/)
  await assert.rejects(owner.pushScope({...ctx,generation:'stale'}),{statusCode:409})
  await assert.rejects(owner.pushScope({...ctx,linkRequest:true}),{statusCode:403})
  await assert.rejects(owner.pushScope({...ctx,principal:{key:'other',recheck:async()=>true}}),{statusCode:403})
  allowed=false
  await assert.rejects(owner.pushScope(ctx),{statusCode:403})
  allowed=true

  requests=[{key:randomUUID(),kind:'waitingAnswer'}]
  assert.deepEqual(await owner.pushRequests(),{scope,requests})
  account={...account,accountId:'different'}
  await assert.rejects(owner.pushScope(ctx),{statusCode:409})
  assert.equal(await owner.pushRequests(),undefined)
  account={...account,accountId:'account'}

  let resume
  pause=new Promise(resolve=>{resume=resolve})
  const pending=owner.pushRequests()
  await owner.close()
  resume()
  assert.equal(await pending,undefined)
})
