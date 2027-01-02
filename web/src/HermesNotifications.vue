<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
const props=defineProps<{publicKey:string;epoch:string;api:(path:string,body?:Record<string,unknown>)=>Promise<any>}>()
const enabled=ref(false)
const busy=ref(true)
const message=ref('')
const ready=ref(false)
let registration:ServiceWorkerRegistration|undefined
let subscription:PushSubscription|null=null
let gone=false
let timer:number|undefined
const scope='/hermes-notifications/'
async function configure(mode:'enable'|'disable'|'status'){
  if(gone||!subscription)return
  const result=await props.api('/platforms/hermes',{action:'notifications',mode,epoch:props.epoch,subscription:subscription.toJSON()})
  if(typeof result?.enabled!=='boolean'||(mode!=='status'&&result.enabled!==(mode==='enable')))throw Error()
  enabled.value=result.enabled
}
async function prepare(){
  if(!window.isSecureContext||!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)){
    message.value='当前浏览器不支持系统通知。请通过 HTTPS 直连，在手机上从主屏幕打开。'
    busy.value=false
    return
  }
  busy.value=true
  message.value=''
  try{
    // A separate registration keeps Codex and Hermes unsubscribe operations independent.
    const worker=await navigator.serviceWorker.register('/sw.js',{scope})
    if(!worker.active){
      await new Promise<void>((resolve,reject)=>{
        const candidate=worker.installing||worker.waiting
        if(!candidate)return reject()
        const check=()=>{
          if(candidate.state==='activated')resolve()
          else if(candidate.state==='redundant')reject()
        }
        candidate.addEventListener('statechange',check)
        timer=window.setTimeout(reject,12000)
        check()
      })
    }
    if(gone||new URL(worker.scope).pathname!==scope)return
    registration=worker
    subscription=await worker.pushManager.getSubscription()
    if(subscription)await configure('status')
    ready.value=true
  }catch{message.value='无法确认通知状态，请检查浏览器权限和直连状态。'}
  finally{clearTimeout(timer);busy.value=false}
}
async function toggle(){
  if(busy.value||!registration||!ready.value)return
  busy.value=true
  message.value=''
  try{
    if(enabled.value)await configure('disable')
    else{
      const base64=props.publicKey.replace(/-/g,'+').replace(/_/g,'/')
      const key=Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length/4)*4,'=')),ch=>ch.charCodeAt(0))
      subscription??=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key})
      const old=subscription.options?.applicationServerKey
      if((subscription.expirationTime&&subscription.expirationTime<=Date.now())||
          (old&&(old.byteLength!==key.length||new Uint8Array(old).some((byte,i)=>key[i]!==byte)))){
        await subscription.unsubscribe()
        subscription=null
        message.value='设备订阅已过期，请再次开启。'
        return
      }
      if(Notification.permission!=='granted')throw Error()
      await configure('enable')
    }
  }catch{
    ready.value=false
    message.value=Notification.permission==='denied'?'系统通知权限已关闭，请在系统设置中允许。':'未确认更改，请重新核对通知状态。'
  }finally{busy.value=false}
}
onMounted(prepare)
onBeforeUnmount(()=>{gone=true;clearTimeout(timer)})
</script>
<template>
  <div class="notice-setting">
    <div class="line"><div>Hermes 系统通知<small>{{ready?(enabled?'已开启':'已关闭'):'未确认'}}</small></div>
      <button v-if="ready" :disabled="busy" @click="toggle">{{enabled?'关闭通知':'开启通知'}}</button>
      <button v-else-if="message" @click="prepare">重新核对</button>
    </div>
    <p v-if="message" role="status">{{message}}</p>
    <p>仅提醒本次直连期间已打开会话的新待办、完成和失败事件。锁屏隐藏详情，断开或服务重启后需要重新开启。</p>
  </div>
</template>
<style scoped>
.line{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:20px 0;border-bottom:1px solid var(--line)}
small,p{display:block;margin:6px 0;color:var(--muted);font-size:13px;line-height:1.6}
button{background:var(--ink);color:var(--base);border:0;border-radius:20px;padding:9px 15px;cursor:pointer;flex:none}
button:disabled{opacity:.5}
</style>
