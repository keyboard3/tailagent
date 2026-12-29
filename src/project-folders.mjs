import {createHash,randomBytes} from 'node:crypto'
import {lstat, mkdir, realpath, readdir} from 'node:fs/promises'
import {homedir} from 'node:os'
import {basename, delimiter, dirname, isAbsolute, join, normalize, parse, relative, sep} from 'node:path'
import {installRoot} from './install-root.mjs'

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('base64url')
const insist=(ok,message,statusCode=409)=>{
  if(!ok)throw Object.assign(Error(message),{statusCode,publicMessage:message})
}
export function defaultRoots(delegated=false){
  const configured=process.env.TAILAGENT_PROJECT_ROOTS ?? process.env.MOBIDESK_PROJECT_ROOTS
  if(configured!==undefined)
    return configured.split(delimiter).filter(isAbsolute)
  const parent=dirname(installRoot)
  const names=delegated?['Developer','dev']:['Developer','dev','work','projects']
  return names.map(name=>join(homedir(),name))
    .concat(/^(dev|developer|projects)$/i.test(basename(parent))?[parent]:[])
}

export const safe=name=>typeof name==='string' && name.length>0 && name.length<=120 && name===name.trim() &&
  !/^[.$]|[. ]$|[\\/:*?"<>|\u0000-\u001f\u007f]|\p{Cf}/u.test(name) &&
  !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)|^(?:node_modules|windows|system volume information|__pycache__)$/i.test(name)
export const same=(a,b)=>relative(a,b)===''

export async function checked(path){
  try{
    const info=await lstat(path,{bigint:true})
    if(!info.isDirectory()||info.isSymbolicLink()||!same(await realpath(path),path))return
    // Reject links in ancestors even when their resolved path compares equal.
    for(let parent=dirname(path);parent!==dirname(parent);parent=dirname(parent)){
      const ancestor=await lstat(parent)
      if(!ancestor.isDirectory()||ancestor.isSymbolicLink())return
    }
    return info
  }catch{}
}

function rootPath(value){
  if(typeof value!=='string'||!isAbsolute(value)||value.split(/[\\/]/).includes('..'))return
  const path=normalize(value)
  const {root}=parse(path)
  if(process.platform==='win32'&&!/^[a-z]:\\$/i.test(root))return
  const home=relative(path,homedir())
  if(same(path,root)||!safe(basename(path)))return
  if(!isAbsolute(home)&&home!=='..'&&!home.startsWith('..'+sep))return
  return path
}

