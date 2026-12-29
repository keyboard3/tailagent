import {randomUUID} from 'node:crypto'
import {readFileSync,lstatSync,readdirSync,writeFileSync,renameSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {releaseDirectory} from './install-root.mjs'
import {revision} from './maintenance.mjs'

function fail(message){throw Object.assign(Error(message),{publicMessage:message})}
function read(file){
  try{return readFileSync(file,'utf8').trim()}catch(e){if(e.code!=='ENOENT')throw e;return ''}
}
function sameSource(a,b){
  return readFileSync(a,'utf8').replaceAll('\r\n','\n')===readFileSync(b,'utf8').replaceAll('\r\n','\n')
}
function routeFiles(dir){
  return readdirSync(dir,{withFileTypes:true}).every(entry=>
    entry.isDirectory()?routeFiles(join(dir,entry.name)):entry.isFile()&&entry.name.endsWith('.mjs'))
}
function sameTree(a,b,allowRoutes=false){
  const names=readdirSync(a).sort()
  if(JSON.stringify(names)!==JSON.stringify(readdirSync(b).sort()))return false
  return names.every(name=>{
    const x=join(a,name),y=join(b,name),s=lstatSync(x),t=lstatSync(y)
    if(allowRoutes&&name==='http-routes'&&s.isDirectory()&&t.isDirectory())
      return routeFiles(x)&&routeFiles(y)
    return s.isDirectory()&&t.isDirectory()?sameTree(x,y):
      s.isFile()&&t.isFile()&&((allowRoutes&&name==='http-routes.mjs')||
        (/\.(mjs|js|py)$/.test(name)?sameSource(x,y):readFileSync(x).equals(readFileSync(y))))
  })
}

const installedRevision=dir=>read(join(dir,'.tailagent-revision'))||read(join(dir,'.mobidesk-revision'))

// The original installation remains the first fallback. The pointer moves
// only after verification, so a power loss during a trial retains the last good build.
export function releaseStore(root,base=installedRevision(root)){
  const file=join(root,'.local','supervisor','release.json')
  const state=read(file)
  const current=state?JSON.parse(state):{version:base,previous:''}
  function path(version){
    if(!version&&!base)return root
    if(!revision(version))fail('无法核对版本号。')
    const dir=version===base?root:releaseDirectory(root,version)
    if(realpathSync(dir)!==dir||version!==base&&installedRevision(dir)!==version)
      fail('找不到已验证的安装目录。')
    return dir
  }
  path(current.version)
  function save(version,previous){
    path(version)
    const temp=file+'.'+randomUUID()+'.tmp'
    writeFileSync(temp,JSON.stringify({version,previous}),{flag:'wx',mode:0o600})
    renameSync(temp,file)
    Object.assign(current,{version,previous})
  }
  function hotMode(from,to){
    const a=path(from),b=path(to)
    if(!['package.json','package-lock.json'].every(n=>sameSource(join(a,n),join(b,n))))return
    const x=join(a,'src'),y=join(b,'src')
    if(sameTree(x,y))return 'web'
    if(sameTree(x,y,true))return 'routes'
  }
  return {base,current,path,save,hotMode}
}

async function sharedWorkspaceReady(get){
  const base='/api/shared/workspace'
  const status=await get(base+'/status')
  if(!status.ok)return false
  const {available,scope,generation}=await status.json()
  if(available!==true||typeof scope!=='string'||!scope.trim()||
     typeof generation!=='string'||!generation.trim())return false
  const list=await get(base+'/threads',generation)
  if(!list.ok)return false
  const {threads}=await list.json()
  return Array.isArray(threads)&&threads.every(thread=>typeof thread?.id==='string'&&!!thread.id.trim())
}

export async function probeRelease(dir,{origin='http://127.0.0.1:4327',attempts=10,token}={}){
  const index=readFileSync(join(dir,'dist','index.html'),'utf8')
  const js=index.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1]
  if(!js)return false
  // The Windows manager probes loopback before checking the private route.
  // Keep conversation data on loopback, even during remote verification.
  const local=['127.0.0.1','localhost','[::1]'].includes(new URL(origin).hostname)
  for(let i=0;i<attempts;i++){
    try{
      let signal=AbortSignal.timeout(2500)
      const get=(path,generation)=>fetch(origin+path,{
        headers:{'X-Mobile-Request':'1',...(token&&{'X-TailAgent-Probe':token}),...(generation&&{'X-Owner-Generation':generation})},
        redirect:'error',signal
      })
      const [page,asset,status,management]=await Promise.all([get('/'),get(js),get('/api/owner/status'),get('/api/owner/maintenance')])
      if(token&&[page,asset,status,management].some(response=>response.headers.get('x-tailagent-probed')!=='1'))
        return false
      if(page.ok&&asset.ok&&status.ok&&management.ok&&(await management.json()).managed===true&&(await page.text()).includes(js)&&
        Buffer.from(await asset.arrayBuffer()).equals(readFileSync(join(dir,'dist',js)))){
        const owner=await status.json()
        if(typeof owner.generation==='string'){
          const shared=local&&owner.host==='Windows'&&owner.sharedWorkspace===true
          if(!shared)return true
          // The first authenticated connection also warms the Windows process
          // verifier. Give it the same budget as the shared RPC transport.
          signal=AbortSignal.timeout(15000)
          if(await sharedWorkspaceReady(get))return true
        }
      }
    }catch{}
    if(i+1<attempts)await delay(500)
  }
  return false
}

