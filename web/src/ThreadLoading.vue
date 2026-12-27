<script setup lang="ts">
import { ChevronDown, List, ListChecks, Menu, RefreshCw, Search, Settings } from 'lucide-vue-next'
import { ref, onMounted, onBeforeUnmount } from 'vue'

defineProps<{ shell?: boolean }>()
const slow = ref(false)
let timer: ReturnType<typeof setTimeout>
onMounted(() => { timer = setTimeout(() => { slow.value = true }, 5500) })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div :class="shell ? 'workspace loading-workspace' : 'loading-content'" role="status" aria-live="polite">
    <div :class="shell ? 'sidebar' : 'loading-content'">
      <template v-if="shell">
        <header class="sidebar-header" aria-hidden="true">
          <div class="brand">
            <img src="/mark.svg" width="37" height="37" alt="" />
            <div><strong>MobiDesk Relay</strong><span>Windows · 个人自托管</span></div>
          </div>
          <span class="icon-button"><Menu :size="21" /></span>
        </header>
        <div class="sidebar-mode" aria-hidden="true">
          <button class="text-button" disabled aria-pressed="true"><List :size="16" />会话</button>
          <button class="text-button" disabled><ListChecks :size="16" />任务中心</button>
        </div>
        <div class="sidebar-main" aria-hidden="true">
          <div class="search"><Search :size="17" />搜索标题或项目</div>
          <span class="icon-button refresh-list"><RefreshCw :size="17" /></span>
        </div>
      </template>
      <div :class="{ 'thread-list': shell }" class="placeholders">
        <span class="sr-only">正在加载会话列表</span>
        <p v-if="slow" class="slow">正在等待桌面端响应…</p>
        <div class="preview-lines" aria-hidden="true">
          <i class="heading"></i>
          <div v-for="(width, index) in [68, 45, 76, 59, 72, 51, 63]" :key="index" class="row">
            <i class="glyph"></i>
            <div><i :style="{width: width + '%'}"></i><i class="meta" :style="{width: (index % 3) * 6 + 22 + '%'}"></i></div>
            <i class="time"></i>
          </div>
        </div>
      </div>
      <footer v-if="shell" class="sidebar-footer" aria-hidden="true">
          <span class="text-button sidebar-menu"><Settings :size="17" />本地设置<ChevronDown :size="15" /></span>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.loading-content { display: contents; }
.loading-workspace { pointer-events: none; }
.loading-workspace .search { font-size: 16px; }
.loading-workspace button { opacity: 1; }
.placeholders { overflow: hidden; }
.preview-lines { padding-inline: 12px 14px; animation: appear .2s ease .12s backwards; }
.row { display: grid; grid-template-columns: 18px 1fr 30px; align-items: start; gap: 11px; padding: 14px 0; min-height: 62px; }
i { display: block; height: 12px; border-radius: 5px; background: color-mix(in srgb, var(--muted) 15%, transparent); }
.heading { width: 53px; height: 10px; margin: 16px 0 8px; }
.glyph { width: 16px; height: 15px; border-radius: 5px 5px 5px 1px; }
.time, .meta { height: 9px; opacity: .7; }
.meta { margin-top: 10px; }
.time { margin-top: 2px; }
.slow { margin: 12px; font-size: 13px; color: var(--muted); }
@keyframes appear { from { opacity: 0; } to { opacity: 1; } }
@keyframes breathe { 50% { opacity: .58; } }
@media (prefers-reduced-motion: no-preference) {
  .row { animation: breathe 2.2s ease-in-out infinite; }
  .row:nth-child(2n) { animation-delay: .18s; }
}
@media (prefers-reduced-motion: reduce) { .preview-lines { animation: none; } }
</style>