export function folderRegistry({scope,roots=defaultRoots()}){
  const handles=new Map()
  const identity=info=>[String(info.dev),String(info.ino)]
  const handleKey=(path,base,info,root)=>hash([scope,base,path,identity(root),identity(info)])
  function remember(path,base,info,root){
    const key=handleKey(path,base,info,root)
    handles.set(key,{path,base,root})
    if(handles.size>4096)handles.delete(handles.keys().next().value)
    return {key,name:basename(path),root:path===base}
  }
  async function available(){
    const result=[]
    const seen=new Set()
    for(const value of roots){
      const path=rootPath(value)
      if(!path)continue
      const info=await checked(path)
      if(!info)continue
      const id=info.ino?identity(info).join(':'):await realpath(path)
      if(seen.has(id))continue
      seen.add(id)
      result.push(remember(path,path,info,info))
      if(result.length===16)break
    }
    return result
  }
  async function resolve(key){
    const entry=handles.get(key)
    insist(entry,'请重新选择目录。')
    const {path,base}=entry
    const root=await checked(base)
    const info=path===base?root:await checked(path)
    insist(info&&root&&handleKey(path,base,info,root)===key,'目录已变化，请重新选择。')
    return entry
  }
  async function browse(key){
    if(key===undefined)return {folders:await available()}
    const {path,base,root}=await resolve(key)
    const folders=[]
    if(relative(base,path).split(sep).length>=12)return {folders}
    const entries=await readdir(path,{withFileTypes:true}).catch(()=>insist(false,'无法读取目录。'))
    const dirs=entries.filter(d=>d.isDirectory()&&!d.isSymbolicLink()&&safe(d.name)).sort((a,b)=>a.name.localeCompare(b.name))
    for(const entry of dirs.slice(0,500)){
      const child=join(path,entry.name)
      const info=await checked(child)
      if(info)folders.push(remember(child,base,info,root))
    }
    await resolve(key)
    return {folders,limited:dirs.length>500}
  }
  async function select(data,resolveKey=key=>key){
    insist(data&&typeof data==='object'&&!Array.isArray(data)&&
      Object.keys(data).every(k=>['action','key','name'].includes(k))&&
      ['browse','add','create'].includes(data.action),'无效的项目操作。')
    const {action,name}=data
    const key=data.key===undefined?undefined:resolveKey(data.key)
    if(action==='browse')return browse(key)
    const {path,base}=await resolve(key)
    insist(action==='create'?safe(name)&&relative(base,path).split(sep).length<12:path!==base,'请选择子目录或输入有效的项目名。')
    return {key,create:action==='create',cwd:action==='create'?join(path,name):path}
  }
  async function create(key,cwd,authorize,beforeCreate){
    if(authorize)await verify(authorize)
    const {base,root}=await resolve(key)
    beforeCreate?.()
    try{await mkdir(cwd,{mode:0o700})}
    catch(e){insist(false,e.code==='EEXIST'?'目录已存在，请使用添加已有项目。':'无法创建文件夹，请检查权限。')}
    const info=await checked(cwd)
    insist(info,'目录不可用。')
    await resolve(key)
    return remember(cwd,base,info,root)
  }
  return {available,resolve,select,create}
}

async function verify(authorize){
  insist(typeof authorize==='function'&&await authorize()!==false,'项目授权已失效。',403)
}

// Keep connection-local handles separate from the stable Codex registry keys.
function expiringKeys(now){
  const idle=30*60*1000
  const entries=new Map()
  const tokens=new Map()
  function remove(key){
    tokens.delete(entries.get(key).folder)
    entries.delete(key)
  }
  function lookup(key){
    const entry=entries.get(key)
    if(entry&&now()-entry.used<idle)return entry
    if(entry)remove(key)
  }
  function resolve(key){
    const entry=lookup(key)
    insist(entry,'选择已失效，请重新选择目录或项目。')
    return entry.folder
  }
  function touch(key){
    resolve(key)
    entries.get(key).used=now()
  }
  function issue(folder){
    const existing=tokens.get(folder)
    if(lookup(existing))return existing
    const key=randomBytes(32).toString('base64url')
    tokens.set(folder,key)
    entries.set(key,{folder,used:now()})
    if(entries.size>4096)remove(entries.keys().next().value)
    return key
  }
  return {resolve,touch,issue}
}

export function createProjectFolders({scope,roots,now=()=>performance.now()}){
  const registry=folderRegistry({scope,roots})
  const folders=expiringKeys(now)
  const projects=expiringKeys(now)
  async function manage(data,authorize){
    await verify(authorize)
    const key=data?.key
    const result=await registry.select(data,folders.resolve)
    if(result.folders){
      await verify(authorize)
      if(key!==undefined)folders.touch(key)
      return {...result,folders:result.folders.map(folder=>({...folder,key:folders.issue(folder.key)}))}
    }
    const folder=result.create?
      await registry.create(result.key,result.cwd,authorize,()=>folders.resolve(key)):
      {key:result.key,name:basename(result.cwd)}
    await verify(authorize)
    await registry.resolve(folder.key)
    folders.touch(key)
    const projectKey=projects.issue(folder.key)
    projects.touch(projectKey)
    return {project:{key:projectKey,name:folder.name}}
  }
  async function resolveProject(key,authorize){
    await verify(authorize)
    const folder=projects.resolve(key)
    await registry.resolve(folder)
    await verify(authorize)
    const {path}=await registry.resolve(folder)
    projects.touch(key)
    return path
  }
  return {manage,resolveProject}
}
