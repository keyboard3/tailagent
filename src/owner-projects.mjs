import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { checked, defaultRoots, folderRegistry, safe, same } from './project-folders.mjs'

export {defaultRoots}

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('base64url')
const insist=(ok,message)=>{if(!ok)throw Object.assign(Error(message),{statusCode:409,publicMessage:message})}
export function projectManager({client,authorize,alone,canCreate=alone,account,roots,registry,scratchBase=join(homedir(),'TailAgent Chats')}){
  const scope=hash([account.userId,account.accountId,account.sessionId])
  const scratch=join(scratchBase,scope)
  const temporary={key:hash(['temporary',scope]),name:'临时会话',parent:'',source:'',cwd:scratch,projectId:null,temporary:true}
  const direct=registry??folderRegistry({scope,roots})
  const proxy=folderRegistry({scope:hash(['delegated',scope]),roots:roots??defaultRoots(true)})
  async function registered(strictId){
    const projects=[]
    let cursor=null
    for(let i=0;i<8;i++){
      const page=await client.request('project/list',{limit:100,sortKey:'position',cursor})
      insist(Array.isArray(page.data),'无法读取 Codex 项目。')
      for(const p of page.data){
        if(strictId && p?.id===strictId)insist(Array.isArray(p.roots)&&p.roots.length&&
          p.roots.every(root=>typeof root?.path==='string'&&isAbsolute(root.path)),'无法核对项目目录。')
        if(typeof p?.id!=='string'||!p.id||!Array.isArray(p.roots))continue
        for(const root of p.roots){
          const cwd=root?.path
          if(typeof cwd!=='string'||!isAbsolute(cwd))continue
          projects.push({projectId:p.id,cwd,name:p.name||basename(cwd),parent:basename(dirname(cwd)),source:'',primary:root===p.roots[0]})
        }
      }
      if(!page.nextCursor)return projects
      cursor=page.nextCursor
    }
    insist(false,'项目过多，无法完整核对。')
  }
  async function catalog(delegated=false){
    const {available,resolve}=delegated?proxy:direct
    const roots=await available()
    if(!roots.length)return []
    const rows=await registered()
    const allowed=await Promise.all(roots.map(({key})=>resolve(key)))
    return rows.filter(row=>allowed.some(({base})=>{
      const parts=relative(base,row.cwd).split(sep)
      return parts.length<=12 && parts.every(safe)
    }))
  }
  async function manage(data,delegated=false){
    const {resolve,select,create}=delegated?proxy:direct
    await authorize()
    const selection=await select(data)
    if(selection.folders){
      await authorize()
      return selection
    }
    const {key,cwd}=selection
    const projects=await registered()
    const matches=projects.filter(row=>same(row.cwd,cwd))
    insist(matches.length<=1,'该目录已属于多个项目，请在列表里选择。')
    await alone()
    await resolve(key)
    if(selection.create){
      insist(!matches.length,'此项目已存在，请直接添加。')
      await authorize()
      await create(key,cwd)
    }
    insist(await checked(cwd),'目录不可用。')
    let projectId=matches[0]?.projectId
    if(!projectId){
      await alone()
      await resolve(key)
      insist(await checked(cwd),'目录已变化，请重新选择。')
      await authorize()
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
    await canCreate()
    for(const dir of [scratchBase,scratch]){
      try{await mkdir(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
      insist(await checked(dir),'临时工作目录不可用。')
    }
  }
  return {registry:direct,manage,catalog,registered,temporary,prepareScratch,isScratch:path=>!!path&&isAbsolute(path)&&same(path,scratch)}
}
