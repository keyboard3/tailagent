<script setup lang="ts">
import { Globe, Monitor } from 'lucide-vue-next'

defineProps<{ title?: string; context?: string; web?: boolean; shared?: boolean; fullAccess?: boolean }>()
</script>

<template>
  <div class="workspace-heading">
    <h1 v-if="title" :title="title">{{ title }}</h1>
    <div class="breadcrumb" :title="context">
      <slot name="source">
        <Globe v-if="web" :size="15" aria-hidden="true" /><Monitor v-else :size="15" aria-hidden="true" />
        <span>{{ fullAccess ? '完整访问' : shared ? '共享工作区' : web ? 'Web 主控' : '桌面主控' }}</span>
      </slot>
      <span v-if="context" class="workspace-context">· {{ context }}</span>
    </div>
  </div>
</template>

<style scoped>
.workspace-heading { display: flex; flex: 1; min-width: 0; align-items: center; gap: 12px; overflow: hidden; }
h1 { min-width: 0; font-size: 15px; font-weight: 600; line-height: 1.4; margin: 0; }
h1, .workspace-context { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.breadcrumb { flex: none; max-width: 48%; white-space: nowrap; }
.breadcrumb:only-child { max-width: 100%; }
@media (max-width: 960px) { .workspace-context { display: none; } .breadcrumb { max-width: none; } }
@media (max-width: 760px) {
  .workspace-heading { align-items: flex-start; flex-direction: column; gap: 1px; }
  h1 { width: 100%; font-size: 14px; }
  .breadcrumb { font-size: 11px; gap: 4px; }
  .breadcrumb svg { width: 13px; height: 13px; }
}
@media (max-width: 375px) { .breadcrumb svg { display: none; } }
</style>
