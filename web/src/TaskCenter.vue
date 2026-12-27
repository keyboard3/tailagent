<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronRight, LoaderCircle, RefreshCw, Search } from 'lucide-vue-next'
import { projectLabel, titleOf, type Thread } from './thread'
import type { Reply } from './useReplies'

type Status = 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown' | 'waitingAnswer' | 'waitingApproval' | 'waitingBoth' | 'queued'
type Task = { thread: Thread; status: Status; observedAt?: number }
type TaskPage = { now: number; tasks: Task[] }

const props = defineProps<{
  active: boolean
  pollInterval: number
  selectedId?: string
  unreadIds: ReadonlySet<string>
  replies: readonly Reply[]
  load: (signal: AbortSignal) => Promise<TaskPage>
}>()
const emit = defineEmits<{ open: [thread: Thread]; 'open-reply': [reply: Reply] }>()

const statusNames: Record<Status, string> = {
  waitingAnswer: '待答', waitingApproval: '待审批', waitingBoth: '待审批和答题',
  running: '运行中', queued: '排队中', completed: '已完成',
  failed: '执行失败', interrupted: '中断待确认', unknown: '状态未知',
}
const attentionStatuses: Status[] = ['waitingAnswer', 'waitingApproval', 'waitingBoth']
const activeStatuses: Status[] = ['running', 'queued']
const historyStatuses: Status[] = ['completed', 'failed']
const uncertainStatuses: Status[] = ['interrupted', 'unknown']
const groups: { id: string; label: string; statuses: Status[] }[] = [
  { id: 'active', label: '进行中', statuses: activeStatuses },
  { id: 'attention', label: '等你处理', statuses: attentionStatuses },
  { id: 'done', label: '最近一轮已结束', statuses: historyStatuses },
  { id: 'issues', label: '状态待确认', statuses: uncertainStatuses },
]
const filters: { id: string; label: string; statuses?: Status[] }[] = [
  { id: 'all', label: '全部' },
  { id: 'active', label: '进行中', statuses: activeStatuses },
  { id: 'attention', label: '待处理', statuses: attentionStatuses },
  { id: 'done', label: '已结束', statuses: ['completed'] },
  { id: 'issues', label: '异常与未知', statuses: ['failed', ...uncertainStatuses] },
]
const filter = ref('all')
const sort = ref('status')
const query = ref('')
const page = ref<TaskPage>()
const loading = ref(false)
const error = ref('')
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const checkTimeFormat = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hourCycle: 'h23' })

function timeOf(at: number | undefined, format = timeFormat) {
  if (!at || Number.isNaN(new Date(at).getTime())) return undefined
  return { text: format.format(at), datetime: new Date(at).toISOString() }
}

const repliesByThread = computed(() => new Map(props.replies.map(reply => [reply.thread.id, reply])))
const visibleGroups = computed(() => {
  const term = query.value.trim().toLocaleLowerCase()
  const statuses = filters.find(choice => choice.id === filter.value)?.statuses
  const tasks = (page.value?.tasks ?? []).filter(({ thread, status }) =>
    (!statuses || statuses.includes(status)) &&
    (!term || [titleOf(thread), thread.project, thread.projectKey].some(value => value?.toLocaleLowerCase().includes(term))))
    .map(task => {
      const reply = repliesByThread.value.get(task.thread.id)
      return {
        ...task, reply, replyTime: timeOf(reply?.at), activityTime: timeOf(task.thread.updatedAt * 1000),
        checkTime: timeOf(task.observedAt, checkTimeFormat) ?? timeOf(page.value?.now, checkTimeFormat),
        group: groups.find(group => group.statuses.includes(task.status)),
      }
    })
  if (sort.value === 'activity') {
    tasks.sort((a, b) => (b.activityTime ? b.thread.updatedAt : 0) - (a.activityTime ? a.thread.updatedAt : 0))
    return tasks.length ? [{ id: 'activity', label: '最近活动', tasks }] : []
  }
  return groups.map(group => ({ ...group, tasks: tasks.filter(task => task.group === group) }))
    .filter(group => group.tasks.length)
})
const snapshotTime = computed(() => timeOf(page.value?.now, checkTimeFormat))

let request: AbortController | undefined

function clearSnapshot() {
  const controller = request
  request = undefined
  controller?.abort()
  loading.value = false
  page.value = undefined
  error.value = ''
}

async function refresh() {
  if (!props.active || document.visibilityState !== 'visible' || request) return
  const controller = new AbortController()
  request = controller
  loading.value = true
  error.value = ''
  try {
    const data = await props.load(controller.signal)
    if (request === controller) page.value = data
  } catch (failure) {
    if (request === controller) {
      page.value = undefined
      error.value = failure instanceof Error ? failure.message : '无法读取任务。'
    }
  } finally {
    if (request === controller) {
      request = undefined
      loading.value = false
    }
  }
}

