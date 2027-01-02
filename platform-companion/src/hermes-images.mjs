import {createHash} from 'node:crypto'
import {constants} from 'node:fs'
import {lstat,mkdir,open,readdir,rmdir,unlink} from 'node:fs/promises'
import {dirname,join,resolve} from 'node:path'
import {localPath} from './install-root.mjs'
import {describeFiles,fileContents,UploadError} from './upload-validation.mjs'
import {windowsFile,windowsPath} from './windows-files.mjs'

const windows=process.platform==='win32'
const noFollow=process.platform==='darwin'?0x20000000:constants.O_NOFOLLOW
const scopePattern=/^[a-f0-9]{64}$/
const keyPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const manifestPattern=/^[a-f0-9]{64}\.manifest$/
const maxManifest=64*1024
const capacity=1024**3
const maxFiles=10000
const queues=new Map()
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const validId=value=>typeof value==='string'&&value.length<=1024&&value.trim()&&!/[\x00-\x1f]/.test(value)

function check(condition){
  if(!condition)throw new UploadError(400,'图片记录无效。')
}

function validateRecord(record){
  check(record&&typeof record.key==='string'&&keyPattern.test(record.key))
  check(validId(record.canonical)&&validId(record.admission))
  check(typeof record.inputId==='string'&&/^[a-f0-9]{32}$/.test(record.inputId))
  check(Array.isArray(record.digests)&&record.digests.length>=1&&record.digests.length<=8)
  check(Array.from(record.digests).every(d=>typeof d==='string'&&scopePattern.test(d)))
  check(Array.isArray(record.items)&&record.items.length>=1&&record.items.length<=6)
  check(Array.from(record.items).every(item=>typeof item?.name==='string'&&['image','path'].includes(item.mode)))
}

async function prepare(record,files){
  validateRecord(record)
  const {key,canonical,inputId,admission}=record
  const digests=[...record.digests]
  const items=record.items.map(({name,mode})=>({name,mode}))
  const entries=describeFiles(files)
  check(entries.length===items.length)
  const images=[]
  for(const [index,entry] of entries.entries()){
    const {name,mode}=items[index]
    check(name===entry.name&&(mode==='path'||entry.format))
    if(!entry.format)continue
    const data=await fileContents(entry.file,entry.size,entry.format)
    images.push({index,data,hash:digest(data),size:data.length})
  }
  check(images.length>0)
  return {images,record:{key,canonical,inputId,admission,digests,items,indices:images.map(image=>image.index),
    createdAt:Date.now(),bytes:images.reduce((sum,image)=>sum+image.size,0)}}
}

// Serialize complete batches, including quota checks and reads, across store instances.
function run(root,operation){
  const queue=queues.get(root)??{pending:0,tail:Promise.resolve()}
  if(queue.pending>=8)throw new UploadError(503,'图片库繁忙，请稍后重试。')
  queues.set(root,queue)
  queue.pending++
  const task=queue.tail.then(operation).catch(error=>{
    if(error instanceof UploadError)throw error
    if(['ENOSPC','EDQUOT'].includes(error?.code))throw new UploadError(507,'图片库空间不足。')
    throw new UploadError(500,'图片库不可用，请核对文件及权限。')
  })
  queue.tail=task.catch(()=>{})
  return task.finally(()=>{if(!--queue.pending)queues.delete(root)})
}

function identity(stat){
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/')
}

function privateEntry(stat){
  return stat.uid===BigInt(process.getuid())&&(stat.mode&0o7077n)===0n
}

async function directory(path,restricted=true){
  const stat=await lstat(path,{bigint:true})
  if(!stat.isDirectory()||(restricted&&!privateEntry(stat)))throw new Error()
  return identity(stat)
}

async function verify(parent){
  if(windows){
    await windowsFile('directory',parent.path,parent.root,parent.id)
    return
  }
  for(const entry of parent.chain){
    if(await directory(entry.path,entry.restricted)!==entry.id)throw new Error()
  }
}

async function rootDirectory(root,create){
  if(windows){
    if(!create){
      try{await lstat(root)}catch(error){if(error.code==='ENOENT')return;throw error}
    }
    const [,id]=(await windowsFile(create?'ensure':'directory',root,root)).split(':')
    return {root,path:root,id}
  }
  const paths=[]
  for(let path=root;;path=dirname(path)){
    paths.unshift(path)
    if(dirname(path)===path)break
  }
  const chain=[]
  for(const path of paths){
    const restricted=path===root
    let id
    try{id=await directory(path,restricted)}catch(error){
      if(error.code!=='ENOENT')throw error
      if(!create)return
      await verify({chain})
      await mkdir(path,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error})
      id=await directory(path,restricted)
    }
    chain.push({path,id,restricted})
  }
  return {root,path:root,chain,id:chain.at(-1).id}
}

async function child(parent,name,create=false){
  const path=join(parent.path,name)
  await verify(parent)
  if(windows){
    const [state,id]=(await windowsFile(create?'mkdir':'directory',path,parent.root,create?parent.id:'')).split(':')
    if(create&&state!=='new')throw new UploadError(409,'图片记录已存在。')
    return {root:parent.root,path,id}
  }
  if(create)await mkdir(path,{mode:0o700})
  const id=await directory(path)
  await verify(parent)
  return {root:parent.root,path,id,chain:[...parent.chain,{path,id,restricted:true}]}
}

