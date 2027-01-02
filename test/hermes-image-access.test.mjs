import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtemp,realpath,rm,readdir,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir,homedir} from 'node:os'

const owner='a'.repeat(43),other='b'.repeat(43),inputId='a'.repeat(32)
const base='/platforms/hermes'
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRZsAAAAASUVORK5CYII=','base64')
const files=[new File(['doc'],'hello.txt'),new File([image],'x.png',{type:'image/png'})]
const access={authorize:async()=>{}}
for(const dir of ['src','platform-companion/src']){
  const {createPlatforms}=await import('../'+dir+'/platforms.mjs')
  const {createHermesImages}=await import('../'+dir+'/hermes-images.mjs')
  const {createUploadStore}=await import('../'+dir+'/uploads.mjs')
  test(dir+' archived image requires fresh membership, identity, and an exact submitted row after restart',async t=>{
    const root=await mkdtemp(join(await realpath(process.platform==='win32'?homedir():tmpdir()),'image-access-'))
    t.after(()=>rm(root,{recursive:true,force:true}))
    let rows=[],nativeScope='1'.repeat(64),verified=true,sends=0,denySave=false
    async function connect(principal=owner){
      const store=createHermesImages({root:join(root,'copies')})
      if(denySave)store.save=async()=>{throw Error('full')}
      const api=createPlatforms({home:root,workspace:root,imageStore:store,
        uploadStore:createUploadStore({root:join(root,'uploads')}),discover:async()=>({hermes:{desktop:{}}}),
        makeClient:()=>({start:async()=>({protocolVersion:1,imageArchive:true}),close:async()=>{},
          async request(method,args){
            if(method==='catalog')return {rows:[{sessionId:'one',title:'One'},{sessionId:'two',title:'Two'}]}
            if(method==='imageScope')return {scope:nativeScope}
            if(method==='imageCapability')return {native:true}
            if(['open','read','older'].includes(method))return {sessionId:args.sid,messages:rows,running:false,revision:1}
            if(method==='verifyImage'){
              assert.equal(args.admission,'receipt1')
              assert.equal(args.inputId,inputId)
              assert.equal(args.canonical,'one')
              return {verified}
            }
            if(method==='send'){
              sends++
              const text=args.text+'\n@image:"/private profile/documents/native-inputs/'+'b'.repeat(64)+'/upload_fixture.png"'
              const digest=createHash('sha256').update(text).digest('hex')
              rows=[{role:'user',text},{role:'user',text,imageProof:{inputId,digest,rowId:12,edge:null}}]
              return {sessionId:args.sid,messages:[],revision:2,submittedAdmission:'receipt1',imageSubmission:inputId,imageDigests:[createHash('sha256').update(args.text).digest('hex'),digest,'f'.repeat(64)]}
            }
            throw Error(method)
          }})})
      t.after(()=>api.close())
      const call=(path,body,a=access)=>api.request(path,body,principal,undefined,a)
      const list=await call(base,{action:'connect'})
      const {epoch}=list,path=base+'/'+list.rows[0].id,path2=base+'/'+list.rows[1].id
      const op=(action,data={},a=access,target=path)=>call(target,{action,epoch,...data},a)
      const inventory=()=>op('imageInventory',{},access,base)
      const opened=await op('open')
      return {call,op,path,path2,opened,inventory,epoch,list,close:()=>api.close()}
    }
    const first=await connect()
    assert.equal(first.list.imageArchive,true)
    const sent=await first.op('send',{files,revision:1,text:'hi'})
    assert.equal(sent.imageWarning,undefined)
    assert.ok(!JSON.stringify(sent).includes('imageSubmission'))
    assert.ok(!JSON.stringify(sent).includes('imageDigests'))
    assert.equal((await first.inventory()).batches.length,1)
    const old=(await first.call(first.path)).messages[1].attachmentReceipt.items[1].imageToken
    assert.ok(old)
    await first.close()
    const cross=await connect(other)
    assert.equal((await cross.inventory()).batches.length,0)
    assert.ok(!JSON.stringify(cross.opened).includes('imageToken'))
    await cross.close()
    const original=rows[1].imageProof.digest
    for(const digest of [createHash('sha256').update(rows[1].text.split('\n@image:')[0]).digest('hex'),'f'.repeat(64)]){
      rows[1].imageProof.digest=digest
      const changed=await connect()
      assert.equal(changed.opened.messages[1].attachmentReceipt,undefined)
      await changed.close()
    }
    rows[1].imageProof.digest=original
    const second=await connect()
    const {path,path2,call,op,opened}=second
    assert.ok(!JSON.stringify(opened).includes(inputId))
    for(const view of [opened,await call(path,undefined,{...access,proxy:true})]){
      assert.equal(view.messages[1].text,'hi\n附件 · hello.txt\n附件 · x.png')
      assert.ok(!JSON.stringify(view).includes('native-inputs'))
    }
    assert.equal(opened.messages[0].attachmentReceipt,undefined)
    const {items,key}=opened.messages[1].attachmentReceipt
    assert.equal(items[0].imageToken,undefined)
    const token=items[1].imageToken
    assert.ok(token&&token!==old)
    assert.equal((await call(path)).messages[1].attachmentReceipt.items[1].imageToken,token)
    assert.deepEqual(await op('imageRead',{token}),{mime:'image/png',data:image.toString('base64')})
    assert.ok((await op('older',{cursor:'next'})).messages[1].attachmentReceipt.items[1].imageToken)
    const proxy={...access,proxy:true}
    assert.ok(!JSON.stringify(await call(path,undefined,proxy)).includes('imageProof'))
    assert.ok(!JSON.stringify(await call(path,undefined,proxy)).includes(key))
    await assert.rejects(op('imageRead',{token:old}))
    await assert.rejects(op('imageRead',{token,epoch:first.epoch}))
    await assert.rejects(op('imageRead',{token},proxy))
    await assert.rejects(op('imageRead',{token},access,path2))
    await assert.rejects(op('imageRead',{token,path:'/private'}))
    await assert.rejects(op('imageInventory',{},proxy,base))
    const another=await op('open',{},access,path2)
    assert.ok(!JSON.stringify(another).includes('imageToken'))
    let checks=0
    await assert.rejects(op('imageRead',{token},{authorize:async()=>{if(++checks===2)throw Object.assign(Error('revoked'),{publicMessage:'revoked',statusCode:403})}}),/revoked/)
    nativeScope='2'.repeat(64)
    await assert.rejects(op('imageRead',{token}))
    nativeScope='1'.repeat(64)
    verified=false
    await assert.rejects(op('imageRead',{token}))
    assert.equal((await call(path)).messages[1].attachmentReceipt,undefined)
    verified=true
    rows.push(rows[1])
    assert.ok(!JSON.stringify(await call(path)).includes('imageToken'))
    rows.pop()
    assert.deepEqual((await second.inventory()).batches.map(b=>b.count),[1])
    const [scope]=await readdir(join(root,'copies'))
    await unlink(join(root,'copies',scope,key,'1.bin'))
    const {ticket,batches}=await second.inventory()
    assert.deepEqual(batches.map(b=>b.count),[0])
    const clear=(keys,a=access)=>op('imageRemove',{ticket,keys},a,base)
    await assert.rejects(clear([randomUUID()]))
    await assert.rejects(clear([key],proxy))
    assert.deepEqual(await clear([key]),{removed:1})
    await assert.rejects(clear([key]))
    await assert.rejects(op('imageRead',{token}))
    assert.deepEqual((await second.inventory()).batches,[])
    await second.close()
    denySave=true
    const third=await connect()
    assert.match((await third.op('send',{files,text:'hi',revision:1})).imageWarning,/无需重发/)
    assert.equal(sends,2)
  })
}
