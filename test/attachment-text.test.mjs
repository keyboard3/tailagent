import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { withFiles, showAttachments, uploadsRoot, isUploadedPath } from '../src/attachment-text.mjs'
const thread = randomUUID(), clientId = randomUUID()
const files = [{name:'示例.pdf',path:join(uploadsRoot,thread,clientId,'1-example.pdf')}]
test('only the originating message projects the attachment trailer to names',async()=>{
  for(const text of ['', '您好\n', '两份文档']){
    const entry = {kind:'user',clientId,text:withFiles(text,files)}
    for(const other of [{...entry,clientId:randomUUID()},{...entry,kind:'answer'},{...entry,text:entry.text+' trailing'}]){
      await showAttachments(other,thread,()=>true)
      assert.equal(other.files,undefined)
    }
    await showAttachments(entry,randomUUID(),()=>true)
    assert.equal(entry.files,undefined)
    await showAttachments(entry,thread)
    assert.equal(entry.files,undefined)
    await showAttachments(entry,thread,()=>true)
    assert.deepEqual(entry.files,['示例.pdf'])
    assert.equal(entry.text,text)
  }
})

test('upload paths bind to their originating thread and message',()=>{
  const path=join(uploadsRoot,thread,clientId,'1.png')
  assert.equal(isUploadedPath(path,thread,clientId),true)
  assert.equal(isUploadedPath(path,randomUUID(),clientId),false)
  assert.equal(isUploadedPath(path,thread,randomUUID()),false)
  assert.equal(isUploadedPath(path,thread,undefined),false)
  assert.equal(isUploadedPath(path+'/../other.png',thread,clientId),false)
})
