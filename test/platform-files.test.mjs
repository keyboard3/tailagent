import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {readFile,mkdtemp,realpath,rm} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {createPlatforms as main} from '../src/platforms.mjs'
import {createPlatforms as companion} from '../platform-companion/src/platforms.mjs'
import {mobileServer} from '../src/http.mjs'
import {createCompanion} from '../platform-companion/src/server.mjs'
import {createUploadStore} from '../src/uploads.mjs'
import {withFiles} from '../src/attachment-text.mjs'

const id='a'.repeat(43)
const session='/platforms/hermes/'+id
const payload={action:'send',epoch:randomUUID(),revision:1,text:'附件'}
const doc=new File(['hello'],'你好.txt',{type:'text/plain'})
const png=new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRZsAAAAASUVORK5CYII=','base64')],'tiny.png',{type:'image/png'})
function form(data=payload,items=[doc,png]){
  const f=new FormData()
  f.append('payload',JSON.stringify(data))
  for(const item of items)f.append('files',item)
  return f
}

test('standalone companion uses the same attachment checks and picker as the main Relay',async()=>{
  for(const path of ['src/upload-validation.mjs','src/platform-upload.mjs',
      'src/uploads.mjs','src/attachment-text.mjs','src/install-root.mjs','src/windows-files.mjs',
      ...['AttachmentPicker.vue','AttachmentImage.vue','attachments.ts','useOwnerAttachments.ts','OwnerAttachments.vue'].map(f=>'web/src/'+f)]){
    const from=async path=>{
      const url=new URL('../'+path,import.meta.url)
      const source=(await readFile(url,'utf8')).replaceAll('\r\n','\n')
      return source.replace(/import AttachmentPreview from '([^']+)'/,(_,relative)=>
        "import AttachmentPreview from '"+new URL(relative,url).href+"'")
    }
    assert.equal(await from(path),await from('platform-companion/'+path),path)
  }
})

for(const standalone of [false,true]){
  test((standalone?'companion':'main')+' restricts multipart to direct, same-origin, session-specific platform sends',async()=>{
    const calls=[]
    const host=standalone?'pc.sample.ts.net:10444':'127.0.0.1:12345'
    const origin=(standalone?'https://':'http://')+host
    const api=standalone?'/api':'/api/owner'
    const target={async request(path,data){calls.push({path,data});return {ok:true}}}
    let identity=0
    const server=standalone?createCompanion({host,platforms:target,identify:async()=>({key:identity?String(identity++):'one'})}).server:
      mobileServer(null,{owner:target})
    async function send(body,path=session,headers={}){
      const url=api+path
      const request=new Request(origin+url,{method:'POST',body,headers:{origin,'x-mobile-request':'1',...headers}})
      const req=Object.assign(Readable.from([Buffer.from(await request.arrayBuffer())]),{
        url,method:'POST',socket:{remoteAddress:'127.0.0.1',localPort:12345},
        headers:{host,...Object.fromEntries(request.headers)},headersDistinct:{host:[host]}
      })
      return new Promise(resolve=>server.emit('request',req,{
        setHeader(){},writeHead(status){this.status=status},end(body){resolve({status:this.status,data:JSON.parse(body)})}
      }))
    }
    assert.equal((await send(form())).status,200)
    assert.equal(calls[0].path,session)
    assert.deepEqual(calls[0].data.files.map(f=>f.name),['你好.txt','tiny.png'])
    assert.equal(await calls[0].data.files[0].text(),'hello')
    assert.equal((await send(form({...payload,text:''}),session.replace('hermes','deepseek'))).status,200)
    for(const action of ['new','open','cancel','read','older']){
      assert.ok((await send(form({...payload,action}))).status>=400)
    }
    for(const path of ['/platforms/hermes',session+'/2','/via/host'+session])
      assert.ok((await send(form(),path)).status>=400)
    for(const extra of [{images:[{path:'/local/file'}]},{files:[]},{revision:1.5},{text:null}]){
      assert.ok((await send(form({...payload,...extra}))).status>=400)
    }
    assert.equal((await send(form(payload,Array(7).fill(doc)))).status,413)
    assert.equal((await send(form(payload,[new File(['x'],'evil.exe')]))).status,415)
    assert.ok((await send(JSON.stringify({...payload,files:[{path:'no'}]}),session,{'content-type':'application/json'})).status>=400)
    assert.equal((await send(form(),session,{origin:'https://other.invalid'})).status,403)
    if(standalone){
      identity=1
      assert.equal((await send(form())).status,403)
    }
    assert.equal(calls.length,2)
  })
}

