<script setup lang="ts">
import {computed,onBeforeUnmount,ref} from 'vue'
import {Download,FileDown,Package,Smartphone} from 'lucide-vue-next'

export type Artifact={id:string;name:string;sha256?:string}
const props=defineProps<{file:Artifact;generation:string;session:string;epoch:string}>()
const native=/TailAgentArtifacts\/1\b/.test(navigator.userAgent)
const oldClient=!native&&/TailAgentMobile\//.test(navigator.userAgent)
const android=/Android/i.test(navigator.userAgent)
const apk=computed(()=>/\.apk$/i.test(props.file.name))
const progress=ref<number>()
const error=ref('')
const done=ref(false)
let controller:AbortController|undefined
onBeforeUnmount(()=>controller?.abort())

function nativeLink(mode:'install'|'save'){
  return 'tailagent-artifact://download?'+new URLSearchParams({session:props.session,artifact:props.file.id,
    epoch:props.epoch,generation:props.generation,mode,name:props.file.name})
}
async function save(){
  if(controller)return
  const abort=controller=new AbortController()
  const timer=setTimeout(()=>abort.abort(),185000)
  progress.value=0
  error.value=''
  done.value=false
  try{
    const response=await fetch('/api/owner/platforms/dshphone/'+props.session,{
      method:'POST',redirect:'error',cache:'no-store',credentials:'same-origin',signal:abort.signal,
      headers:{'X-Mobile-Request':'1','X-Owner-Generation':props.generation,'Content-Type':'application/json'},
      body:JSON.stringify({action:'download',epoch:props.epoch,artifact:props.file.id})
    })
    if(!response.ok)throw Error((await response.json().catch(()=>null))?.message||'文件暂时不可用。')
    const size=Number(response.headers.get('Content-Length'))
    const expected=response.headers.get('X-Artifact-SHA256')
    if(!response.body||!Number.isSafeInteger(size)||size<1||size>128*1024*1024||
       !expected||!/^[a-f0-9]{64}$/.test(expected)||
       decodeURIComponent(response.headers.get('X-Artifact-Name')||'')!==props.file.name)
      throw Error('下载信息无效，请重新打开会话。')
    const bytes=new Uint8Array(size)
    const reader=response.body.getReader()
    let count=0
    for(;;){
      const part=await reader.read()
      if(part.done)break
      if(count+part.value.length>size)throw Error('文件大小不符。')
      bytes.set(part.value,count)
      count+=part.value.length
      progress.value=Math.floor(100*count/size)
    }
    if(count!==size)throw Error('文件未下载完整。')
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('')
    if(digest!==expected||props.file.sha256&&digest!==props.file.sha256)throw Error('文件校验失败，已停止保存。')
    if(abort.signal.aborted)return
    const url=URL.createObjectURL(new Blob([bytes],{type:apk.value?'application/vnd.android.package-archive':'application/octet-stream'}))
    const a=document.createElement('a')
    a.href=url
    a.download=props.file.name
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(()=>URL.revokeObjectURL(url),60000)
    done.value=true
  }catch(e){
    error.value=abort.signal.aborted?'下载已取消或超时。':e instanceof Error&&!(e instanceof TypeError)?e.message:'连接中断或文件校验失败。'
  }finally{
    abort.abort()
    clearTimeout(timer)
    progress.value=undefined
    controller=undefined
  }
}
</script>
<template>
  <section class="artifact" aria-label="会话文件">
    <div class="file">
      <component :is="apk?Package:FileDown" :size="22" aria-hidden="true"/>
      <div><strong dir="auto">{{ file.name }}</strong><small>{{ apk?'Android 安装包':'文件' }} · DSH Phone</small></div>
    </div>
    <p v-if="oldClient">请在手机浏览器打开这条会话，或更新 TailAgent 客户端后下载。</p>
    <div v-else class="actions">
      <template v-if="native">
        <a v-if="apk" :href="nativeLink('install')"><Smartphone :size="16"/>下载安装</a>
        <a :href="nativeLink('save')"><Download :size="16"/>保存文件</a>
      </template>
      <button v-else-if="progress!==undefined" type="button" @click="controller?.abort()">取消下载 · {{ progress }}%</button>
      <button v-else type="button" @click="save"><Download :size="16"/>{{ error?'重试下载':done?'重新下载':apk?'下载 APK':'保存文件' }}</button>
    </div>
    <progress v-if="progress!==undefined" :value="progress" max="100" aria-label="下载进度"/>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="done" role="status">文件校验通过，已请求浏览器保存。{{ apk&&android?'请从下载列表打开 APK，按系统提示安装。':'' }}</p>
    <details v-if="file.sha256"><summary>SHA-256</summary><code>{{ file.sha256 }}</code></details>
  </section>
</template>
<style scoped>
.artifact{max-width:420px;border:1px solid var(--border,#8885);padding:14px;border-radius:16px;margin:12px 0;overflow-wrap:anywhere}
.file,.actions,.actions :is(a,button){display:flex;align-items:center;gap:10px}
.file svg{flex:none}
.file strong{font-size:15px}
.file small,.artifact p,.artifact details{display:block;color:var(--muted);font-size:13px;line-height:1.5}
.artifact :is(p,details,progress),.actions{margin:10px 0 0}
.actions{flex-wrap:wrap}
.actions :is(a,button){cursor:pointer;justify-content:center;min-height:42px;text-decoration:none;border:0;border-radius:12px;padding:0 14px;font:inherit;font-size:14px;color:inherit;background:var(--control)}
.actions :first-child{background:var(--green);color:var(--surface)}
.artifact progress{width:100%;accent-color:var(--green)}
.artifact summary{cursor:pointer}
</style>
