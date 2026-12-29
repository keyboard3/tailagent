import {constants,lstatSync,openSync,closeSync,fstatSync,readSync} from 'node:fs'
import {isAbsolute,join,parse,resolve,sep} from 'node:path'
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads'
import * as zlib from 'node:zlib'

const MiB=1024*1024
const decoder=new TextDecoder('utf-8',{fatal:true})
const maxText=800000

// DeepSeek's JSONL store encodes UTF-16 code units, including surrogate pairs.
function escapeUnit(ch){
  return '~'+ch.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0')
}

function location(root,{sessionId,cwd}){
  if(typeof sessionId!=='string'||!sessionId||sessionId.length>255||
    typeof cwd!=='string'||cwd.length>1024||!isAbsolute(cwd)||/^[\\/]{2}/.test(cwd)||
    /[\x00-\x1f]/.test(sessionId+cwd))return
  const id=sessionId.replace(/[^a-zA-Z0-9._-]/g,escapeUnit)
  if(id==='.'||id==='..'||id.endsWith('.')||id.length>255)return
  const key=cwd.replace(/[\\/:]+/g,'-').replace(/[^a-zA-Z0-9._-]/g,escapeUnit)
  const project='--'+(key.replace(/^-+/,'')||'root').slice(0,251)+'--'
  const dir=join(root,'sessions',project,id)
  // Reject links in every component, including the configured home itself.
  let path=parse(dir).root
  for(const part of dir.slice(path.length).split(sep)){
    path=join(path,part)
    if(!lstatSync(path).isDirectory())return
  }
  for(const version of [4,3]){
    const file=join(dir,`session.v${version}.jsonl.zstd`)
    const stat=lstatSync(file,{bigint:true,throwIfNoEntry:false})
    if(!stat)continue
    if(!stat.isFile()||stat.nlink!==1n||!stat.size)return
    return {file,version,size:Number(stat.size),mtime:Number(stat.mtimeNs/1000000000n),signature:signature(stat)}
  }
}

function signature(stat){
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,stat.nlink].join(':')
}

// Desktop archives are a visibility filter, not a source of ACP membership.
// Keep the last complete snapshot while Desktop replaces its workspace file.
export function createDeepSeekArchive(root){
  const dir=join(root,'storages')
  const file=join(dir,'workspace.json')
  let previous,ids=new Set()
  return ()=>{
    try{
      if(!lstatSync(root).isDirectory()||!lstatSync(dir).isDirectory())return ids
      const stat=lstatSync(file,{bigint:true})
      if(!stat.isFile()||stat.nlink!==1n||!stat.size||stat.size>8*MiB)return ids
      const stamp=signature(stat)
      if(stamp===previous)return ids
      const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0))
      try{
        if(signature(fstatSync(fd,{bigint:true}))!==stamp)return ids
        const bytes=Buffer.alloc(Number(stat.size))
        if(readSync(fd,bytes,0,bytes.length,0)!==bytes.length||signature(fstatSync(fd,{bigint:true}))!==stamp)return ids
        const archived=JSON.parse(decoder.decode(bytes))?.global?.archivedSessionIds
        if(Array.isArray(archived)&&archived.every(id=>typeof id==='string')){
          ids=new Set(archived)
          previous=stamp
        }
      }finally{closeSync(fd)}
    }catch{ /* Missing on CLI-only installations or temporarily being rewritten. */ }
    return ids
  }
}

function load(root,row,source,size){
  const {file}=source
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0))
  try{
    if(signature(fstatSync(fd,{bigint:true}))!==source.signature)return
    const data=Buffer.allocUnsafe(size)
    let offset=0
    while(offset<size){
      const count=readSync(fd,data,offset,size-offset,offset)
      if(!count)return
      offset+=count
    }
    const current=location(root,row)
    if(current?.file===file&&current.signature===source.signature)return data
  }finally{closeSync(fd)}
}

function visible(event){
  const user=event.type==='user/message'
  if(!user&&event.type!=='assistant/message')return
  const message=user?event.data:event.data?.message
  if(message?.role!==(user?'user':'assistant')||message.source?.kind!==(user?'user':'model')||
    !Array.isArray(message.content)||event.hidden||event.data.hidden||message.hidden||message.source.hidden)return
  const text=message.content.filter(part=>part?.type==='text'&&!part.hidden&&typeof part.text==='string')
    .map(part=>part.text).join('')
  if(text)return {role:user?'user':'answer',text}
}