async function names(parent){
  await verify(parent)
  const entries=await readdir(parent.path)
  await verify(parent)
  return entries
}

function fileInfo(stat){
  if(!stat.isFile()||stat.nlink!==1n||!privateEntry(stat)||(stat.mode&0o100n))throw new Error()
  return {id:identity(stat),size:Number(stat.size)}
}

async function inspect(parent,name){
  const path=join(parent.path,name)
  await verify(parent)
  if(windows){
    const [id,size]=(await windowsFile('stat',path,parent.root)).split(':')
    return {id,size:Number(size)}
  }
  const info=fileInfo(await lstat(path,{bigint:true}))
  await verify(parent)
  return info
}

async function write(parent,name,data,written){
  const path=join(parent.path,name)
  await verify(parent)
  if(windows){
    const id=await windowsFile('write',path,parent.root,parent.id,data)
    written.push({name,id})
    return id
  }
  const handle=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|noFollow,0o600)
  try{
    const {id}=fileInfo(await handle.stat({bigint:true}))
    written.push({name,id})
    if((await inspect(parent,name)).id!==id)throw new Error()
    await handle.writeFile(data)
    await handle.sync()
    const saved=await inspect(parent,name)
    if(saved.id!==id||saved.size!==data.length)throw new Error()
    return id
  }finally{await handle.close()}
}

async function readBytes(parent,name,limit,expected){
  const path=join(parent.path,name)
  const before=await inspect(parent,name)
  if(!before.size||before.size>limit||(expected&&before.id!==expected))throw new Error()
  if(windows){
    const [,data]=(await windowsFile('read',path,parent.root,before.id)).split(':')
    return Buffer.from(data,'base64')
  }
  const handle=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|noFollow)
  try{
    const opened=fileInfo(await handle.stat({bigint:true}))
    if(opened.id!==before.id||opened.size!==before.size)throw new Error()
    const data=Buffer.alloc(before.size)
    for(let offset=0;offset<data.length;){
      const {bytesRead}=await handle.read(data,offset,data.length-offset,offset)
      if(!bytesRead)throw new Error()
      offset+=bytesRead
    }
    const after=await inspect(parent,name)
    if(after.id!==before.id||after.size!==before.size)throw new Error()
    return data
  }finally{await handle.close()}
}

async function erase(parent,files){
  for(const {name,id} of files){
    const path=join(parent.path,name)
    await verify(parent)
    if(windows)await windowsFile('remove',path,parent.root,id)
    else{
      if((await inspect(parent,name)).id!==id)throw new Error()
      await unlink(path)
    }
  }
  await verify(parent)
  if(windows)await windowsFile('rmdir',parent.path,parent.root,parent.id)
  else await rmdir(parent.path)
}

async function checkCapacity(root,bytes,count){
  for(const scope of await names(root)){
    check(scopePattern.test(scope))
    const area=await child(root,scope)
    for(const key of await names(area)){
      check(keyPattern.test(key))
      const batch=await child(area,key)
      for(const name of await names(batch)){
        count++
        bytes+=(await inspect(batch,name)).size
        if(count>maxFiles||bytes>capacity)throw new UploadError(507,'图片库空间不足。')
      }
    }
  }
}

// The manifest is the commit marker. Its name binds the serialized metadata,
// including the owning scope, directory identity and each image identity.
async function load(batch,scope,key,entries){
  entries??=await names(batch)
  const files=entries.filter(name=>manifestPattern.test(name))
  check(files.length===1)
  const name=files[0]
  const marker=await inspect(batch,name)
  const data=await readBytes(batch,name,maxManifest,marker.id)
  check(name===digest(data)+'.manifest')
  const {record,images,owner,folder}=JSON.parse(data.toString('utf8'))
  validateRecord(record)
  check(owner===scope&&record.key===key&&folder===batch.id)
  check(Number.isSafeInteger(record.createdAt)&&record.createdAt>0)
  check(Array.isArray(images)&&images.length>0&&images.length<=6&&Array.isArray(record.indices))
  const sizes=new Map()
  for(const {index,id,hash,size} of images){
    check(Number.isInteger(index)&&index>=0&&index<record.items.length&&!sizes.has(index))
    check(validId(id)&&typeof hash==='string'&&scopePattern.test(hash))
    check(Number.isInteger(size)&&size>0&&size<=8*1024**2)
    sizes.set(index,size)
  }
  const items=describeFiles(record.items.map(({name})=>new File(['x'],name)))
  const indices=items.flatMap((item,index)=>item.format?[index]:[])
  check(indices.length===images.length&&indices.length===record.indices.length)
  check(indices.every((index,i)=>index===record.indices[i]&&index===images[i].index))
  check(items.every((item,i)=>item.format||record.items[i].mode==='path'))
  check(record.bytes===images.reduce((sum,image)=>sum+image.size,0)&&record.bytes<=20*1024**2)
  check(entries.every(entry=>entry===name||entry==='row.binding'||images.some(image=>entry===image.index+'.bin')))
  return {record,images,entries,marker:{name,id:marker.id}}
}

