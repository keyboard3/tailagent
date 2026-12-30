<script setup lang="ts">
import { inject, computed } from 'vue'
import PictureGallery from './PictureGallery.vue'
import PictureTile from './PictureTile.vue'
import './pictureGrid.css'

type Picture = { url: string; alt: string }
const workspaceBase=inject('sharedWorkspaceBase','/api/shared/workspace')
const props = defineProps<{ threadId: string; sharedGeneration?:string; scope?: string; images?: Picture[] }>()
const sources = computed(() => (props.images ?? []).filter(image => {
  const prefix = (props.sharedGeneration ? '/api/shared/workspace' : '/api') + '/threads/' + props.threadId + '/images/'
  const suffix = props.sharedGeneration ? '?generation=' + encodeURIComponent(props.sharedGeneration) : props.scope ? '?scope=' + encodeURIComponent(props.scope) : ''
  if (!image.url.startsWith(prefix) || !image.url.endsWith(suffix)) return false
  return /^[a-zA-Z0-9_-]{32}$/.test(image.url.slice(prefix.length, image.url.length - suffix.length))
 }).map(image=>props.sharedGeneration ? {...image,url:workspaceBase+image.url.slice('/api/shared/workspace'.length)} : image))
</script>

<template>
  <PictureGallery v-if="sources.length">
    <div class="chat-pictures picture-grid">
      <PictureTile v-for="(image,i) in sources" :key="image.url+':'+i" :image="image.url" :name="image.alt || '会话图片'"/>
    </div>
  </PictureGallery>
</template>
