<script setup lang="ts">
import { ref } from 'vue'
import { Bell, Ellipsis } from 'lucide-vue-next'
import type { usePush } from './usePush'

const props = defineProps<{ controller: ReturnType<typeof usePush> }>()
const { busy, testing, preparation, message, showEnable, showDisable, showTest, enable, disable, sendTest } = props.controller
const more = ref(false)
</script>

<template>
  <div class="push-settings">
    <div class="push-row">
      <Bell :size="16" aria-hidden="true" />
      <span>系统通知</span>
      <button v-if="showTest || (showEnable && showDisable)" class="push-more" type="button"
        aria-label="更多通知操作" :aria-expanded="more" @click="more = !more">
        <Ellipsis :size="18" />
      </button>
      <button type="button" role="switch" aria-label="系统通知" :aria-checked="showDisable && !showEnable"
        :class="{ 'push-enable': showEnable, 'push-disable': showDisable && !showEnable }"
        :disabled="busy || testing || (!showEnable && !showDisable) || (showEnable && preparation === 'loading')"
        @click="more = false; showEnable ? enable() : disable()">
        <span />
      </button>
    </div>
    <button v-if="more && showTest" class="text-button push-test" type="button"
      :disabled="busy || testing" @click="sendTest">发送测试通知</button>
    <button v-if="more && showEnable && showDisable" class="text-button" type="button"
      :disabled="busy" @click="more = false; disable()">关闭此设备的系统通知</button>
    <p v-if="message" id="push-status" role="status">{{ message }}</p>
  </div>
</template>

<style scoped>
.push-row { display: flex; align-items: center; gap: 8px; min-height: 40px; font-size: 14px; }
.push-row > span { flex: 1; }
.push-row button { display: grid; place-items: center; height: 40px; min-width: 36px; padding: 0; background: transparent; border: 0; color: var(--muted); }
[role=switch] span { display: flex; align-items: center; width: 36px; height: 22px; padding: 3px; box-sizing: border-box; background: var(--muted); border-radius: 20px; }
[role=switch] span::before { content: ''; width: 16px; height: 16px; background: white; border-radius: 50%; }
[aria-checked=true] span { background: var(--green); justify-content: flex-end; }
p { margin: 0 0 4px; color: var(--muted); font-size: 12px; line-height: 1.5; }
</style>