export function createReleaseManager({store,source,probe=probeRelease,control}){
  let worker,job,trial,latest='',phase='idle',message='',webAck,sequence=0,hotRoutes=false
  const state=()=>{
    const s=control()?.state()
    const blocked=s?.phase==='blocked'
    return {managed:true,version:store.current.version,previous:store.current.previous,latest,
      phase:blocked?'failed':s?.phase==='draining'?'restarting':phase,
      intent:job?.action||'',message:blocked?'执行端未确认安全退出，未强制重启。':message,
      canCancel:!!job&&!trial&&phase==='waiting'&&s?.phase==='waiting'}
  }
  function send(packet){
    if(worker?.connected)worker.send(packet,()=>{})
  }
  function finish(next,text){
    if(job?.id&&job.action!=='check')send({type:'forget-approval',id:job.id})
    job=undefined;trial=undefined;phase=next;message=text
  }
  function rejectJob(e){
    finish('failed',e?.publicMessage||'未能完成更新，已保留原版本。')
  }
  function commit(target){
    if(target!==store.current.version)store.save(target,store.current.version)
    finish('idle','版本和服务检查通过。')
  }
  function requestSwitch(target,id,type='replace-web',token,webOnly=false){
    return new Promise(resolve=>{
      const key=randomUUID()
      const timer=setTimeout(()=>done(false),20000)
      function done(ok){clearTimeout(timer);webAck=undefined;resolve(ok)}
      webAck={key,done}
      send({type,id:key,approval:id,base:target===store.base,version:target,token,webOnly})
    })
  }
  async function run(entry){
    try{
      if(entry.action==='check'){
        const value=await source.check()
        if(entry!==job)return
        if(!revision(value))fail('无法核对 main 版本。')
        if(!revision(store.current.version))fail('安装目录缺少版本标记，请在本机核对版本后再更新。')
        latest=value
        finish('idle',latest===store.current.version?'当前已是最新版本。':'发现新的 main 版本。')
        return
      }
      if(entry.action==='update')await source.prepare(entry.target)
      if(job!==entry)return
      const mode=entry.target&&store.hotMode(store.current.version,entry.target)
      if(mode&&hotRoutes){
        const token=randomUUID()
        phase='verifying';message='正在验证新版接口和网页，当前任务继续运行。'
        try{
          if(!await requestSwitch(entry.target,entry.id,'stage-release',token,mode==='web')||job!==entry||
              !await probe(store.path(entry.target),{token})||job!==entry||
              !await requestSwitch(entry.target,entry.id,'activate-release',token))
            throw Error('Cannot activate release')
          if(job!==entry)return
          store.save(entry.target,store.current.version)
          send({type:'finish-release',token,commit:true})
          finish('idle','接口和网页已更新，执行端未重启。')
        }catch{
          if(job!==entry)return
          send({type:'finish-release',token,commit:false})
          finish('failed','新版加载、验证或授权检查失败，已取消切换。')
        }
        return
      }
      if(mode==='web'){
        phase='verifying';message='正在切换网页，当前任务继续运行。'
        const old=store.current.version
        let switched=false
        try{
          switched=await requestSwitch(entry.target,entry.id)
          if(job!==entry)return
          if(!switched||!await probe(store.path(entry.target)))fail('新版网页未通过检查。')
          if(job===entry)commit(entry.target)
        }catch(e){
          if(job!==entry)return
          const restored=await requestSwitch(old,entry.id)
          if(job===entry)finish(restored?'rolled-back':'failed',restored?'网页验证失败，已恢复原版本。':'网页切换未确认，请核对当前版本。')
        }
        return
      }
      if(entry.target)store.path(entry.target)
      phase='waiting';message='等待任务、提交和交接结束，空闲后自动重启。'
      if(!control().request('restart'))fail('执行端正忙，请稍后重试。')
    }catch(e){if(job===entry)rejectJob(e)}
  }
  function command(packet){
    const {action,id,revision:rev}=packet
    if(action==='status')return state()
    if(action==='cancel'){
      if(!state().canCancel||!control().request('cancel'))fail('当前阶段无法取消，请核对进度。')
      finish('idle','已取消等待。')
      return state()
    }
    const s=control().state()
    if(job||trial||s.intent||s.phase!=='listening')fail('已在执行维护操作，请等待完成。')
    if(!['check','restart','update','rollback'].includes(action))fail('不支持该操作。')
    const target=action==='update'?latest:action==='rollback'?store.current.previous:''
    if(['update','rollback'].includes(action)&&(!revision(target)||rev!==target||
        !revision(store.current.version)||target===store.current.version))fail('请先核对当前版本与目标版本。')
    job={id,action,target}
    phase=action==='check'?'checking':action==='update'?'building':'waiting'
    message=phase==='checking'?'正在核对 GitHub main。':phase==='building'?'正在独立目录构建并测试，原服务继续运行。':'准备等待空闲。'
    const entry=job
    // Acknowledge the request first. No browser connection is needed afterwards.
    setImmediate(()=>{if(job===entry)void run(entry)})
    return state()
  }
  function bind(child){
    worker=child
    hotRoutes=false
    child.on('message',packet=>{
      if(child!==worker)return
      if(packet?.type==='listening')hotRoutes=packet.hotRoutes===true
      if(['web-replaced','release-result'].includes(packet?.type)&&webAck&&packet.id===webAck.key)webAck.done(packet.ok===true)
      if(packet?.type!=='management'||typeof packet.id!=='string'||!/^[a-f0-9-]{36}$/.test(packet.id))return
      const reply={type:'management-result',id:packet.id}
      try{reply.state=command(packet)}
      catch(e){
        reply.error=e.publicMessage||'管理器暂不可用。'
        if(['restart','update','rollback'].includes(packet.action))send({type:'forget-approval',id:packet.id})
      }
      send(reply)
    })
  }
  function closed(planned){
    sequence++
    worker=undefined
    webAck?.done(false)
    if(trial){
      const rollback=trial!==store.current.version
      trial=undefined
      if(rollback){phase='restarting';message='新版启动失败，正在恢复原版本。';job={action:'rollback',restore:true}}
      else finish('failed','执行端未正常启动，请检查本机服务。')
    }else if(planned&&job?.restore){
      phase='restarting'
    }else if(planned&&job&&phase==='waiting'){
      trial=job.target||store.current.version
      job={action:job.action,target:trial}
      phase='restarting';message='已确认空闲，正在启动执行端。'
    }else if(job)finish('failed','原执行端已退出，本次操作未继续。')
  }
  function ready(child){
    if(child!==worker||!job||(!trial&&!job.restore&&phase!=='restarting'))return
    const token=++sequence, restoring=job.restore, target=trial||store.current.version
    phase='verifying';message='正在检查网页和执行端。'
    void (async()=>{
      try{
        const ok=await probe(store.path(target))
        if(token!==sequence||worker!==child)return
        if(ok){
          if(restoring)finish('rolled-back','未能启用新版，原版本已恢复并通过检查。')
          else commit(target)
          return
        }
      }catch{}
      if(token!==sequence||worker!==child)return
      if(target===store.current.version)return finish('failed','服务健康检查未通过，请在本机核对。')
      trial=undefined;job={action:'rollback',restore:true}
      phase='waiting';message='新版验证失败，正在等待安全回退。'
      if(!control().request('restart'))finish('failed','无法确认回退状态，请在本机核对。')
    })()
  }
  return {bind,command,closed,ready,state,location:()=>store.path(trial||store.current.version),
    approval:()=>job?.id?{approval:job.id}:{},denied:()=>finish('failed','控制权或授权已变化，已取消维护。'),
    cli(action){
      if(!job)return control().request(action)
      if(action==='cancel'&&state().canCancel){command({action});return true}
      return false
    }}
}
