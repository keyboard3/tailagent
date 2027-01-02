import {createHash,randomUUID} from 'node:crypto'
import {describeFiles} from './upload-validation.mjs'

const sha=value=>createHash('sha256').update(value).digest('hex')
const hex=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
const reject=(publicMessage='图片或授权已变化，请重新打开会话核对。',statusCode=403)=>{
  throw Object.assign(new Error(publicMessage),{publicMessage,statusCode})
}
export const imageActions=new Set(['imageRead','imageInventory','imageRemove'])
export function validateImageAction(name,id,version,data){
  const allowed={imageInventory:[],imageRemove:['keys','ticket'],imageRead:['token']}[data.action]
  if(name!=='hermes'||version!==undefined||!!id!==(data.action==='imageRead')||
     Object.keys(data).some(k=>!['action','epoch',...allowed].includes(k)))
    reject('无效的图片操作。',400)
}

// Only the verified host/account and the local gateway identity survive a reconnect.
// Browser references and cleanup confirmations are scoped to this one connection.
export async function imageArchive(p,store){
  const identity=(await p.client.request('imageScope',{}))?.scope
  if(!hex(identity))return
  const scope=sha(JSON.stringify([p.scope,identity]))
  const grants=new Map(),tickets=new Map()
  // Cache metadata only. The file, live row and authority are read anew on every click.
  let catalog
  function catalogRecords(){
    if(!catalog)catalog=store.list(scope).catch(error=>{catalog=undefined;throw error})
    return catalog
  }
  const validSession=(id,session)=>session&&p.sessions.get(id)===session&&p.rows.has(id)&&
    !p.rows.get(id).channel&&!p.channels.has(id)&&!p.dead
  async function check(authorize){
    if(p.dead||(await p.client.request('imageScope',{}))?.scope!==identity)reject()
    await authorize()
    if(p.dead)reject()
  }
  async function save(id,receipt,files,input,result,authorize){
    if(!describeFiles(files).some(entry=>entry.format))return
    const session=p.sessions.get(id)
    const inputId=result.imageSubmission
    if(!validSession(id,session)||!session.canonical||typeof inputId!=='string'||!/^[a-f0-9]{32}$/.test(inputId))reject()
    // A bare caption cannot prove that native image references are still present.
    const original=sha(input.text)
    const digests=input.images.length
      ?[...new Set(result.imageDigests??[])].filter(value=>value!==original)
      :[original]
    if(!digests.length||!digests.every(hex)||digests.length>8)reject()
    await check(authorize)
    if(!validSession(id,session))reject()
    await store.save(scope,{...receipt,canonical:session.canonical,inputId,admission:result.submittedAdmission,digests},files)
    catalog=undefined
  }
  async function verify(grant){
    const {id,session,proof,record}=grant
    if(!validSession(id,session)||session.canonical!==record.canonical)return false
    const result=await p.client.request('verifyImage',{sid:p.rows.get(id).sessionId,canonical:session.canonical,
      scope:identity,admission:record.admission,inputId:record.inputId,rowId:proof.rowId,digest:proof.digest,edge:proof.edge})
    return result?.verified===true&&validSession(id,session)
  }
  async function project(id,messages,proofs,authorize){
    const session=p.sessions.get(id)
    if(!validSession(id,session)||!proofs.some(Boolean))return
    const records=new Map()
    for(const record of await catalogRecords()){
      if(record.canonical!==session.canonical)continue
      records.set(record.inputId,records.has(record.inputId)?null:record)
    }
    const additions=[]
    for(const [i,proof] of proofs.entries()){
      const record=records.get(proof?.inputId),message=messages[i]
      if(!record||message.role!=='user'||!record.digests.includes(proof.digest)||
        !Number.isSafeInteger(proof.rowId)||proof.rowId<=0||proofs.some((x,j)=>i!==j&&x?.inputId===proof.inputId)||
        (message.attachmentReceipt&&message.attachmentReceipt.key!==record.key))continue
      const grant={id,session,proof,record}
      if(!await verify(grant))continue
      if(!additions.length)await authorize()
      if(!await store.bind(scope,record.key,proof.rowId,proof.digest))continue
      additions.push({message,grant})
    }
    if(!additions.length)return
    await authorize()
    if(!validSession(id,session))return
    // Keep an open viewer mounted when an unrelated response updates the transcript.
    const signature=({id,record,proof},index)=>JSON.stringify([id,record.key,proof.rowId,proof.digest,proof.edge,index])
    const existing=new Map()
    for(const [token,g] of grants)if(g.session===session)existing.set(signature(g,g.index),token)
    for(const {message,grant} of additions){
      const {record}=grant
      const items=record.items.map(({name,mode},index)=>{
        if(!record.indices.includes(index))return {name,mode}
        const imageToken=existing.get(signature(grant,index))??randomUUID()
        grants.delete(imageToken)
        grants.set(imageToken,{...grant,index})
        if(grants.size>4096)grants.delete(grants.keys().next().value)
        return {name,mode,imageToken}
      })
      message.attachmentReceipt={key:record.key,items}
    }
  }
  async function action(id,data,authorize){
    await check(authorize)
    if(data.action==='imageInventory'){
      catalog=undefined
      const records=await store.list(scope,{cleanup:true})
      await authorize()
      const ticket=randomUUID()
      tickets.set(ticket,{expires:Date.now()+300000,keys:new Set(records.map(r=>r.key))})
      if(tickets.size>16)tickets.delete(tickets.keys().next().value)
      return {ticket,batches:records.map(({key,createdAt,indices,bytes})=>({key,createdAt,count:indices.length,bytes}))}
    }
    if(data.action==='imageRemove'){
      const {keys,ticket}=data,inventory=tickets.get(ticket)
      if(!inventory||inventory.expires<=Date.now()||!Array.isArray(keys)||!keys.length||
         new Set(keys).size!==keys.length||keys.some(k=>!inventory.keys.has(k)))reject('清理清单已失效，请重新选择。',409)
      tickets.delete(ticket)
      const selected=new Set(keys)
      catalog=undefined
      const removed=await store.remove(scope,keys)
      for(const [token,grant] of grants)if(selected.has(grant.record.key))grants.delete(token)
      tickets.clear()
      await authorize()
      return {removed}
    }
    const grant=grants.get(data.token)
    if(!grant||grant.id!==id||!validSession(id,grant.session))reject()
    const {mime,data:bytes}=await store.read(scope,grant.record.key,grant.index)
    if(!await verify(grant))reject()
    await authorize()
    if(!validSession(id,grant.session)||!grants.has(data.token))reject()
    return {mime,data:bytes}
  }
  return {save,project,action}
}

// Hermes places retained media references after the attachment trailer. Strip the
// generated lines before peerText processes the trailer. Never resolve a path.
export function withoutHermesImagePaths(text){
  if(!text.includes('@image:'))return text
  const lines=text.split('\n')
  let end=lines.length
  while(end>0){
    const line=lines[end-1]
    if(!line.startsWith('@image:')||!/[\\/]native-inputs[\\/][0-9a-f]{64}[\\/]upload_[\w.-]+\.(png|jpeg|jpg|gif|webp)[`"']?$/i.test(line))break
    end--
  }
  return end===lines.length?text:lines.slice(0,end).join('\n').trimEnd()
}
