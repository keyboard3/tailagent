import {setTimeout as delay} from 'node:timers/promises'
import {accountKey,problem} from './owner-session.mjs'
import {checkDesktopIdle} from './owner-idle.mjs'

const ensure=(ok,msg)=>{if(!ok)throw problem(msg)}
export function startHandoff({host,probe,activate,bound,principal,local=false,checkReady,now=Date.now,
  idle=checkDesktopIdle,wait=delay,limit=600000,retry=6000,exitChecks=8}){
  const stop=new AbortController()
  const job={phase:'checking',message:'正在核对电脑上的任务和账号。',cancellable:true,
    cancel(){stop.abort()}}
  const deadline=now()+limit
  function progress(phase,message){Object.assign(job,{phase,message})}
  function valid(){
    stop.signal.throwIfAborted()
    ensure(now()<deadline,'等待已满 10 分钟，未请求退出。请重试或取消交接。')
  }
  async function run(){
    let target,expected=bound,quitSent=false
    try{
      for(;;){
        valid()
        const info=await host.inspect()
        valid()
        if(!info.running){
          if(!local)ensure(await principal.recheck(),'无法确认 Tailscale 身份，请重新连接。')
          valid()
          job.cancellable=false
          progress('starting','桌面已退出，正在恢复 Web 工作区。')
          return await activate(info,expected)
        }
        ensure(info.instance,'无法唯一确认桌面实例，本次未请求退出。')
        target??=info.instance
        ensure(target===info.instance,'桌面端已重新启动，请重新发起接管。')
        const result=await probe(info,async(client,account)=>{
          valid()
          const key=accountKey(account)
          ensure(!expected||expected===key,'登录账号已变化，请取消交接并重新验证。')
          expected=key
          return idle({client,account,host,instance:info.instance})
        })
        valid()
        if(result?.idle!==true){
          progress('busy',result?.reason||'尚未确认电脑空闲，正在等待。')
          await wait(Math.min(retry,deadline-now()),undefined,{signal:stop.signal})
          continue
        }
        if(!local)ensure(await principal.recheck(),'无法确认 Tailscale 身份，请重新连接。')
        valid()
        checkReady()
        job.cancellable=false
        progress('quitting','正在请求正常退出，等待电脑释放会话。')
        const response=await host.requestQuit({...info,witnesses:result.witnesses,macEvidence:result.macEvidence})
        ensure(response?.requested===true,response?.reason||'桌面端没有接受退出请求。')
        quitSent=true
        for(let i=0;i<exitChecks;i++){
          await wait(850)
          const after=await host.inspect()
          if(!after.running){
            progress('starting','正在核对账号并恢复 Web 工作区。')
            return await activate(after,expected)
          }
          ensure(after.instance===target,'检测到新启动的桌面端，已停止交接。')
        }
        throw problem('桌面端仍在运行，可能有退出确认或托盘驻留。未强制退出，可重试或取消。')
      }
    }catch(err){
      if(stop.signal.aborted)return
      let message=err.publicMessage||'无法确认桌面状态，已停止自动交接。请重试或取消。'
      if(quitSent&&job.phase==='starting'&&!err.hold){
        try{
          if(!(await host.inspect()).running){
            await host.reopen()
            message+=' 已请求恢复电脑端。'
          }
        }catch{message+=' 未能确认电脑端重新打开。'}
      }
      job.cancellable=true
      progress('failed',message)
    }
  }
  job.done=Promise.resolve().then(run)
  return job
}
