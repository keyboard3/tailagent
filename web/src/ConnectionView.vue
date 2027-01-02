<script setup lang="ts">
import { CircleAlert, LoaderCircle, Pause } from 'lucide-vue-next'
defineProps<{title:string; message?:string; failed?:boolean; paused?:boolean}>()
defineEmits<{retry:[]}>()
</script>

<template>
  <main class="connection-view">
    <header v-if="$slots.navigation" class="phone-header"><slot name="navigation"/></header>
    <section>
      <div role="status">
        <CircleAlert v-if="failed" :size="24" aria-hidden="true"/>
        <Pause v-else-if="paused" :size="24" aria-hidden="true"/>
        <LoaderCircle v-else class="spinner" :size="22" aria-hidden="true"/>
        <h1>{{ title }}</h1>
        <p v-if="message">{{ message }}</p>
      </div>
      <slot/>
      <button v-if="failed" type="button" @click="$emit('retry')">重试</button>
      <details v-if="failed && $slots.help"><summary>排查建议</summary><slot name="help"/></details>
    </section>
  </main>
</template>

<style scoped>
.connection-view { height:100dvh; overflow:auto; display:flex; flex-direction:column; background:var(--base); color:var(--ink) }
.phone-header { display:flex; align-items:center; flex:none; min-height:54px; padding:calc(5px + env(safe-area-inset-top)) 12px 5px max(10px,env(safe-area-inset-left)) }
.phone-header :deep(.platform-menu) { margin:0 }
.phone-header :deep(.platform-menu .platform-current) { background:transparent; border:0; font-size:16px; padding-inline:10px }
.phone-header :deep(.platform-choices) { width:min(280px,calc(100vw - 40px)) }
section { margin:auto; padding:32px 0 86px; width:min(340px,calc(100% - 48px)); text-align:center; overflow-wrap:anywhere }
.spinner, p, details { color:var(--muted) }
h1 { margin:14px 0 0; font-size:18px; line-height:1.45; font-weight:550 }
p, details { margin:6px 0 0; font-size:14px; line-height:1.6; text-wrap:pretty }
section > button { margin:22px 0 4px; background:var(--ink); color:var(--base); border:0; border-radius:99px; padding:0 26px; min-height:42px; font-size:14px; font-weight:550 }
summary { cursor:pointer; padding:10px; font-size:13px }
@media (prefers-reduced-motion:no-preference) {
  .spinner { animation:rotate 1s linear infinite }
  @keyframes rotate { to { transform:rotate(360deg) } }
}
</style>
