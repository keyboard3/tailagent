import {execFile} from 'node:child_process'
import {appendFileSync,renameSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import {prepareWindowsTailnet} from '../src/windows-tailnet.mjs'
import {probeRelease} from '../src/release-manager.mjs'
import {tailnetOrigin} from './windows-route.mjs'

// A managed installation always starts in its registered interactive task.
// Do not replace it with a child of an SSH shell or a disposable deployment job.
const inspectTask=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$name='TailAgent - '+$sid
$task=Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name
if(!$task){$task=Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq ('MobiDesk Relay - '+$sid)}
if(!$task){'manual';exit}
$user=$task.Principal.UserId
if($user -ne $sid){$user=[Security.Principal.NTAccount]::new($user).Translate([Security.Principal.SecurityIdentifier]).Value}
if($user -ne $sid -or $task.Principal.RunLevel -ne 'Limited' -or $task.Settings.MultipleInstances -ne 'IgnoreNew' -or
   $task.Actions.WorkingDirectory -ne $env:TAILAGENT_START_ROOT -or $task.Actions.Count -ne 1 -or $task.Actions.Arguments -notin 'scripts/supervisor.mjs start --standby','scripts/supervisor.mjs start --standby --tailscale' -or
   $task.Actions.Execute -ne $env:TAILAGENT_START_NODE -or $task.Principal.LogonType -ne 'Interactive'){throw 'Unexpected Relay task'}
$parent=[int]$env:TAILAGENT_START_PARENT
$scheduler=Get-CimInstance Win32_Service -Filter "Name='Schedule'"
if($scheduler.ProcessId -eq $parent -or (Get-Process -Id $parent -ErrorAction SilentlyContinue).Name -eq 'taskeng'){'scheduled';exit}
if($task.State -eq 'Ready'){Start-ScheduledTask -InputObject $task}
elseif($task.State -ne 'Running'){throw 'Registered task unavailable'}
'handoff'
`
export async function scheduledLaunch(root,run=promisify(execFile)){
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const {stdout}=await run(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(inspectTask,'utf16le').toString('base64')],{
    windowsHide:true,timeout:20000,
    env:{...process.env,TAILAGENT_START_PARENT:String(process.ppid),TAILAGENT_START_ROOT:root,TAILAGENT_START_NODE:process.execPath}
  })
  const result=stdout.trim()
  if(result==='handoff')return false
  if(!['scheduled','manual'].includes(result))throw Error('Cannot confirm the registered Relay task')
  return true
}

export function managerLog(dir){
  const file=join(dir,'manager.log')
  return (event,fields={})=>{
    try{
      if((statSync(file,{throwIfNoEntry:false})?.size??0)>1024*1024)renameSync(file,file+'.1')
      appendFileSync(file,JSON.stringify({time:new Date().toISOString(),manager:process.pid,event,...fields})+'\n',{mode:0o600})
    }catch{console.error('Cannot write Relay manager log:',event)}
  }
}

// A sign-in task can run before the VPN connects. Wait without creating
// competing workers or listening on a host whose identity is not verified.
export async function awaitTailnet({log,cancel,prepare=prepareWindowsTailnet,pause=delay,attempts=24}){
  for(let i=1;i<=attempts;i++){
    if(cancel())return false
    try{await prepare();return !cancel()}catch{
      log('tailnet-not-ready',{attempt:i})
      if(i<attempts)await pause(5000)
    }
  }
  throw Object.assign(Error('Tailscale preflight failed'),{code:'TAILNET_NOT_READY'})
}

export function checkedRelease({remote,log,probe=probeRelease,origin=tailnetOrigin,current=()=>null}){
  return async (dir,options)=>{
    const route=current()
    let local=false,privateOK=false
    try{
      local=await probe(dir,options)
      if(local&&remote&&(!route||await route.ready())&&current()===route){
        privateOK=await probe(dir,{...options,origin:await origin()})
      }
    }catch{}
    if(current()!==route)return false
    const ok=local&&(!remote||privateOK)
    log(ok?'verified':'verification-failed',{local,...(remote?{tailscale:privateOK}:{})})
    return ok
  }
}