function onVisibility() {
  if (document.visibilityState === 'visible') void refresh()
  else clearSnapshot()
}

watch(() => props.active, (active, _previous, cleanup) => {
  if (!active) return
  void refresh()
  const timer = window.setInterval(refresh, props.pollInterval)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', refresh)
  cleanup(() => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('online', refresh)
    clearSnapshot()
  })
}, { flush: 'post' })
</script>

<template>
  <section class="task-center" aria-label="任务中心">
    <div class="task-center-search">
      <label class="search">
        <Search :size="17" aria-hidden="true" />
        <input v-model="query" placeholder="搜索任务标题或项目" aria-label="搜索任务标题或项目" />
      </label>
      <button class="icon-button" type="button" aria-label="刷新任务" :disabled="loading" @click="refresh">
        <RefreshCw :size="17" :class="{ spinning: loading }" aria-hidden="true" />
      </button>
    </div>
    <div class="task-filters" role="group" aria-label="任务分组">
      <button v-for="choice in filters" :key="choice.id" class="text-button" type="button"
        :aria-pressed="filter === choice.id" @click="filter = choice.id">
        {{ choice.label }}
      </button>
    </div>
    <label class="task-order">
      排序
      <select v-model="sort">
        <option value="status">按状态分组</option>
        <option value="activity">按最近活动</option>
      </select>
    </label>
    <div class="task-results" aria-label="最近任务">
      <p v-if="loading && !page" class="inline-feedback" role="status">
        <LoaderCircle :size="15" class="spinning" aria-hidden="true" /> 正在读取任务…
      </p>
      <p v-if="error" class="inline-feedback" role="status">{{ error }}</p>
      <p v-if="page && !visibleGroups.length" class="inline-feedback" role="status">
        <template v-if="!query.trim() && (filter === 'attention' || filter === 'active')">暂未检测到匹配的任务。Desktop 的实时状态可能不可见。</template>
        <template v-else>{{ query.trim() || filter !== 'all' ? '没有符合条件的任务。' : '暂无最近任务。' }}</template>
      </p>
      <section v-for="group in visibleGroups" :key="group.id" class="navigation-section" :aria-label="group.label">
        <h2 class="navigation-heading">{{ group.label }}</h2>
        <div v-for="task in group.tasks" :key="task.thread.id" class="task-row"
          :class="{ active: selectedId === task.thread.id }" :data-task-status="task.status">
          <button class="task-row-button" type="button" :aria-current="selectedId === task.thread.id || undefined"
            @click="emit('open', task.thread)">
            <span class="task-copy">
              <strong :title="titleOf(task.thread)">{{ titleOf(task.thread) }}</strong>
              <small :title="task.thread.project">{{ projectLabel(task.thread.project) }}</small>
              <span class="task-row-status" :class="`task-status-${task.group?.id}`">
                <span>{{ sort === 'activity' && task.group?.id === 'done' ? '历史 · ' : '' }}{{ statusNames[task.status] }}</span>
                <span v-if="task.group?.id === 'active' || task.group?.id === 'attention'">服务报告</span>
                <span v-if="attentionStatuses.includes(task.status)">仅在 Desktop 处理</span>
              </span>
              <span class="task-meta">
                <span>最近活动 <time v-if="task.activityTime" :datetime="task.activityTime.datetime">{{ task.activityTime.text }}</time><span v-else>—</span></span>
                <span>状态核对 <time v-if="task.checkTime" :datetime="task.checkTime.datetime">{{ task.checkTime.text }}</time><span v-else>—</span></span>
              </span>
            </span>
            <span v-if="unreadIds.has(task.thread.id)" class="unread-dot" role="img" aria-label="有未读回复"></span>
            <ChevronRight :size="15" aria-hidden="true" />
          </button>
          <button v-if="task.reply && task.replyTime" class="task-reply" type="button"
            :aria-label="`跳到 ${titleOf(task.thread)} 的最新回复`" @click="emit('open-reply', task.reply)">
            最近回复 <time :datetime="task.replyTime.datetime">{{ task.replyTime.text }}</time>
            <ChevronRight :size="13" aria-hidden="true" />
          </button>
          <span v-else class="task-no-reply">最近回复 —</span>
        </div>
      </section>
    </div>
    <p v-if="page && snapshotTime" class="task-updated">最近 {{ page.tasks.length }} 条 · 快照 {{ snapshotTime.text }}<br />活动时间仅反映会话更新</p>
  </section>
</template>
