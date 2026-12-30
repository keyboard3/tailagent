<script setup lang="ts">
import { toRef } from 'vue'
import { usePush } from './usePush'

const props = defineProps<{ scope?:string; generation: string; host?: string; open: boolean }>()
const { busy, message, preparation, showEnable, showDisable, showTest, testing, enable, disable, sendTest, details: pushDetails, toggleDetails } = usePush({
  settingsOpen: toRef(props, 'open'),
  headers: { ...(props.scope ? {'X-Mobile-Scope':props.scope} : {'X-Owner-Generation': props.generation}), 'X-Mobile-Request': '1' },
  host: props.host,
})
</script>

<template>
  <section class="inbox-push" aria-labelledby="inbox-push-title">
    <h3 id="inbox-push-title">系统通知</h3>
    <p>锁屏可接收待答和待审批提醒。点击通知查看站内待办。通知不可用时也可查看站内待办。</p>
    <p id="inbox-push-status" role="status">{{ message }}</p>
    <label v-if="showTest">
      <input type="checkbox" :checked="pushDetails" :disabled="busy || testing"
        @click.prevent="toggleDetails"> 在此设备锁屏显示会话名、回复摘要和待办详情
    </label>
    <div v-if="showEnable || showDisable || showTest" class="inbox-push-actions">
      <button v-if="showEnable" class="phone-secondary" type="button" aria-describedby="inbox-push-status"
        :disabled="busy || preparation === 'loading'" @click="enable">
        {{ preparation === 'failed' ? '重试准备通知' : '开启系统通知' }}
      </button>
      <button v-if="showTest" class="phone-secondary" type="button" aria-describedby="inbox-push-status"
        :disabled="busy || testing" @click="sendTest">发送测试通知</button>
      <button v-if="showDisable" class="phone-secondary" type="button" aria-describedby="inbox-push-status"
        :disabled="busy || testing" @click="disable">关闭此设备的系统通知</button>
    </div>
  </section>
</template>

<style scoped>
.inbox-push { display: grid; gap: 8px; }
h3, p { margin: 0; }
h3 { font-size: 14px; }
p { font-size: 13px; line-height: 1.45; }
.inbox-push-actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
