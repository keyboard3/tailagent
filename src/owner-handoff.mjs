import {setTimeout as delay} from 'node:timers/promises'
import {accountKey,problem} from './owner-session.mjs'
import {homedir} from 'node:os'
import {checkDesktopIdle,recheckMacIdle} from './owner-idle.mjs'

const ensure=(ok,msg)=>{if(!ok)throw problem(msg)}
export function startHandoff({host,probe,activate,bound,principal,local=false,checkReady,now=Date.now,
  home=homedir(),idle=checkDesktopIdle,wait=delay,limit=600000,retry=6000,exitChecks=12}){
  const stop=new AbortController()
  let retryWait
  const job={phase:'checking',message:'正在核对电脑上的任务和账号。',cancellable:true,
    recheck(){
      progress('checking','正在重新核对电脑状态。')
      retryWait?.abort()
    },
    cancel(){stop.abort()}}
  const deadline=now()+limit
  function progress(phase,message,blockers){Object.assign(job,{phase,message,blockers})}
  function valid(){
    stop.signal.throwIfAborted()
    ensure(now()<deadline,'等待已满 10 分钟，未接管。请重试或取消交接。')
  }
  async function run(){
    let target,expected=bound,quitSent=false
    async function finish(info){
      progress('quitting','正在等待桌面退出并核对会话写锁。')
      for(let i=0;i<exitChecks;i++){
        valid()
        if(!info.running){
          let free
          try{free=await host.writersReleased()===true}
          catch{free=false}
          if(free){
            if(!local)ensure(await principal.recheck(),'无法确认 Tailscale 身份，请重新连接。')
            valid()
            checkReady()
            job.cancellable=false
            progress('starting','写锁已释放，正在启动 Web 工作区。')
            return await activate(info,expected)
          }
          progress('quitting','桌面已退出，正在等待会话写锁释放。')
        }else{
          ensure(quitSent&&(!info.instance||info.instance===target),'桌面端已重新启动，请重新发起接管。')
        }
        if(i+1<exitChecks){
          await wait(850,undefined,{signal:stop.signal})
          info=await host.inspect()
        }
      }
      throw problem(info.running?'桌面端仍在运行，请检查退出确认或系统托盘后重试。':
        '未确认所有会话写锁已释放，未接管。请核对其他占用进程后重试。')
    }
    try{
      for(;;){
        valid()
        const info=await host.inspect()
        valid()
        if(!info.running)return await finish(info)
        ensure(info.instance,'无法唯一确认桌面实例，本次未接管。')
        target??=info.instance
        ensure(target===info.instance,'桌面端已重新启动，请重新发起接管。')
        const result=await probe(info,async(client,account)=>{
          valid()
          const key=accountKey(account)
          ensure(!expected||expected===key,'登录账号已变化，请取消交接并重新验证。')
          expected=key
          return idle({home,client,account,host,instance:info.instance,diagnose:true})
        })
        valid()
        if(result?.idle!==true){
          progress('busy',result?.reason||'尚未确认电脑空闲，正在等待。',result?.blockers)
          retryWait=new AbortController()
          try{
            await wait(Math.min(retry,deadline-now()),undefined,{signal:AbortSignal.any([stop.signal,retryWait.signal])})
          }catch(error){
            if(!retryWait.signal.aborted)throw error
          }finally{retryWait=undefined}
          progress('checking','正在重新核对电脑状态。')
          continue
        }
        if(!local)ensure(await principal.recheck(),'无法确认 Tailscale 身份，请重新连接。')
        if(result.macEvidence){
          ensure(await recheckMacIdle({home,instance:target,host,macEvidence:result.macEvidence,witnesses:result.witnesses}),
            '桌面任务状态已变化，请重新接管。')
        }
        valid()
        checkReady()
        job.cancellable=false
        progress('quitting','已确认任务空闲，正在请求桌面正常退出。')
        // A lost acknowledgement can still mean the OS accepted the request.
        quitSent=true
        const response=await host.requestQuit({...info,witnesses:result.witnesses,macEvidence:result.macEvidence})
        ensure(response?.requested===true,response?.reason||'桌面端没有接受退出请求。')
        return await finish(await host.inspect())
      }
    }catch(err){
      if(stop.signal.aborted)return
      let message=err.publicMessage||'无法确认桌面状态，已停止自动交接。请重试或取消。'
      if(quitSent&&!err.hold){
        try{
          if(!(await host.inspect()).running){
            await host.reopen()
            message+=' 已请求重新打开桌面端。'
          }
        }catch{message+=' 请手动确认桌面端已打开。'}
      }
      job.cancellable=true
      progress('failed',message)
    }
  }
  job.done=Promise.resolve().then(run)
  return job
}
