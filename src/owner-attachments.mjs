import {basename} from 'node:path'
import {isUploadedPath,verifiedDocuments,withFiles} from './attachment-text.mjs'
import {assistantPictures} from './assistant-previews.mjs'
import {validateFiles} from './uploads.mjs'

export function validateOwnerFiles(files){
  if(files===undefined)return
  try{validateFiles(files)}
  catch(error){throw Object.assign(error,{publicMessage:error.message})}
}

export async function prepareInput(store,id,{clientId,text,files},recheck){
  const input=[]
  if(!files?.length)return {input:[{type:'text',text,text_elements:[]}]}
  let upload
  try{upload=await store.save(id,clientId,files)}
  catch(error){throw Object.assign(error,{publicMessage:error.message,uncertain:error.statusCode===409})}
  const discard=async()=>{
    try{await upload.discard()}catch{ /* Preserve the original submission outcome. */ }
  }
  try{
    const documents=[]
    for(const {name,path,image} of upload.attachments){
      if(image)input.push({type:'localImage',path})
      else documents.push({name,path})
    }
    const body=withFiles(text,documents)
    if(body.trim())input.unshift({type:'text',text:body,text_elements:[]})
    await recheck()
    return {input,discard}
  }catch(error){
    await discard()
    throw error
  }
}

// Keep image-only receipts visible without exposing host paths or publishing arbitrary images.
export async function ownerItems(view,turn,id,publish){
  const items=new Map()
  // A duplicate ID cannot identify which original item passed visibility checks.
  for(const item of turn.items)items.set(item?.id,items.has(item?.id)?undefined:item)
  const visible=[]
  for(const entry of view.items){
    const item=items.get(entry.id)
    if(entry.kind==='user'&&entry.clientId&&item?.type==='userMessage'){
      if(publish&&item.clientId===entry.clientId&&!item.hidden&&!item.restricted&&!turn.hidden&&!turn.restricted){
        for(const [index,{name,path}] of verifiedDocuments(entry).entries()){
          if(!/\.(diff|patch)$/i.test(name))continue
          entry.diffPreviews??={}
          entry.diffPreviews[index]=publish(item.id,{diff:true,uploadClientId:entry.clientId.toLowerCase(),path})
        }
      }
      for(const part of item.content){
        if(!['image','localImage'].includes(part?.type))continue
        let name='图片'
        if(part.type==='localImage'&&isUploadedPath(part.path,id.toLowerCase(),entry.clientId.toLowerCase())){
          const filename=basename(part.path)
          if(/^[1-6]-[^\\/:]+\.(png|jpe?g|webp|gif)$/.test(filename)){
            name=filename.slice(2)
            if(publish&&item.clientId===entry.clientId){
              entry.uploadPreviews??={}
              entry.uploadPreviews[entry.files?.length??0]=publish(item.id,{uploadClientId:entry.clientId.toLowerCase(),path:part.path})
            }
          }
        }
        entry.files??=[]
        entry.files.push(name)
      }
    }
    if(publish&&item?.type==='agentMessage'&&!entry.automation&&entry.text&&
       (entry.kind==='answer'||entry.kind==='progress')){
      const pictures=await assistantPictures(id,entry.text)
      if(pictures.length)entry.assistantPreviews=pictures.map(({name,source,path})=>({
        name,source,token:publish(item.id,{assistant:true,source,path})
      }))
    }
    if(entry.text||entry.questions?.length||entry.files?.length)visible.push(entry)
  }
  view.items=visible
}
