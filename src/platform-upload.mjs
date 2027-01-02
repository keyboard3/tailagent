import {createHash,randomUUID} from 'node:crypto'
import {withFiles} from './attachment-text.mjs'
import {describeFiles,validateFiles,nativeImage} from './upload-validation.mjs'

// Only the direct, session-specific send route accepts binary data.
export async function parsePlatformUpload(bytes,contentType){
  let form, data
  try{
    form=await new Response(bytes,{headers:{'Content-Type':contentType}}).formData()
    const payload=form.getAll('payload')
    if(payload.length!==1||typeof payload[0]!=='string'||Buffer.byteLength(payload[0])>400000)return
    data=JSON.parse(payload[0])
  }catch{return}
  if(!data||data.action!=='send'||typeof data.text!=='string'||data.text.length>60000||
    !Number.isSafeInteger(data.revision)||typeof data.epoch!=='string'||
    Object.keys(data).some(k=>!['action','text','revision','epoch','runId'].includes(k))||
    [...form.keys()].some(k=>k!=='payload'&&k!=='files'))return
  const files=form.getAll('files')
  if(!files.length)return
  validateFiles(files)
  return {...data,files}
}

function uploadError(message,statusCode=400){
  return Object.assign(new Error(message),{publicMessage:message,statusCode})
}

async function acceptsImages(p){
  const native=p.desktop?(await p.client.request('imageCapability',{}))?.native:p.image
  if(typeof native!=='boolean')throw uploadError('无法核对图片能力，未发送。',503)
  return native
}

// Neither platform IDs nor browser-supplied paths may become directory names.
// Reuse the upload store's UUID layout and shared capacity limit.
function uploadBucket(p,id){
  const hex=createHash('sha256').update(JSON.stringify(['platform',p.scope,p.name,id])).digest('hex')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join('-')
}

export async function preparePlatformInput(p,id,data,recheck,store){
  if(data.files===undefined)return {display:data.text,text:data.text}
  if(!Array.isArray(data.files)||!data.files.length)throw uploadError('请选择附件。')
  let upload
  const discard=async()=>{
    try{await upload?.discard()}catch{ /* Keep the original submission outcome. */ }
  }
  try{
    const entries=describeFiles(data.files)
    const native=entries.some(entry=>entry.format)&&await acceptsImages(p)
    const images=[],blocks=[],local=[],receipt=[]
    for(const {file,format,name} of entries){
      if(!native||!format){
        local.push(file)
        receipt.push({name,mode:'path'})
        continue
      }
      const image=await nativeImage(file)
      receipt.push({name,mode:'image'})
      if(p.desktop)images.push(image)
      else blocks.push({type:'image',mimeType:image.mime,data:image.data})
    }
    const display=[data.text.trim()?data.text:'',...entries.map(a=>'附件 · '+a.name)].filter(Boolean).join('\n')
    if(local.length)upload=await store.save(uploadBucket(p,id),randomUUID(),local)
    const text=withFiles(display,upload?.attachments??[])
    await recheck?.()
    return {display,text,images,blocks,receipt,discard}
  }catch(e){
    await discard()
    if(e.publicMessage)throw e
    if(e.statusCode)throw uploadError(e.message,e.statusCode)
    throw uploadError('附件准备失败，未发送。',503)
  }
}

export function rememberAttachmentReceipt(p,id,canonical,key,items){
  const receipts=p.attachmentReceipts??=new Map()
  receipts.set(key,{id,canonical,items})
  if(receipts.size>128)receipts.delete(receipts.keys().next().value)
}

export function projectAttachmentReceipts(p,view){
  const row=p?.rows.get(view.id)
  const session=p?.sessions.get(view.id)
  const receipts=p?.desktop&&!p.dead&&row&&!row.channel&&!view.channel&&session
    ?p.attachmentReceipts:undefined
  const seen=new Set(),duplicates=new Set()
  for(const {attachmentKey} of view.messages){
    if(!receipts?.has(attachmentKey))continue
    if(seen.has(attachmentKey))duplicates.add(attachmentKey)
    seen.add(attachmentKey)
  }
  return view.messages.map(({attachmentKey:key,attachmentReceipt,imageProof,...message})=>{
    const receipt=receipts?.get(key)
    if(receipt&&receipt.id===view.id&&receipt.canonical===session.canonical&&
       !duplicates.has(key)&&message.role==='user'&&typeof message.text==='string'&&message.text.trim())
      message.attachmentReceipt={key,items:receipt.items}
    return message
  })
}
