import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, readFile, rm, utimes, writeFile} from 'node:fs/promises'
import {remoteExecutable,landscape} from './remote-mac.mjs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {setTimeout as sleep} from 'node:timers/promises'

const app=fileURLToPath(new URL('../TailAgentTakeover.app',import.meta.url))
const wideTool=fileURLToPath(new URL('../TailAgentLandscape',import.meta.url))
const run=promisify(execFile)
const fail=(message,statusCode=409)=>Object.assign(Error(message),{statusCode})
const readLog=path=>readFile(path,'utf8').catch(()=> '')
const diagnostic=text=>text.match(/^error (.+)$/m)?.[1]

export async function displayTools(command=run,exists=existsSync){
  const executable=await remoteExecutable(async(...args)=>(await command(...args)).stdout,exists)
  const legacy={bundle:app,wide:wideTool,portraitArgs:[],wideArgs:[]}
  if(executable!==landscape) return legacy
  const contents=dirname(dirname(executable))
  const {stdout}=await command('/usr/bin/plutil',['-convert','json','-o','-',join(contents,'Info.plist')],{timeout:4000})
  const version=JSON.parse(stdout).TailRemoteWorkspaceDisplayVersion
  if(version===undefined) return legacy
  if(version!==1) throw fail('远程桌面组件版本不兼容，请更新 TailAgent。')
  return {bundle:dirname(contents),wide:executable,portraitArgs:['workspace-display','portrait'],wideArgs:['workspace-display','landscape']}
}

function nativeHelper(directory){
  async function launch(action,signal,desktop,tools=undefined){
    tools??=await displayTools()
    await mkdir(directory,{recursive:true,mode:0o700})
    const dir=await mkdtemp(join(directory,'takeover-'))
    const log=join(dir,'output')
    const lease=join(dir,'lease')
    const start=action==='start'
    if(start) await writeFile(lease,'',{mode:0o600,flag:'wx'})
    if(signal?.aborted){
      await rm(dir,{recursive:true,force:true})
      throw fail('接管已取消。')
    }
    const cancel=()=>void rm(lease,{force:true}).catch(()=>{})
    signal?.addEventListener('abort',cancel,{once:true})
    let exited=false
    let stream=''
    const command=desktop
      ? run(tools.wide,[...tools.wideArgs,'start',lease,...[desktop.landscape.width,desktop.landscape.height,desktop.width,desktop.height].map(String)],{timeout:7215000})
      : run('/usr/bin/open',['-g','-n','-W','--stdout',log,tools.bundle,'--args',...tools.portraitArgs,action,...(start?[lease]:[])],
          {timeout:start?0:8000})
    if(desktop) command.child.stdout.setEncoding('utf8').on('data',chunk=>{stream+=chunk})
    const outputText=()=>desktop?stream:readLog(log)
    const done=command.catch(()=>{}).then(async()=>{
        signal?.removeEventListener('abort',cancel)
        exited=true
        const output=await outputText()
        await rm(dir,{recursive:true,force:true}).catch(()=>{})
        return output
      })
    if(!start) return done
    const touch=()=>utimes(lease,new Date(),new Date())
    const stop=async()=>{
      await rm(lease,{force:true})
      return done
    }
    try {
      for(let i=0;i<75;i++){
        if(signal.aborted) throw fail('接管已取消。')
        if(exited) throw fail(diagnostic(await done)||'接管助手已退出。')
        const output=await outputText()
        if(diagnostic(output)) throw fail(diagnostic(output))
        if(/^ready$/m.test(output)) return {touch,stop,done}
        if(i%10===0) await touch()
        await sleep(200)
      }
      throw fail('接管助手未及时就绪。')
    } catch(error){
      await stop()
      throw error
    }
  }
  return {
    async check(){
      const tools=await displayTools()
      if(!existsSync(tools.bundle)) return {available:false,reason:'Mac 尚未安装接管助手。'}
      const output=await launch('check',undefined,undefined,tools)
      if(/^ready$/m.test(output)) return {available:true,adaptive:tools.wide===landscape}
      return {available:false,needsPermission:!!diagnostic(output),reason:diagnostic(output)||'无法启动 Mac 接管助手。'}
    },
    authorize:()=>launch('authorize'),
    async start(signal,desktop,adaptive){
      const tools=await displayTools()
      if(adaptive&&tools.wide!==landscape) throw fail('横屏接管组件已变化，请刷新后重试。')
      return launch('start',signal,desktop,tools)
    },
    async landscape(){
      const tools=await displayTools()
      const {stdout}=await run(tools.wide,[...tools.wideArgs,'check'],{timeout:4000})
      const values=stdout.trim().match(/^ready (\d+) (\d+) (\d+) (\d+)$/)
      return values?.slice(1).map(Number)
    }
  }
}

async function inspect(url){
  if(!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:7443(?:\/display\/(?:virtual|[a-f0-9-]{36}))?$/i.test(url))
    throw fail('未找到 TailRemote 内网地址。')
  const response=await fetch(new URL('/api/status',url),{redirect:'error',signal:AbortSignal.timeout(3000)})
  if(!response.ok) throw fail('无法确认 TailRemote 连接。')
  return response.json()
}

// The browser navigates away. Only the Mac can continue renewing this lease.
export function sessionAlive(state,snapshot,now){
  const {connections,sessions}=snapshot
  if(!Array.isArray(sessions)||connections!==sessions.length||connections>1) return false
  if(!connections) return state.id===undefined && now<state.deadline
  const session=sessions[0]
  if(session?.displayId!==(state.displayId??'virtual')||!['string','number'].includes(typeof session.id)||session.id==='') return false
  if(state.id===undefined){
    if(now>=state.deadline) return false
    state.id=session.id
  }
  return state.id===session.id
}

