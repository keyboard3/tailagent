import {computed, shallowReactive, shallowRef, watch, type Ref} from 'vue'

export type AttachmentReceipt = {key:string; items:{name:string; mode:'image'|'path'; imageToken?:string}[]}
export type ReadImage = (token:string)=>Promise<{mime:string;data:string}>
type Message = {role:string; attachmentReceipt?:AttachmentReceipt}
type Session = {id:string; desktop?:boolean; channel?:string; stop?:string}
type Saved = {session:string; text:string; receipt:AttachmentReceipt; files:File[]}
export type DisplayReceipt = {receipt:AttachmentReceipt; files?:File[]; desktop:boolean}

function valid(r?:AttachmentReceipt):r is AttachmentReceipt{
  return !!r && typeof r.key==='string' && !!r.key && Array.isArray(r.items) &&
    r.items.length>0 && r.items.length<=6 && r.items.every(i=>i&&typeof i.name==='string'&&!!i.name&&
      (i.mode==='image'||i.mode==='path'))
}

// Files never leave the sending page's memory for preview. A receipt is not a file access token.
export function useHermesReceipts(enabled:()=>boolean,epoch:Ref<string>,current:Ref<Session|undefined>,
  transcript:Ref<Message[]>){
  const saved=shallowReactive(new Map<string,Saved>())
  const last=shallowRef<Saved>()
  const imageWarning=shallowRef('')
  const removed=shallowReactive(new Set<string>())
  const direct=computed(()=>!!epoch.value&&enabled()&&!!current.value&&!current.value.channel)
  watch(epoch,()=>removed.clear(),{flush:'sync'})
  watch([epoch,direct],()=>{saved.clear();last.value=undefined;imageWarning.value=''},{flush:'sync'})
  watch(()=>current.value?.id,()=>{last.value=undefined;imageWarning.value=''},{flush:'sync'})
  const counts=computed(()=>{
    const seen=new Map<string,number>()
    if(direct.value&&current.value?.desktop)for(const m of transcript.value){
      const k=m.attachmentReceipt?.key
      if(k)seen.set(k,(seen.get(k)??0)+1)
    }
    return seen
  })
  watch(counts,seen=>{
    if(last.value&&(seen.get(last.value.receipt.key)??0)>1)last.value=undefined
    for(const [key,count] of seen)if(count>1)saved.delete(key)
  })
  function remember(view:Session & {attachmentReceipt?:AttachmentReceipt;imageWarning?:string},files:File[],text:string){
    last.value=undefined
    if(direct.value&&view.desktop&&current.value?.id===view.id&&typeof view.imageWarning==='string')
      imageWarning.value=view.imageWarning
    const receipt=view.attachmentReceipt
    if(!direct.value||current.value?.id!==view.id||!valid(receipt)||receipt.items.length!==files.length||
       receipt.items.some((item,i)=>item.name!==files[i].name))return
    const entry={session:view.id,text,receipt,files:files.slice()}
    if((counts.value.get(receipt.key)??0)>1)return
    // A later transcript rewrite can remove the row binding. Keep the latest receipt separate then.
    last.value=entry
    if(!view.desktop)return
    saved.set(receipt.key,entry)
    // Keep at most two full-size batches or twelve smaller ones.
    let bytes=0, batches=0
    for(const [key,batch] of [...saved].reverse()){
      for(const file of batch.files)bytes+=file.size
      if(++batches>12||bytes>40*1024*1024)saved.delete(key)
    }
  }
  const indexed=computed(()=>{
    const rows=new Map<string,DisplayReceipt>()
    if(!direct.value||!current.value?.desktop)return rows
    for(const m of transcript.value){
      const receipt=m.attachmentReceipt
      if(m.role!=='user'||!valid(receipt)||counts.value.get(receipt.key)!==1)continue
      const entry=saved.get(receipt.key)
      const files=entry?.session===current.value.id&&receipt.items.length===entry.receipt.items.length&&
        receipt.items.every((item,i)=>item.name===entry.receipt.items[i].name&&item.mode===entry.receipt.items[i].mode)
        ?entry.files:undefined
      // The current transcript can still carry tokens from before a local deletion.
      const visible=removed.has(receipt.key)
        ?{key:receipt.key,items:receipt.items.map(({name,mode})=>({name,mode}))}
        :receipt
      rows.set(receipt.key,{receipt:visible,files,desktop:true})
    }
    return rows
  })
  const standalone=computed(()=>{
    const entry=last.value
    if(direct.value&&entry&&current.value?.id===entry.session&&!counts.value.has(entry.receipt.key))
      return {text:entry.text,receipt:entry.receipt,files:entry.files,desktop:!!current.value.desktop}
  })
  function removeCopies(keys:string[]){
    for(const key of keys)removed.add(key)
  }
  return {remember,indexed,standalone,imageWarning,removeCopies,clear:()=>{last.value=undefined;imageWarning.value=''}}
}
