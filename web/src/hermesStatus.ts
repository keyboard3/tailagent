export type HermesStatus = {
  waiting?: boolean
  waitKind?: 'clarify' | 'approval' | 'mixed' | 'unknown'
}

export type FallbackReason = 'gateway' | 'catalog'

export function hermesPathHint(desktop: boolean, fallback: boolean, reason?: FallbackReason) {
  if (desktop) return 'Hermes · 桌面网关'
  if (!fallback) return 'Hermes · ACP。历史和待办取决于当前连接。'
  const cause = reason === 'catalog' ? '桌面网关会话列表读取失败' :
    reason === 'gateway' ? '桌面网关连接失败' : '桌面网关暂不可用'
  return cause + '，已切换到 ACP。部分历史和待办可能不可见。'
}
