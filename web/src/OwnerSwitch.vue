<script setup lang="ts">
import { inject } from 'vue'
import { Monitor, ArrowLeftRight, SquarePen } from 'lucide-vue-next'
const control = inject<{ open:(id?:string)=>void; openNew:()=>void; host:string; waiting:boolean; direct:boolean; pendingControl:boolean; ready:boolean }>('ownerControl')
defineProps<{ thread?:string; action?:'new'|'continue' }>()
</script>
<template>
  <button v-if="control?.ready && action === 'new'" type="button" :disabled="control.pendingControl" class="owner-switch owner-new" @click="control.openNew()">
    <SquarePen :size="17" aria-hidden="true" /> 接管后新建会话
  </button>
  <button v-else-if="control?.ready && action === 'continue'" type="button" :disabled="control.pendingControl" class="text-button" @click="control.open(thread)">
    接管后继续
  </button>
  <button v-else-if="control?.ready" type="button" :disabled="control.pendingControl" class="owner-switch" :title="control.direct ? '等待任务完成并确认会话空闲后，切换到 Web 工作区；桌面占用的会话不会自动转移' : undefined" @click="control.open(thread)">
    <Monitor :size="17" /><span class="owner-host">{{control.host}} · {{control.waiting ? '等待交接' : '电脑主控'}}</span>
    <span class="owner-action">{{control.waiting ? '查看交接' : control.pendingControl ? '正在核对' : control.direct ? '接管电脑' : '查看连接'}} <ArrowLeftRight :size="15" /></span>
  </button>
</template>
<style scoped>
.owner-switch { display:flex; align-items:center; gap:8px; width:calc(100% - 32px); margin:-4px 16px 14px; min-height:44px; background:var(--raised); border:1px solid var(--line); color:var(--ink); border-radius:13px; padding:0 12px; font-size:13px; font-weight:550; }
.owner-host { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.owner-action { display:flex; align-items:center; flex-shrink:0; gap:7px; margin-left:auto; color:var(--green); }
.owner-new { color:var(--green); margin-bottom:10px; }
</style>
