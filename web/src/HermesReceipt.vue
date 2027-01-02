<script setup lang="ts">
import { computed } from 'vue'
import { Download, FileText } from 'lucide-vue-next'
import PictureGallery from './PictureGallery.vue'
import PictureTile from './PictureTile.vue'
import PlatformSentDiff from './PlatformSentDiff.vue'
import HermesImageViewer from './HermesImageViewer.vue'
import type {DisplayReceipt,ReadImage} from './hermesReceipts'

const props=defineProps<{entry:DisplayReceipt; standalone?:boolean; readImage?:ReadImage}>()
const pictures=computed(()=>props.entry.files?.filter(file=>/\.(png|jpe?g|gif|webp)$/i.test(file.name))??[])
function download(file:File){
  const link=document.createElement('a')
  const url=URL.createObjectURL(file.slice(0,file.size,'application/octet-stream'))
  link.href=url
  link.download=file.name
  link.click()
  window.setTimeout(()=>URL.revokeObjectURL(url),30000)
}
</script>

<template>
  <section class="hermes-receipt" aria-label="附件发送记录">
    <div class="receipt-title">
      {{ standalone?'最近一次附件发送 · ':'' }}{{ entry.desktop?'Hermes 已受理':'ACP 已尝试发送' }}
      <span v-if="!entry.files && !entry.receipt.items.some(item=>item.imageToken)"> · 原件未缓存</span>
    </div>
    <div v-for="(item,i) in entry.receipt.items" :key="i" class="receipt-item">
      <PlatformSentDiff v-if="entry.files?.[i] && /\.(diff|patch)$/i.test(item.name)" :file="entry.files[i]" />
      <span v-else class="receipt-name"><FileText :size="14" aria-hidden="true"/><bdi>{{ item.name }}</bdi></span>
      <span class="receipt-mode">{{ item.mode==='image'?'原生图片':'仅提供本机路径' }}</span>
      <button v-if="entry.files?.[i]" type="button" :aria-label="'保存本页原件 · '+item.name"
        title="保存本页原件" @click="download(entry.files[i])"><Download :size="15"/></button>
      <HermesImageViewer v-else-if="!standalone && entry.desktop && readImage &&
        typeof item.imageToken==='string' && item.imageToken" :key="item.imageToken" :token="item.imageToken"
        :name="item.name" :read="readImage" />
    </div>
    <PictureGallery v-if="pictures.length">
      <div class="chat-pictures picture-grid">
        <PictureTile v-for="(file,i) in pictures" :key="i" :image="file" :name="file.name" />
      </div>
    </PictureGallery>
    <slot />
  </section>
</template>

<style scoped>
.hermes-receipt { align-self:flex-end; margin:6px 0 0 auto; width:fit-content; max-width:100%; min-width:0; font-size:13px; color:var(--ink); text-align:left; }
.receipt-title,.receipt-mode { color:var(--muted); font-size:12px; }
.receipt-title { padding-block:4px; border-bottom:1px solid var(--line); }
.receipt-item,.receipt-name { display:flex; align-items:center; gap:6px; min-width:0; overflow-wrap:anywhere; }
.receipt-item { min-height:34px; flex-wrap:wrap; }
.receipt-name svg,.receipt-mode { flex:none; }
.receipt-mode { margin-left:auto; }
button { display:grid; place-items:center; border:0; border-radius:8px; width:34px; height:34px; flex:none; background:none; color:var(--muted); }
button:hover { color:var(--ink); background:var(--control-hover); }
</style>
