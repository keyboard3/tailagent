export type SendState = {
  connection: 'connecting' | 'live' | 'reconnecting' | 'offline'
  access: boolean
  pending: boolean
  preparing: boolean
  controlling: boolean
  waiting: boolean
  preview: boolean
  error: boolean
  reason: string
  active: string
}

export function sendReadiness(s: SendState) {
  // Pending submissions, reservations and attachments already have a dedicated notice.
  const stop = (text = '', retry = false) => ({ allowed: false, text, retry })
  if (s.pending || s.preparing || s.waiting) return stop()
  if (s.controlling) return stop('正在保存会话设置…')
  if (s.connection === 'offline') return stop('网络已断开，联网后自动恢复')
  if (s.error) return stop('暂时无法核对会话状态', true)
  if (s.connection === 'reconnecting') return stop('正在重新连接，草稿会保留', true)
  if (s.preview || s.connection !== 'live') return stop('正在核对会话和发送权限…')
  if (s.access) return { allowed: true, text: '', retry: false }
  if (s.reason.includes('须确认最近一轮已完成')) {
    if (s.active === '进行中') return stop('电脑正在处理上一条，完成后可发送', true)
    if (s.active === '执行失败') return stop('上一轮执行失败，请在电脑上检查', true)
    return stop('还未确认上一轮已结束，草稿会保留', true)
  }
  if (s.reason.startsWith('该会话已有消息排队')) return stop('已有消息排队，等待电脑处理', true)
  return stop(s.reason || '暂时无法确认发送权限', true)
}

export function retryDelay(failures: number) {
  return [1000, 2000, 4000, 8000, 15000][Math.min(4, failures)]
}
