<script setup lang="ts">
import { ref } from 'vue'
import { Check, ClipboardCheck, CornerUpLeft } from 'lucide-vue-next'
import ChangePreview from './ChangePreview.vue'
import type { Turn } from './thread'

export type Review = {
  turnId: string
  state: 'tracking' | 'pending' | 'accepted' | 'incomplete'
  replyId?: string
  checksLimited?: boolean
  checks: { label: string; state: 'passed' | 'failed' | 'unknown' }[]
}
const props = defineProps<{
  review: Review; turn: Turn; disabled: boolean; unconfirmed: boolean
}>()
const emit = defineEmits<{ accept: [id: string]; return: [id: string, text: string] }>()
const feedback = defineModel<string>({ required: true })
const editing = ref(!!feedback.value)
const root = ref<HTMLElement>()
const states = { passed: '通过', failed: '失败', unknown: '结果未知' }
function showReply() {
  const items = root.value?.closest('.phone-turn')?.querySelectorAll<HTMLElement>('[data-message]') ?? []
  const answer = Array.from(items).find(item => item.dataset.message === props.review.replyId)
  answer?.scrollIntoView({ block: 'start' })
}
</script>

<template>
  <section ref="root" class="task-review" :data-state="review.state" aria-label="任务验收" tabindex="-1">
    <header>
      <Check v-if="review.state==='accepted'" :size="17" />
      <ClipboardCheck v-else :size="17" />
      <strong>{{ review.state==='accepted' ? '已验收' : review.state==='tracking' ? '完成后验收' :
        review.state==='pending' ? '待验收' : '暂不可验收' }}</strong>
      <button v-if="review.replyId" class="link" type="button" @click="showReply">查看最后回复</button>
    </header>
    <p v-if="review.state==='incomplete'">本轮未成功结束或没有可核对的最终回复。</p>
    <template v-if="review.state==='pending'">
      <ChangePreview v-if="turn.edits?.files.length" :edits="turn.edits" />
      <p v-else>本轮没有可预览的代码变更。</p>
      <template v-if="review.checks.length">
        <p>{{ review.checksLimited ? '最近 12 条检查' : '本轮检查' }} · 按命令执行结果显示</p>
        <ul aria-label="本轮验证结果">
          <li v-for="(check, i) in review.checks" :key="i" :class="check.state">{{ check.label }} · {{ states[check.state] }}</li>
        </ul>
      </template>
      <p v-else>未找到可核实的验证记录。</p>
      <p v-if="unconfirmed" role="status">修改意见的回执待核对，请勿重复发送。</p>
      <form v-else-if="editing" @submit.prevent="emit('return', review.turnId, feedback.trim())">
        <textarea v-model="feedback" rows="3" maxlength="4000" aria-label="修改意见" :disabled="disabled"
          placeholder="说明需要修改的地方，发送到原会话…" />
        <div class="actions">
          <button type="button" class="phone-secondary" :disabled="disabled" @click="editing=false">取消</button>
          <button type="submit" class="phone-primary" :disabled="disabled || !feedback.trim()">发送修改意见</button>
        </div>
      </form>
      <div v-else class="actions">
        <button type="button" class="phone-secondary" :disabled="disabled" @click="editing=true"><CornerUpLeft :size="15"/>退回修改</button>
        <button type="button" class="phone-primary" :disabled="disabled" @click="emit('accept', review.turnId)"><Check :size="16"/>确认完成</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.task-review { margin-top: 14px; font-size: 14px; line-height: 1.55; scroll-margin-block: 16px; color: var(--green) }
.task-review[data-state=pending] { padding: 12px 14px 14px; border: 1px solid var(--edge); border-radius: 16px; background: var(--raised); color: var(--ink) }
.task-review:focus-visible { outline: 2px solid var(--green); outline-offset: 2px }
header, .actions, .actions button, ul { display: flex; align-items: center; gap: 7px }
header { color: var(--green) }
.link { margin-left: auto; background: none; border: 0; color: inherit; padding: 6px 0; font-size: 13px }
p { font-size: 13px; margin: 8px 0; color: var(--muted) }
ul { list-style: none; padding: 0; flex-wrap: wrap; margin: 10px 0 }
li { padding: 3px 9px; border-radius: 7px; font-size: 13px; background: var(--control) }
.passed { color: var(--green) }
.failed { color: var(--danger, #b54137) }
.actions { margin-top: 12px; flex-wrap: wrap; justify-content: flex-end }
.actions button { min-height: 40px; justify-content: center; padding: 8px 12px; flex: 1 0 auto }
textarea { box-sizing: border-box; width: 100%; padding: 10px; font: inherit; font-size: 16px; border: 1px solid var(--edge); background: var(--base); border-radius: 10px; color: var(--ink); resize: vertical }
</style>