async function verifiedImage(batch,record,image){
  const bytes=await readBytes(batch,image.index+'.bin',image.size,image.id)
  check(bytes.length===image.size&&digest(bytes)===image.hash)
  const file=new File([bytes],record.items[image.index].name)
  const [entry]=describeFiles([file])
  await fileContents(file,entry.size,entry.format)
  return {mime:'image/'+entry.format,data:bytes.toString('base64')}
}

export function createHermesImages({root=localPath('hermes-images')}={}){
  check(typeof root==='string'&&root.trim()&&!root.includes('\0'))
  root=windows?windowsPath(root.replace(/[\\/]$/,'')):resolve(root)
  check(root!==dirname(root))
  async function area(scope,base){
    check(typeof scope==='string'&&scopePattern.test(scope))
    const rootDir=base??await rootDirectory(root,false)
    if(!rootDir)return
    if((await names(rootDir)).includes(scope))return child(rootDir,scope)
    if(base)return child(base,scope,true)
  }
  return {
    async save(scope,input,files){
      return run(root,async()=>{
        check(typeof scope==='string'&&scopePattern.test(scope))
        const {record,images}=await prepare(input,files)
        const base=await rootDirectory(root,true)
        await checkCapacity(base,record.bytes+maxManifest,images.length+1)
        const owner=await area(scope,base)
        const batch=await child(owner,record.key,true)
        const written=[]
        try{
          const metadata=[]
          for(const {index,data,hash,size} of images){
            const id=await write(batch,index+'.bin',data,written)
            metadata.push({index,id,hash,size})
          }
          const data=Buffer.from(JSON.stringify({owner:scope,folder:batch.id,record,images:metadata}))
          check(data.length<=maxManifest)
          await write(batch,digest(data)+'.manifest',data,written)
          return record
        }catch(error){
          await erase(batch,written)
          throw error
        }
      })
    },
    // Pin exactly one verified display projection across gateway restarts.
    async bind(scope,key,rowId,textDigest){
      return run(root,async()=>{
        check(keyPattern.test(key)&&Number.isSafeInteger(rowId)&&rowId>0&&scopePattern.test(textDigest))
        const owner=await area(scope)
        check(owner)
        const batch=await child(owner,key)
        const {record,marker,entries}=await load(batch,scope,key)
        check(record.digests.includes(textDigest))
        const value=Buffer.from(digest(JSON.stringify([marker.name,rowId,textDigest])))
        if(entries.includes('row.binding'))
          return (await readBytes(batch,'row.binding',64)).equals(value)
        await checkCapacity(await rootDirectory(root,false),value.length,1)
        await write(batch,'row.binding',value,[])
        return true
      })
    },
    async list(scope,{cleanup=false}={}){
      return run(root,async()=>{
        const owner=await area(scope)
        if(!owner)return []
        const records=[]
        for(const key of await names(owner)){
          check(keyPattern.test(key))
          const batch=await child(owner,key)
          const entries=await names(batch)
          // A process can stop between writing the images and committing the manifest.
          if(!entries.some(name=>manifestPattern.test(name)))continue
          const {record,images}=await load(batch,scope,key,entries)
          const remaining=images.filter(image=>entries.includes(image.index+'.bin'))
          if(remaining.length===images.length)records.push(record)
          else if(cleanup)records.push({...record,indices:remaining.map(i=>i.index),
            bytes:remaining.reduce((sum,i)=>sum+i.size,0)})
        }
        return records.sort((a,b)=>b.createdAt-a.createdAt||a.key.localeCompare(b.key))
      })
    },
    async read(scope,key,index){
      return run(root,async()=>{
        check(typeof key==='string'&&keyPattern.test(key)&&Number.isInteger(index))
        const owner=await area(scope)
        check(owner)
        const batch=await child(owner,key)
        const {record,images}=await load(batch,scope,key)
        const image=images.find(image=>image.index===index)
        check(image)
        return verifiedImage(batch,record,image)
      })
    },
    async remove(scope,keys){
      return run(root,async()=>{
        check(Array.isArray(keys)&&Array.from(keys).every(key=>typeof key==='string'&&keyPattern.test(key)))
        const owner=await area(scope)
        if(!owner)return 0
        const existing=new Set(await names(owner))
        let removed=0
        for(const key of new Set(keys)){
          if(!existing.has(key))continue
          const batch=await child(owner,key)
          const {record,images,entries,marker}=await load(batch,scope,key)
          const files=[]
          for(const image of images){
            const name=image.index+'.bin'
            if(!entries.includes(name))continue
            await verifiedImage(batch,record,image)
            files.push({name,id:image.id})
          }
          if(entries.includes('row.binding'))
            files.push({name:'row.binding',id:(await inspect(batch,'row.binding')).id})
          await erase(batch,[...files,marker])
          removed++
        }
        return removed
      })
    }
  }
}
