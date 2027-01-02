import type { Platform } from './platform'

export const agentGroups: { title: string; agents: Platform[] }[] = [
  { title: '原生助手', agents: ['codex', 'deepseek', 'antigravity', 'antigravitydesktop', 'dshphone'] },
  { title: '通用助手', agents: ['hermes'] },
]

export const agentDescriptions: Record<Platform, string> = {
  codex: '打开 Codex 工作区',
  deepseek: '按项目浏览和继续对话',
  antigravity: '使用命令行会话',
  antigravitydesktop: '继续桌面应用中的原会话',
  dshphone: '通过手机桥接服务访问会话',
  hermes: '查看历史对话和工具执行进度',
}
