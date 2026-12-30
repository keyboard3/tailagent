<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import { usePicture } from './pictureGallery'
const props = defineProps<{image:string | File; name:string}>()
const url = ref('')
const failed = ref(false)
const button = ref<HTMLButtonElement>()
watchEffect(cleanup=>{
  failed.value=false
  if (typeof props.image === 'string') url.value=props.image
  else {
    const blob = URL.createObjectURL(props.image)
    url.value=blob
    cleanup(()=>URL.revokeObjectURL(blob))
  }
})
const open = usePicture(button, ()=>url.value, ()=>props.name, ()=>failed.value)
</script>

<template>
  <span v-if="failed" class="image-error">{{ name }}暂时无法加载</span>
  <button v-else ref="button" class="chat-thumbnail" type="button" :aria-label="'查看大图 · ' + name" @click="open">
    <img :src="url" :alt="name" loading="lazy" decoding="async" @error="failed=true"/>
  </button>
</template>

<style scoped>
button { display:block; width:100%; height:100%; padding:0; border:1px solid var(--line); border-radius:12px; overflow:hidden; background:transparent; cursor:zoom-in }
img { display:block; width:100%; height:100%; object-fit:contain }
.image-error { font-size:13px; color:var(--muted); overflow-wrap:anywhere }
</style>
