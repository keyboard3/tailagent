<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { Download, X, ZoomIn, ZoomOut } from 'lucide-vue-next'
import ZoomSurface from './ZoomSurface.vue'
import type { ReadImage } from './hermesReceipts'

const props=defineProps<{token:string;name:string;read:ReadImage}>()
const dialog=ref<HTMLDialogElement>()
const opened=ref(false)
const url=ref('')
const failed=ref(false)
const zoom=ref(false)
let request=0

function release(){
  request++
  if(url.value)URL.revokeObjectURL(url.value)
  url.value=''
  zoom.value=false
}
function fail(){
  release()
  failed.value=true
}
function close(){
  release()
  opened.value=false
  window.removeEventListener('pagehide',close)
}
onBeforeUnmount(close)

async function open(){
  if(opened.value)return
  opened.value=true
  failed.value=false
  window.addEventListener('pagehide',close)
  await nextTick()
  if(!dialog.value||!opened.value)return
  dialog.value.showModal()
  const active=++request
  try{
    const {mime,data}=await props.read(props.token)
    if(active!==request||!dialog.value?.open)return
    if(!/^image\/(png|jpeg|gif|webp)$/.test(mime)||typeof data!=='string'||!data)throw Error()
    const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0))
    url.value=URL.createObjectURL(new Blob([bytes],{type:mime}))
  }catch{
    if(active===request)fail()
  }
}
</script>

<template>
  <button class="view-copy" type="button" aria-haspopup="dialog" @click="open">查看发送时的图片</button>
  <Teleport v-if="opened" to="body">
    <dialog ref="dialog" class="image-copy" aria-label="发送时的图片" @close="close" @click.self="dialog?.close()">
      <div class="controls">
        <bdi>{{ name }}</bdi>
        <button v-if="url" type="button" :aria-label="zoom?'适合屏幕':'查看原尺寸'" @click="zoom=!zoom">
          <ZoomOut v-if="zoom"/><ZoomIn v-else/>
        </button>
        <a v-if="url" :href="url" :download="name" aria-label="保存图片"><Download /></a>
        <button type="button" aria-label="关闭图片" autofocus @click="dialog?.close()"><X /></button>
      </div>
      <ZoomSurface v-if="url" v-model:zoom="zoom" class="surface" :class="{original:zoom}" @dismiss="dialog?.close()">
        <img :src="url" :alt="name" @error="fail" />
      </ZoomSurface>
      <p v-else role="status">{{ failed?'图片副本无法读取，可能已失效。请刷新会话后重试。':'正在读取图片…' }}</p>
      <p>TailAgent 保存的发送副本，无法确认模型是否已读。</p>
    </dialog>
  </Teleport>
</template>

<style scoped>
.view-copy { flex-basis:100%; min-height:34px; border:0; background:none; color:var(--ink); text-align:right; text-decoration:underline; text-underline-offset:3px; }
.image-copy { box-sizing:border-box; inset:0; width:100%; height:100dvh; max-width:none; max-height:none; margin:0; border:0; padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom); color:white; background:#101010; }
.image-copy[open] { display:flex; flex-direction:column; }
.controls { display:flex; align-items:center; gap:4px; padding:6px 12px; font-size:14px; }
.controls bdi { flex:1; min-width:0; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
.controls :is(button,a) { display:grid; place-items:center; color:inherit; border:0; background:none; width:44px; height:44px; }
.surface { display:flex; flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; }
img { margin:auto; flex:none; max-width:100%; max-height:100%; object-fit:contain; }
.original img { max-width:none; max-height:none; }
p { margin:12px; font-size:13px; text-align:center; }
p[role=status] { margin:auto; }
</style>