export function createTakeover({directory,helper=nativeHelper(directory),read=inspect,interval=2000}){
  let current,warning
  function idle(snapshot){
    if(snapshot?.connections!==0||!Array.isArray(snapshot.sessions)||snapshot.sessions.length!==0) throw fail('请先关闭其他 TailRemote 连接。')
    if(!snapshot.screenRecording||!snapshot.accessibility) throw fail('请先授予 TailRemote 录屏和辅助功能权限。')
  }
  // Keep ownership until both the mirror and the temporary display have been released.
  async function finish(job,output=''){
    job.finishing=true
    job.stopping=true
    clearTimeout(job.timer)
    const mirrorWarning=job.handle&&(diagnostic(output)||(!/^restored$/m.test(output)?'请在 Mac 上检查窗口是否已恢复。':undefined))
    if(job.handle) warning=mirrorWarning
    try {
      await job.cleanup?.()
    } catch(error){
      const reason=error?.message||'请在 Mac 上检查虚拟屏。'
      warning=[mirrorWarning,'恢复虚拟屏失败。'+reason].filter(Boolean).join(' ')
      job.cleanupError=fail(warning)
    } finally {
      if(current===job) current=undefined
      job.resolve()
    }
  }
  async function stop(job){
    if(!job) return
    if(job===current&&!job.finishing){
      clearTimeout(job.timer)
      job.stopping=true
      job.controller.abort()
      if(job.handle) job.stop??=job.handle.stop()
    }
    try {await job.stop}
    finally {await job.finished}
    return job.cleanupError
  }
  async function monitor(job){
    try{
      const snapshot=await read(job.url)
      if(!sessionAlive(job,snapshot,Date.now())) return await stop(job)
      await job.recheck()
      if(job!==current||job.stopping) return
      await job.handle.touch()
      if(job!==current||job.stopping) return
      job.timer=setTimeout(()=>void monitor(job),interval)
    } catch {await stop(job).catch(()=>{})}
  }
  async function desktop(origin,permission){
    const snapshot=await read(origin)
    const main=snapshot.displays?.find(d=>d.primary&&!d.isVirtual)
    if(!main||!/^[a-f0-9-]{36}$/i.test(main.id)) throw fail('未找到实体主屏。')
    const info={width:main.width,height:main.height,url:origin+'/display/'+main.id}
    permission??=await helper.check().catch(()=>undefined)
    if(permission?.available&&permission.adaptive) info.adaptive=true
    const mode=await helper.landscape().catch(()=>undefined)
    if(mode && mode[2]===main.width && mode[3]===main.height){
      info.landscape={width:mode[0],height:mode[1]}
    }else info.reason='当前主屏无法切换到合适的横屏模式，可直接使用原始桌面。'
    return info
  }
  return {
    desktop,
    get active(){return !!current},
    async status(owner,local){
      if(current) return {active:true,canStop:local||current.owner===owner,available:false}
      const result=await helper.check().catch(()=>({available:false,reason:'无法检查 Mac 接管权限。'}))
      return {...result,active:false,canStop:false,...(warning&&{reason:warning})}
    },
    authorize:()=>helper.authorize(),
    async release(owner,local){
      if(current&&!local&&current.owner!==owner) throw fail('请在发起接管的设备上恢复桌面。',403)
      const error=await stop(current)
      if(error) throw error
    },
    async revoke(id){if(current?.owner===id) await stop(current)},
    async start(owner,prepare,authorize,recheck,wide=false,{prepareLandscape,view}={}){
      if(current) throw fail('已有设备正在接管。')
      let resolve
      const finished=new Promise(done=>{resolve=done})
      const job=current={owner,recheck,controller:new AbortController(),finished,resolve}
      const adaptive=!!prepareLandscape
      const physical=wide&&!adaptive
      const check=async()=>{
        await authorize()
        if(job.stopping||job!==current) throw fail('接管已取消。')
      }
      try {
        const permission=physical?{available:true}:await helper.check()
        if(!permission.available) throw fail(permission.reason,403)
        if(adaptive&&!permission.adaptive) throw fail('需要支持自适应横屏的 TailRemote Landscape。')
        await check()
        let status=await prepare(check)
        await check()
        if(adaptive){
          const {origin}=status
          idle(await read(origin))
          await check()
          const prepared=await prepareLandscape(check)
          job.cleanup=prepared.cleanup
          status=prepared.status
          await check()
          if(status?.url!==origin+'/display/virtual') throw fail('虚拟屏地址已变化，请刷新后重试。')
        }else if(physical){
          const info=await desktop(status.origin,permission)
          if(!info.landscape) throw fail(info.reason)
          job.displayId=info.url.split('/').pop()
          job.desktop=info
          status.url=info.url
          delete status.origin
        }
        if(!status.url) throw fail(status.message||'手机屏幕尚未就绪。')
        job.url=status.url
        const before=await read(job.url)
        if(physical&&!before.displays?.some(d=>d.primary&&!d.isVirtual&&d.id===job.displayId)) throw fail('主屏已变化，请刷新。')
        idle(before)
        await check()
        job.handle=await helper.start(job.controller.signal,job.desktop,adaptive)
        warning=undefined
        job.handle.done.then(output=>finish(job,output),()=>finish(job,''))
        await check()
        const result=view?await view(status):status
        await check()
        job.deadline=Date.now()+30000
        job.timer=setTimeout(()=>void monitor(job),interval)
        return result
      } catch(error){
        if(job.handle) await stop(job)
        else await finish(job)
        if(job.cleanupError&&(error.statusCode??error.status)!==403) throw job.cleanupError
        throw error
      }
    }
  }
}
