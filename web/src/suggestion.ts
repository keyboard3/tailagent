import { parseMessage } from './markdown'
import type { Turn } from './thread'

export type Suggestion = { id: string; label: string; text: string; confirm: boolean }

// A UI safeguard, never a substitute for a tool approval.
export function needsConfirmation(value: string, context = '') {
  const text = value.normalize('NFKC').replace(/\p{Cf}/gu, '').trim()
  const action = text.replace(/^(?:我建议|我推荐|建议|推荐|下一步|要不要我|是否需要我|先|只读|只|仅|帮我|请|\s)*/, '')
  if (sensitive(text) || unclear.test(action) ||
    /(?:按|依照|照)(?:你|上面|以上|刚才|之前|前面|默认|推荐|建议|这个|该|此|它|原来)|(?:后|再|并|就|然后|通过|完)(?:直接|自动|继续|立即)?(?:执行|进行|处理|照做|操作|开始|继续)|\bthen (?:apply|proceed|execute)\b/i.test(action)) return true
  if (!sensitive(context)) return false
  // Explicit actions can stand on their own even in a risky question.
  const ordinary = /^(?:查看|检查|核对|阅读|分析|对比|比较|列出|展示|查询|解释|总结|梳理|审查|评估|观察|了解|查阅|读取|补充测试|运行测试|写测试|保留|暂缓|取消|拒绝|inspect\b|read\b|review\b|check\b|list\b|explain\b|summarize\b)/i
  return !ordinary.test(action.replace(/^(?:继续|可以|做)\s*/, ''))
}

function sensitive(value: string) {
  const text = value.normalize('NFKC').replace(/\p{Cf}/gu, '')
  return /提交|推送|强推|推到|合并|快进|发版|发布|部署|上线|回滚|回退|重置|删除|移除|清空|清理|覆盖|丢弃|销毁|卸载|重启|关机|关闭服务|终止|停止任务|抹掉|格式化|擦除|清除|迁移|授权|授予|权限|提权|密钥|凭证|付款|付费|购买|转账|退款|下单|发邮件|发送给|共享链接|对外|创建(?:分支|拉取请求)|\b(?:commit\w*|push\w*|merge\w*|rebase|reset|revert|deploy\w*|publish\w*|release|delete|remove|drop|destroy|erase|wipe|format|overwrite|restart|sudo|chmod|rm|approve|grant|pay|purchase|send|PR)\b/i.test(text)
}

const unclear = /^(?:同意|可以|是|确认|继续|照做|执行|按原方案|开始执行|直接执行|开始|处理|好的?|没问题|go ahead|yes|do it)[。！.!]?$|原方案|上述操作|照此|照旧|按计划/i
const prompt = /下一步|建议|推荐|请选择|选哪|选项|二选一|方案|同意|要不要|是否需要|如果你愿意|I (?:recommend|suggest)|I can (?:also |next )?|Would you like me to|Next steps|Choose/i
const option = /^(?:方案\s*)?([A-Z]\d{1,3}(?:-[A-Z0-9]+)*|[A-H](?=\s*[：:、.)—–-]))(?:[ \t]*[：:、.)—–-]\s*|\s+)(\S.*)$/su
const numbered = /^([1-9])\s*[.、)]\s*(\S.*)$/su

// Parse visible prose only. Do not turn quoted examples, code blocks or tool calls into actions.
export function suggestionFor(turn?: Turn) {
  if (!turn || turn.status !== 'completed' || turn.items.some(i => i.questions?.length)) return
  const item = turn.items.at(-1)
  if (!item || item.kind !== 'answer' || item.automation || !item.text.trim()) return
  const lines: string[] = []
  const context: string[] = []
  let quoted = 0
  let ordinal = 0
  for (const token of parseMessage(item.text).tokens) {
    if (token.type === 'blockquote_open') quoted++
    if (token.type === 'blockquote_close') quoted--
    if (quoted) continue
    if (token.type === 'ordered_list_open') ordinal = Number(token.attrGet('start') || 1)
    if (token.type === 'ordered_list_close') ordinal = 0
    if (token.type !== 'inline' || !token.children) continue
    if (token.children.some(c => c.type === 'link_open' || c.type === 'image')) {
      context.push(token.content)
      continue
    }
    const text = token.children.map(c => c.type === 'text' || c.type === 'code_inline' ? c.content :
      /^(soft|hard)break$/.test(c.type) ? '\n' : '').join('').trim()
    if (!text) continue
    const block = (ordinal ? ordinal++ + '. ' : '') + text
    const first = lines.length
    for (const line of block.split('\n').map(s => s.trim())) {
      const last = lines.at(-1)
      if (lines.length > first && line && last && (option.test(last) || numbered.test(last)) && !option.test(line) && !numbered.test(line)) {
        lines[lines.length - 1] += '\n' + line
      } else if (line) lines.push(line)
    }
  }
  const tail = lines.slice(-10)
  const start = tail.findIndex(s => prompt.test(s))
  const explicit = start >= 0 && /请选择|选哪|选项|二选一|选择一个|Choose/i.test(tail.join('\n'))
  const actions: Suggestion[] = []
  context.push(...lines.slice(0, -tail.length))
  for (const line of tail) {
    const match = option.exec(line) || (explicit && numbered.exec(line))
    if (!match) { context.push(line); continue }
    const [, id, label] = match
    if (label.length > 240 || /[<>]/.test(label) || actions.some(a => a.id === id)) return
    actions.push({ id, label, text: id + ' ' + label, confirm: false })
  }
  if (actions.length) {
    if (start < 0 || actions.length > 6) return
    const background = context.join('\n')
    for (const action of actions) action.confirm = needsConfirmation(action.label, background)
    return { itemId: item.id, actions }
  }
  const end = tail.slice(-4).join('\n')
  if (explicit || /还是选|更倾向|以下(?:几|两|三|[2-9])种|方案\s*[AB一二12]/i.test(end)) return
  const candidates = end.split(/[。！？!?\n]/).filter(s =>
    /(?:^|[，,：:；;]\s*)(?:(?:我(?:的)?|我们)?(?:建议|推荐)(?:是|你|我们|下一步|先)?|下一步[，, ]*(?:我|我们)?(?:可以|能|建议)|如果你(?:同意|愿意|确认)[，, ]*(?:我|我们)|要不要我|是否需要我|I (?:recommend|suggest)|I can (?:also |next )?|Would you like me to)\s*[^。！？]{2,}/i.test(s.trim())
    && !/^(?:上次|此前|之前)|不建议|不推荐|建议(?:已|被|反馈|后面|按钮)|仅供参考|你建议|你的建议|审批请求/.test(s))
  if (candidates.length === 1) {
    const label = candidates[0].trim()
    const confirm = sensitive(item.text) || needsConfirmation(label)
    actions.push({ id: '', label: confirm ? item.text.trim() : label, text: '同意', confirm })
    return { itemId: item.id, actions }
  }
}
