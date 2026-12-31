import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {isAbsolute} from 'node:path'

const execute=promisify(execFile)
function name(value){
  if(typeof value!=='string'||!value.trim()||value.length>160||/[\x00-\x1f\x7f]/.test(value))throw Error('Invalid name')
  return value.trim()
}

function quota(stdout){
  const {status,command}=JSON.parse(stdout)
  const groups=command?.data?.groups
  if(status!=='SUCCESS'||command?.name!=='usage'||!Array.isArray(groups)||!groups.length)throw Error('Invalid usage')
  return {groups:groups.map(group=>{
    if(!Array.isArray(group?.buckets)||!group.buckets.length)throw Error('Invalid group')
    return {name:name(group.name),buckets:group.buckets.map(bucket=>{
      const {remaining_fraction:remainingFraction,reset_time:resetTime}=bucket
      if(!Number.isFinite(remainingFraction)||remainingFraction<0||remainingFraction>1||
        typeof resetTime!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(resetTime)||
        !Number.isFinite(Date.parse(resetTime)))throw Error('Invalid bucket')
      return {name:name(bucket.name),remainingFraction,resetTime}
    })}
  }),checkedAt:Math.floor(Date.now()/1000)}
}

function models(stdout){
  const lines=stdout.trimEnd().split(/\r?\n/)
  if(lines[0]==='Fetching available models...')lines.shift()
  if(!lines.length)throw Error('No models')
  const ids=new Set()
  return {models:lines.map(line=>{
    const [value,label,...extra]=line.split('\t')
    if(extra.length||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/.test(value)||ids.has(value))throw Error('Invalid model')
    ids.add(value)
    return {value,label:name(label)}
  })}
}

export function availableAgy(entry,access){
  return !access.proxy&&typeof access.authorize==='function'&&typeof entry?.executable==='string'&&isAbsolute(entry.executable)
}

// Cache only within the owner's connection. Never hold the mutation lock while querying usage.
export async function queryAgy(p,entry,action,run=execute){
  if(action!=='quota'&&action!=='models')throw Error('Invalid query')
  const cache=p.queries??=new Map()
  const prior=cache.get(action)
  if(prior?.entry===entry&&Date.now()<prior.expires)return prior.promise
  const item={entry,expires:Infinity}
  const args=action==='quota'?['usage','--json']:['models']
  item.promise=run(entry.executable,args,{
    env:entry.env??{},cwd:p.cwd,shell:false,windowsHide:true,timeout:25000,killSignal:'SIGKILL',maxBuffer:256*1024
  }).then(({stdout})=>action==='quota'?quota(stdout):models(stdout))
    .finally(()=>{item.expires=Date.now()+15000})
  cache.set(action,item)
  return item.promise
}
