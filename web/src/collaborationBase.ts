import { computed, onBeforeUnmount, ref, type Ref } from 'vue'
import { localGet, localSet } from './platform'

type Candidate = { platform:'hermes'; profile:string; destination:string }
type Readable<T> = Readonly<Ref<T>>
export type CollaborationBase = {
  current: Readable<Candidate | undefined>
  available: Readable<boolean>
  inspect(): Promise<Candidate>
  save(value?: Candidate): void
  snapshot(): string
  readonly preference: Readable<string>
}

function parse(raw:string):Candidate | undefined {
  try {
    const data=JSON.parse(raw)
    if(data?.platform==='hermes' && typeof data.profile==='string' && /^[a-zA-Z0-9][\w-]{0,63}$/.test(data.profile) &&
      typeof data.destination==='string' && /^[\w-]{43}$/.test(data.destination))
      return {platform:'hermes',profile:data.profile,destination:data.destination}
  } catch { /* Ignore malformed browser preferences. */ }
}

export function useCollaborationBase(scope:Readable<string>, available:Readable<boolean>,
  identity:()=>string, inspectTarget:(valid:()=>boolean)=>Promise<Pick<Candidate,'profile'|'destination'>>):CollaborationBase {
  const key=computed(()=>scope.value ? 'tailagent:collaboration:'+encodeURIComponent(scope.value) : '')
  const revision=ref(0)
  const snapshot=()=>key.value ? localGet(key.value) : ''
  const raw=computed(()=>{
    void revision.value
    return snapshot()
  })
  const current=computed(()=>parse(raw.value))
  function changed(event:StorageEvent){
    if(!event.key || event.key===key.value)revision.value++
  }
  window.addEventListener('storage',changed)
  onBeforeUnmount(()=>window.removeEventListener('storage',changed))

  // Inspection only attests to a destination. No ticket or authorization is stored.
  let pending:{candidate:Candidate; valid:()=>boolean}|undefined
  let serial=0
  const stale='配置或连接已变化，请重新核对。'
  return {
    current,available,snapshot,preference:raw,
    async inspect(){
      pending=undefined
      const attempt=++serial
      const owner=identity(), previous=snapshot(), expires=Date.now()+300000
      const valid=()=>attempt===serial && available.value && owner===identity() && previous===snapshot() && Date.now()<expires
      if(!valid())throw Error(stale)
      const {profile,destination}=await inspectTarget(valid)
      if(!valid())throw Error(stale)
      const candidate:Candidate={platform:'hermes',profile,destination}
      pending={candidate,valid}
      return {...candidate}
    },
    save(value){
      if(!key.value || (value && (!pending?.valid() || value.platform!==pending.candidate.platform ||
        value.profile!==pending.candidate.profile || value.destination!==pending.candidate.destination)))throw Error(stale)
      const data=value ? JSON.stringify(pending!.candidate) : ''
      try {
        if((localStorage.getItem(key.value)??'')!==raw.value)throw Error(stale)
        localSet(key.value,data)
        if((localStorage.getItem(key.value)??'')!==data)throw Error()
      } catch(error) {
        if(error instanceof Error && error.message===stale)throw error
        throw Error('无法保存协作基座，请允许此浏览器使用本地存储。')
      } finally {
        revision.value++
      }
      serial++
      pending=undefined
    }
  }
}