function parseLog(data,row,version,detail,budget,prefix){
  const meta={}
  const messages=[]
  let offset=0,seq=0,header=false,partial=false,chars=0
  while(offset<data.length){
    if(--budget.frames<0||budget.output<=0||data.length-offset<4||data.readUInt32LE(offset)!==0xfd2fb528)return
    let frame
    try{
      frame=zlib.zstdDecompressSync(data.subarray(offset),{
        info:true,maxOutputLength:Math.min(24*MiB,budget.output),
        params:{[zlib.constants.ZSTD_d_windowLogMax]:23}
      })
    }catch{
      // The metadata prefix can end inside a frame.
      if(prefix&&header)return meta
      return
    }
    const {buffer,engine}=frame
    if(!engine.bytesWritten||engine.bytesWritten>data.length-offset||buffer.at(-1)!==10){
      if(prefix&&header)return meta
      return
    }
    offset+=engine.bytesWritten
    budget.output-=buffer.length
    // Limit line allocation even for malformed frames made entirely of newlines.
    const lines=decoder.decode(buffer).slice(0,-1).split('\n',budget.events+2)
    if(!header){
      if(lines.length!==1||buffer.length>65536)return
      const head=JSON.parse(lines[0])
      if(head?.type!=='session'||head.version!==version||head.id!==row.sessionId||head.cwd!==row.cwd||
        head.delegationDepth!==0||head.parentSession!==undefined||head.origin!==undefined||
        typeof head.isSeeded!=='boolean'||!Number.isSafeInteger(head.createdAt)||head.createdAt<0)return
      meta.updatedAt=Math.floor(head.createdAt/1000)
      header=true
      continue
    }
    for(const line of lines){
      if(--budget.events<0)return
      const event=JSON.parse(line)
      if(typeof event?.type!=='string'||event.type==='session'||event.seq!==seq++||
        !Number.isSafeInteger(event.time)||event.time<0)return
      meta.updatedAt=Math.max(meta.updatedAt,Math.floor(event.time/1000))
      if(event.type==='session/title'&&['user','fallback','provider'].includes(event.data?.source?.kind)&&
        !event.hidden&&!event.data.hidden&&typeof event.data.title==='string'){
        const title=event.data.title.trim().slice(0,120)
        if(title)meta.title=title
      }
      if(!detail)continue
      // DeepSeek's human transcript uses append-origin events. Replacements
      // are model-only copies of prior surface entries.
      if(event.surfaceOp!==undefined&&event.surfaceOp!=='append'&&event.surfaceOp?.op!=='replace')return
      if(event.surfaceOp!=='append'){
        if(event.surfaceOp===undefined&&['user/message','assistant/message'].includes(event.type))partial=true
        continue
      }
      const message=visible(event)
      if(!message)continue
      if(message.text.length>maxText){
        message.text=message.text.slice(-maxText)
        if(/^[\uDC00-\uDFFF]/.test(message.text))message.text=message.text.slice(1)
        partial=true
      }
      messages.push(message)
      chars+=message.text.length
      while(messages.length>400||chars>maxText){
        chars-=messages.shift().text.length
        partial=true
      }
    }
  }
  return detail?{...meta,messages,partial}:meta
}

function scan({root,rows,detail,cache}){
  const result=new Map()
  const budget=detail?{input:32*MiB,output:96*MiB,frames:8192,events:100000}:
    {input:16*MiB,output:64*MiB,frames:4096,events:50000}
  const candidates=[]
  const seen=new Set(),duplicates=new Set()
  for(const row of rows){
    if(seen.has(row?.sessionId))duplicates.add(row?.sessionId)
    seen.add(row?.sessionId)
  }
  for(const row of rows){
    try{
      if(duplicates.has(row?.sessionId))continue
      const source=location(root,row)
      if(!source)continue
      const key=JSON.stringify([row.sessionId,row.cwd,source.file,source.signature])
      if(!detail&&cache.has(key))result.set(row.sessionId,cache.get(key))
      else candidates.push({row,source,key})
    }catch{}
  }
  // A large, actively growing log must not starve smaller sessions.
  candidates.sort((a,b)=>a.source.size-b.source.size)
  for(const {row,source,key} of candidates){
    const prefix=!detail&&source.size>4*MiB
    const size=prefix?Math.min(4*MiB,budget.input):source.size
    if(!size||size>budget.input)continue
    budget.input-=size
    try{
      const data=load(root,row,source,size)
      if(!data)continue
      const value=parseLog(data,row,source.version,detail,budget,prefix)
      if(!value)continue
      // Prefix timestamps may predate recent activity. Cache the full title after opening.
      if(prefix)value.updatedAt=Math.max(value.updatedAt,source.mtime)
      result.set(row.sessionId,value)
      cache.set(key,{title:value.title,updatedAt:value.updatedAt})
    }catch{}
  }
  while(cache.size>512)cache.delete(cache.keys().next().value)
  return {result,cache}
}

if(!isMainThread&&workerData?.deepSeekHistory){
  parentPort.postMessage(scan(workerData))
}

export function createDeepSeekHistory(root){
  let cache=new Map()
  let active=0
  const enabled=typeof zlib.zstdDecompressSync==='function'&&typeof root==='string'&&
    isAbsolute(root)&&!root.includes('\0')&&!/^[\\/]{2}/.test(root)&&!root.split(/[\\/]/).includes('..')
  async function query(rows,detail){
    if(!enabled||!Array.isArray(rows)||!rows.length||active>=2)return new Map()
    active++
    try{
      const requested=rows.slice(0,200).map(row=>({sessionId:row?.sessionId,cwd:row?.cwd}))
      const reply=await new Promise((resolve,reject)=>{
        const worker=new Worker(new URL(import.meta.url),{
          execArgv:[],workerData:{deepSeekHistory:true,root:resolveRoot,rows:requested,detail,cache},
          resourceLimits:{maxOldGenerationSizeMb:192}
        })
        const timer=setTimeout(()=>{void worker.terminate()},detail?10000:5000)
        worker.once('message',resolve)
        worker.once('error',reject)
        worker.once('exit',()=>{
          clearTimeout(timer)
          resolve(undefined)
        })
      })
      if(!reply)return new Map()
      cache=reply.cache
      return reply.result
    }catch{return new Map()}
    finally{active--}
  }
  const resolveRoot=enabled?resolve(root):undefined
  return {
    metadata:rows=>query(rows,false),
    async read(row){
      const result=await query([row],true)
      return result.get(row?.sessionId)
    }
  }
}