async function openPlatform(t,createPlatforms,platform,{native=true,submit,prompts={image:native}}={}){
  // Windows validates every parent ACL, including ancestors of the system temp folder.
  const tempParent=process.platform==='win32'?homedir():tmpdir()
  const root=await mkdtemp(join(await realpath(tempParent),'platform-files-'))
  const desktop=platform==='hermes'
  const sent=[],saved=[]
  const store=createUploadStore({root:join(root,'uploads')})
  const uploadStore={
    async save(...args){
      const result=await store.save(...args)
      saved.push(...result.attachments)
      return result
    }
  }
  const client={
    start:async()=>({protocolVersion:1,agentCapabilities:{loadSession:true,
      sessionCapabilities:{list:{}},promptCapabilities:prompts}}),
    close:async()=>{},
    request:async(method,args)=>{
      if(method==='catalog')return {rows:[{sessionId:'one',title:'Example'}]}
      if(method==='session/list')return {sessions:[{sessionId:'one',cwd:root}]}
      if(method==='open')return {sessionId:'one',messages:[],running:false,revision:1}
      if(method==='session/load')return {}
      if(method==='imageCapability')return {native}
      if(method==='send'||method==='session/prompt'){
        sent.push(args)
        if(submit)return submit()
        if(desktop)return {sessionId:'one',messages:[{role:'user',text:args.text}],revision:2}
        return {stopReason:'end_turn'}
      }
      assert.fail(method)
    }
  }
  const api=createPlatforms({workspace:root,home:root,uploadStore,
    discover:async()=>({[platform]:desktop?{desktop:{}}:{}}),makeClient:()=>client})
  t.after(async()=>{try{await api.close()}finally{await rm(root,{recursive:true,force:true})}})
  const base='/platforms/'+platform
  const {rows,epoch}=await api.request(base,{action:'connect'},'owner')
  const path=base+'/'+rows[0].id
  const view=await api.request(path,{action:'open',epoch},'owner')
  assert.equal(view.attachments,true)
  const data={epoch,revision:view.revision,text:'',action:'send',files:[png]}
  return {api,path,data,sent,saved,desktop}
}

