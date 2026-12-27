import { createHash } from 'node:crypto'
import { lstat, mkdir, realpath, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, normalize, parse, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('base64url')
const insist=(ok,message)=>{if(!ok)throw Object.assign(Error(message),{statusCode:409,publicMessage:message})}
const projectParent=dirname(fileURLToPath(new URL('../',import.meta.url)))
export function defaultRoots(){
  if(process.env.MOBIDESK_PROJECT_ROOTS!==undefined)return process.env.MOBIDESK_PROJECT_ROOTS.split(delimiter).filter(isAbsolute)
  return [...new Set([join(homedir(),'Developer'),join(homedir(),'dev'),
    ...(/^(dev|developer|projects)$/i.test(basename(projectParent))?[projectParent]:[])])]
}
const safe=name=>typeof name==='string' && name.length>0 && name.length<=120 && name===name.trim() &&
  !/^[.$]|[. ]$|[\\/:*?"<>|\u0000-\u001f\u007f]|\p{Cf}/u.test(name) &&
  !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)|^(?:node_modules|windows|system volume information|__pycache__)$/i.test(name)
const same=(a,b)=>relative(a,b)===''
async function checked(path){
  try{
    const info=await lstat(path)
    if(info.isDirectory() && !info.isSymbolicLink() && same(await realpath(path),path))return info
  }catch{}
}
export function projectManager({client,authorize,alone,account,roots=defaultRoots(),scratchBase=join(homedir(),'MobiDesk Chats')}){
  const scope=hash([account.userId,account.accountId,account.sessionId])
  const scratch=join(scratchBase,scope)
  const temporary={key:hash(['temporary',scope]),name:'临时会话',parent:'',source:'',cwd:scratch,projectId:null,temporary:true}
  const handles=new Map()
  function remember(path,base,info){
    const key=hash([scope,base,path,info.dev,info.ino])
    handles.set(key,{path,base})
    if(handles.size>4096)handles.delete(handles.keys().next().value)
    return {key,name:basename(path),root:path===base}
  }
  async function available(){
    const result=[]
    for(const value of roots.slice(0,16)){
      if(!isAbsolute(value))continue
      const path=normalize(value)
      if(same(path,parse(path).root)||same(path,homedir())||path.startsWith('\\\\'))continue
      const info=await checked(path)
      if(info)result.push(remember(path,path,info))
    }
    return result
  }
  async function resolve(key){
    const entry=handles.get(key)
    insist(entry,'请重新选择目录。')
    const {path,base}=entry
    const info=await checked(path)
    insist(info && remember(path,base,info).key===key && await checked(base),'目录已变化，请重新选择。')
    return entry
  }
  async function registered(){
    const projects=[]
    let cursor=null
    for(let i=0;i<8;i++){
      const page=await client.request('project/list',{limit:100,sortKey:'position',cursor})
      insist(Array.isArray(page.data),'无法读取 Codex 项目。')
      for(const p of page.data){
        if(typeof p?.id!=='string'||!p.id||!Array.isArray(p.roots))continue
        for(const root of p.roots){
          const cwd=root?.path
          if(typeof cwd!=='string'||!isAbsolute(cwd))continue
          projects.push({projectId:p.id,cwd,name:p.name||basename(cwd),parent:basename(dirname(cwd)),source:''})
        }
      }
      if(!page.nextCursor)return projects
      cursor=page.nextCursor
    }
    insist(false,'项目过多，无法完整核对。')
  }
  async function catalog(){
    const allowed=await available()
    if(!allowed.length)return []
    const rows=await registered()
    return rows.filter(row=>allowed.some(({key})=>{
      const parts=relative(handles.get(key).base,row.cwd).split(sep)
      return parts.length<=12 && parts.every(safe)
    }))
  }
  async function manage(data){
    await authorize()
    const {action,key,name}=data
    insist(['browse','add','create'].includes(action)&&Object.keys(data).every(k=>['action','key','name'].includes(k)),'无效的项目操作。')
    if(action==='browse'&&!key){
      const folders=await available()
      await authorize()
      return {folders}
    }
    const {path,base}=await resolve(key)
    if(action==='browse'){
      const folders=[]
      if(relative(base,path).split(sep).length<12){
        const entries=await readdir(path,{withFileTypes:true})
        const dirs=entries.filter(d=>d.isDirectory()&&!d.isSymbolicLink()&&safe(d.name)).sort((a,b)=>a.name.localeCompare(b.name))
        for(const entry of dirs.slice(0,500)){
          const child=join(path,entry.name)
          const info=await checked(child)
          if(info)folders.push(remember(child,base,info))
        }
        await resolve(key)
        await authorize()
        return {folders,limited:dirs.length>500}
      }
      return {folders}
    }
    insist(action==='create'?safe(name)&&relative(base,path).split(sep).length<12:path!==base,'请选择子目录或输入有效的项目名。')
    const cwd=action==='create'?join(path,name):path
    const projects=await registered()
    const matches=projects.filter(row=>same(row.cwd,cwd))
    insist(matches.length<=1,'该目录已属于多个项目，请在列表里选择。')
    await alone()
    await resolve(key)
    if(action==='create'){
      insist(!matches.length,'此项目已存在，请直接添加。')
      try{await mkdir(cwd,{mode:0o700})}
      catch(e){insist(false,e.code==='EEXIST'?'目录已存在，请使用添加已有项目。':'无法创建文件夹，请检查权限。')}
    }
    insist(await checked(cwd),'目录不可用。')
    let projectId=matches[0]?.projectId
    if(!projectId){
      await alone()
      await resolve(key)
      insist(await checked(cwd),'目录已变化，请重新选择。')
      try{
        const result=await client.request('project/create',{name:basename(cwd),roots:[{path:cwd}],idempotencyKey:hash([scope,cwd])})
        if(result.project?.roots?.some(r=>same(r.path,cwd)))projectId=result.project.id
      }catch{insist(false,'目录已保留，注册结果未确认。请刷新后使用添加已有项目。')}
    }
    await authorize()
    insist(projectId && (await registered()).some(row=>row.projectId===projectId&&same(row.cwd,cwd)),'尚未核对到项目，请刷新列表。')
    await authorize()
    return {cwd,projectId}
  }
  async function prepareScratch(){
    await alone()
    for(const dir of [scratchBase,scratch]){
      try{await mkdir(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
      insist(await checked(dir),'临时工作目录不可用。')
    }
  }
  return {manage,catalog,temporary,prepareScratch,isScratch:path=>!!path&&isAbsolute(path)&&same(path,scratch)}
}
