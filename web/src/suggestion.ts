import { parseMessage } from './markdown'
import type { Turn } from './thread'

// This is a user-visible chat shortcut only. Never dispatch a tool response.
export function suggestionFor(turn?: Turn) {
  if (!turn || turn.status !== 'completed' || turn.items.some(i => i.questions?.length)) return
  const item = turn.items.at(-1)
  if (!item || item.kind !== 'answer' || item.automation || !item.text.trim()) return
  const paragraphs: string[] = []
  let quoted = 0
  for (const token of parseMessage(item.text).tokens) {
    if (token.type === 'blockquote_open') quoted++
    if (token.type === 'blockquote_close') quoted--
    if (quoted || token.type !== 'inline' || !token.children) continue
    const text = token.children.map(c => c.type === 'text' ? c.content :
      /^(soft|hard)break$/.test(c.type) ? '\n' : '').join('').trim()
    if (text) paragraphs.push(text)
  }
  const tail = paragraphs.slice(-4).join('\n')
  if (/二选一|请选择|选哪|还是选|更倾向|以下(?:几|两|三|[2-9])种|方案\s*[AB一二12]\s*[：:]|(?:^|\n)[AB][.、)]\s/im.test(tail)) return
  const candidates = tail.split(/[。！？!?\n]/).filter(s =>
    /(?:^|[，,：:；;]\s*)(?:(?:我(?:的)?|我们)?(?:建议|推荐)(?:是|你|我们|下一步|先)?|下一步[，, ]*(?:我|我们)?(?:可以|能|建议)|如果你(?:同意|愿意|确认)[，, ]*(?:我|我们)|要不要我|是否需要我|I (?:recommend|suggest)|I can (?:also |next )?|Would you like me to)\s*[^。！？]{2,}/i.test(s.trim())
    && !/^(?:上次|此前|之前)|不建议|不推荐|建议(?:已|被|反馈|后面|按钮)|仅供参考|你建议|你的建议|审批请求/.test(s))
  if (candidates.length === 1) return item.id
}