for(const [name,createPlatforms] of Object.entries({main,companion})){
  for(const platform of ['hermes','deepseek']){
    const label=name+' '+platform
    test(label+' checks file bytes, permission and revision before native image dispatch',async t=>{
      const {api,path,data,sent,saved,desktop}=await openPlatform(t,createPlatforms,platform)
      await assert.rejects(api.request(path,data,'other'),{statusCode:403})
      await assert.rejects(api.request(path,{...data,revision:0,files:[doc]},'owner'))
      await assert.rejects(api.request(path,{...data,files:[doc,new File(['wrong'],'x.png')]},'owner'),{statusCode:415})
      await assert.rejects(api.request(path,data,'owner',async()=>{throw Object.assign(Error(),{statusCode:403,publicMessage:'权限变化'})}),{statusCode:403})
      assert.equal(sent.length,0)
      assert.equal(saved.length,0)
      let rechecks=0
      const result=await api.request(path,{...data,images:[{path:'/untrusted'}]},'owner',async()=>{rechecks++})
      assert.equal(rechecks,1)
      assert.equal(sent.length,1)
      const b64=Buffer.from(await png.arrayBuffer()).toString('base64')
      if(desktop)assert.deepEqual(sent[0].images,[{mime:'image/png',data:b64}])
      else assert.deepEqual(sent[0].prompt[1],{type:'image',mimeType:'image/png',data:b64})
      assert.match(result.messages[0].text,/tiny[.]png/)
      assert.ok(!JSON.stringify(result).includes(b64))
      await new Promise(r=>setImmediate(r))
    })

    test(label+' rejects ambiguous image capabilities without sending or saving files',async t=>{
      const {api,path,data,sent,saved}=await openPlatform(t,createPlatforms,platform,{native:'true'})
      await assert.rejects(api.request(path,{...data,files:[doc,png]},'owner'),{statusCode:503})
      assert.equal(sent.length,0)
      assert.equal(saved.length,0)
    })

    if(platform==='deepseek')test(label+' uses local images when the ACP image capability is omitted',async t=>{
      const {api,path,data,sent,saved}=await openPlatform(t,createPlatforms,platform,{prompts:{}})
      await api.request(path,data,'owner')
      assert.equal(sent.length,1)
      assert.equal(saved.length,1)
      assert.equal(sent[0].prompt.length,1)
      assert.equal(sent[0].prompt[0].text,withFiles('附件 · tiny.png',saved))
    })

    for(const native of [true,false]){
      test(label+(native?' sends native images alongside local documents':' stores both images and documents locally'),async t=>{
        const {api,path,data,sent,saved,desktop}=await openPlatform(t,createPlatforms,platform,{native})
        const files=[doc,png]
        const result=await api.request(path,{...data,text:payload.text,files,images:[{path:'/untrusted'}]},'owner',async()=>{
          assert.equal(sent.length,0)
          assert.equal(await readFile(saved[0].path,'utf8'),'hello')
        })
        assert.equal(sent.length,1)
        const local=native?[doc]:files
        assert.deepEqual(saved.map(a=>a.name),local.map(file=>file.name))
        for(const [i,file] of local.entries()){
          assert.deepEqual(await readFile(saved[i].path),Buffer.from(await file.arrayBuffer()))
        }
        const display=[payload.text,'附件 · 你好.txt','附件 · tiny.png'].join('\n')
        const text=withFiles(display,saved)
        const b64=Buffer.from(await png.arrayBuffer()).toString('base64')
        if(desktop){
          assert.equal(sent[0].text,text)
          assert.deepEqual(sent[0].images,native?[{mime:'image/png',data:b64}]:undefined)
        }else{
          const blocks=native?[{type:'image',mimeType:'image/png',data:b64}]:[]
          assert.deepEqual(sent[0].prompt,[{type:'text',text},...blocks])
        }
        assert.ok(!JSON.stringify(sent[0]).includes('/untrusted'))
        assert.equal(result.messages[0].text,display)
      })
    }

    test(label+' removes staged files if permission changes before submission',async t=>{
      const {api,path,data,sent,saved}=await openPlatform(t,createPlatforms,platform)
      await assert.rejects(api.request(path,{...data,files:[doc]},'owner',async()=>{
        assert.equal(await readFile(saved[0].path,'utf8'),'hello')
        throw Object.assign(Error(),{statusCode:403,publicMessage:'权限变化'})
      }),{statusCode:403})
      assert.equal(sent.length,0)
      await assert.rejects(readFile(saved[0].path),{code:'ENOENT'})
    })

    for(const outcome of ['rejected','unknown']){
      test(label+' handles local files after a '+outcome+' submission',async t=>{
        const submit=()=>{
          if(outcome==='unknown')throw Error('connection lost')
          if(platform==='hermes')return {refusal:'permission_denied'}
          throw Object.assign(Error('not sent'),{dispatched:false})
        }
        const {api,path,data,sent,saved,desktop}=await openPlatform(t,createPlatforms,platform,{submit})
        const request=api.request(path,{...data,files:[doc]},'owner')
        if(desktop)await assert.rejects(request)
        else{
          let view=await request
          for(let i=0;view.running&&i<100;i++){
            await delay(10)
            view=await api.request(path,undefined,'owner')
          }
          assert.equal(view.stop,outcome==='unknown'?'unknown':'not_sent')
        }
        assert.equal(sent.length,1)
        assert.equal(saved.length,1)
        if(outcome==='unknown')assert.equal(await readFile(saved[0].path,'utf8'),'hello')
        else await assert.rejects(readFile(saved[0].path),{code:'ENOENT'})
      })
    }
  }
}
