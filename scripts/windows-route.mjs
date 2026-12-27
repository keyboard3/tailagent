import {execFile,spawn} from 'node:child_process'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {prepareWindowsTailnet,tailnetHost} from '../src/windows-tailnet.mjs'

const executable=()=>join(process.env.ProgramFiles,'Tailscale','tailscale.exe')

export async function tailnetOrigin(run=promisify(execFile),exe=executable){
  try{
    const {stdout}=await run(exe(),['status','--json'],{
      timeout:10000,windowsHide:true,maxBuffer:4*1024*1024
    })
    const status=JSON.parse(stdout)
    if(status?.Self?.Online!==true)throw Error()
    // The HTTP probe runs while the managed route may already be active.
    return 'https://'+tailnetHost(status,{})
  }catch{
    throw Error('无法确认本机 Tailscale MagicDNS 地址。')
  }
}

// One supervisor owns one worker at a time. Its next route must wait for
// the previous foreground process to close, even after a worker crash.
let closed

export function managedRoute(log,{
  prepare=prepareWindowsTailnet,launch=spawn,exe=executable,backoff=1200,limit=5,stable=60000,
  closeTimeout=10000,onRecovered
}={}){
  let started=false,stopped=false,child,host,retryTimer,stableTimer,failures=0
  let terminating=false,spawned=false,resolveReady,shutdown
  const ready=new Promise(resolve=>{resolveReady=resolve})

  async function waitForClose(phase){
    if(!closed)return true
    let timer
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(false),closeTimeout)})
    const ok=await Promise.race([closed,timeout])
    clearTimeout(timer)
    if(!ok && (phase==='stop'||!stopped)){
      log('serve-close-timeout',{phase,timeoutMs:closeTimeout})
    }
    return ok
  }

  function retry(reason){
    if(stopped)return
    const attempt=++failures
    if(attempt>limit){
      resolveReady(false)
      log('serve-exhausted',{reason,failures})
      return
    }
    const delayMs=Math.min(30000,backoff*2**(attempt-1))
    log('serve-retry',{reason,attempt,delayMs})
    retryTimer=setTimeout(open,delayMs)
  }

  function terminate(){
    if(terminating || !child?.pid || child.exitCode!==null || child.signalCode!==null)return
    terminating=true
    try{
      if(!child.kill())log('serve-stop-failed',{})
    }catch{
      log('serve-stop-failed',{})
    }finally{
      terminating=false
    }
  }

  async function open(){
    if(!await waitForClose('start'))return resolveReady(false)
    if(stopped)return
    let reason='preflight'
    try{
      const identity=await prepare()
      if(stopped)return
      // A concurrent start may have claimed the slot during preflight.
      if(closed)return retry('route-active')
      if(host && host!==identity.host)return retry('identity-changed')
      host=identity.host
      reason='spawn'
      child=launch(exe(),['serve','--https=10443','http://127.0.0.1:4327'],{
        stdio:'ignore',windowsHide:true
      })
    }catch{
      return retry(reason)
    }
    let failure='exit'
    child.once('spawn',()=>{
      if(stopped)return
      log('serve-started',{})
      stableTimer=setTimeout(()=>{failures=0},stable)
      if(spawned){
        Promise.resolve().then(()=>{if(!stopped)return onRecovered?.()})
          .catch(()=>log('serve-recovery-check-failed',{}))
      }else{
        spawned=true
        resolveReady(true)
      }
    })
    child.on('error',()=>{
      failure='process-error'
      log('serve-error',{})
      if(!stopped)terminate()
    })
    child.once('exit',()=>clearTimeout(stableTimer))
    closed=new Promise(resolve=>child.once('close',()=>{
      clearTimeout(stableTimer)
      child=undefined
      closed=undefined
      resolve(true)
      retry(failure)
    }))
  }

  return {
    ready(){return ready},
    start(){
      if(started||stopped)return
      started=true
      void open()
    },
    stop(){
      if(!stopped){
        stopped=true
        resolveReady(false)
        clearTimeout(retryTimer)
        clearTimeout(stableTimer)
        terminate()
        shutdown=child?waitForClose('stop'):Promise.resolve(true)
      }
      return shutdown
    }
  }
}
