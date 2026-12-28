import { parseMessage } from './markdown'
import type { Turn } from './thread'

export type Suggestion = { id: string; label: string; text: string }

const prompt = /下一步|建议|推荐|请选择|选哪|选项|二选一|方案|同意|要不要|是否需要|如果你愿意|I (?:recommend|suggest)|I can (?:also |next )?|Would you like me to|Next steps|Choose/i
const option = /^(?:方案\s*)?([A-Z]\d{1,3}(?:-[A-Z0-9]+)*|[A-H](?=\s*[：:、.)—–-]))(?:[ \t]*[：:、.)—–-]\s*|\s+)(\S.*)$/su
const numbered = /^([1-9])\s*[.、)]\s*(\S.*)$/su
const alternatives = /还是|或者|或是|[二两三四五六2-6]选一|任选其一|只(?:能)?选|互斥|更倾向|以下(?:几|两|三|[2-9])种|方案\s*[AB一二12]|choose one/i
const listHeading = /^(?:(?:下一步|下一轮|下一阶段|接下来|后续)[，, ]*)?(?:我|我们)?(?:建议|推荐|请选择|二选一)|^(?:以下|这些|有)?[几两二三四五六2-6]条建议/
const excluded = /^(?:上次|此前|之前)|不建议|不推荐|建议(?:已|被|反馈|后面|按钮)|仅供参考|你建议|你的建议|审批请求/

function replies(labels: string[], exclusive: boolean): Suggestion[] {
  if (labels.length === 1) return exclusive ? [] : [{ id: '', label: '确定', text: '同意' }]
  if (!labels.length || labels.length > 6 || labels.some(s => s.length > 240)) return []
  const actions = labels.map((label, i) => ({
    id: (exclusive ? '方案' : '建议') + (i + 1), label,
    text: exclusive ? '选择：' + label : '只同意这一项：' + label,
  }))
  if (!exclusive) actions.unshift({ id: '', label: '全部同意', text: '全部同意' })
  return actions
}

// Parse visible prose only. Do not turn quoted examples, code blocks or tool calls into actions.
export function suggestionFor(turn?: Turn) {
  if (!turn || turn.status !== 'completed' || turn.items.some(i => i.questions?.length)) return
  const item = turn.items.at(-1)
  if (!item || item.kind !== 'answer' || item.automation || !item.text.trim()) return
  const lines: string[] = []
  let quoted = 0
  let ordinal = 0
  let listDepth = 0
  let listStart = -1
  let listItems = 0
  let listEnd = -1
  for (const token of parseMessage(item.text).tokens) {
    if (token.type === 'blockquote_open') quoted++
    if (token.type === 'blockquote_close') quoted--
    if (quoted) continue
    if (token.type === 'ordered_list_open' || token.type === 'bullet_list_open') {
      if (listDepth === 0) {
        listStart = lines.length
        listItems = 0
      } else listStart = -1
      listDepth++
    }
    if (token.type === 'list_item_open') listItems++
    if (token.type === 'ordered_list_close' || token.type === 'bullet_list_close') {
      listDepth--
      if (listDepth === 0) listEnd = lines.length
    }
    if (token.type === 'ordered_list_open') ordinal = Number(token.attrGet('start') || 1)
    if (token.type === 'ordered_list_close') ordinal = 0
    if (token.type !== 'inline' || !token.children) continue
    if (token.children.some(c => c.type === 'link_open' || c.type === 'image')) continue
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
  for (const line of tail) {
    const match = option.exec(line) || (explicit && numbered.exec(line))
    if (!match) continue
    const [, id, label] = match
    if (label.length > 240 || /[<>]/.test(label) || actions.some(a => a.id === id)) return
    actions.push({ id, label, text: id + ' ' + label })
  }
  if (actions.length) {
    if (start < 0 || actions.length > 6) return
    return { itemId: item.id, actions }
  }
  // Only group a complete, flat closing list under a suggestion heading.
  const heading = lines[listStart - 1] || ''
  if (listStart > 0 && listEnd === lines.length && listHeading.test(heading)) {
    const labels = lines.slice(listStart).map(s => s.replace(/^\d+\.\s+/, ''))
    if (labels.length !== listItems || excluded.test(heading) || labels.some(s => excluded.test(s))) return
    actions.push(...replies(labels, explicit || alternatives.test([heading, ...labels].join('\n'))))
  } else {
    const end = tail.slice(-7).join('\n')
    const candidates = end.split(/[。！？!?\n]|[；;](?=(?:我|我们)?(?:建议|推荐))/).map(s => s.trim()).filter(s =>
      /(?:^|[，,：:；;]\s*)(?:(?:我(?:的)?|我们)?(?:建议|推荐)(?:是|你|我们|下一步|先)?|(?:下一步|下一轮|下一阶段|接下来|后续)[，, ]*(?:我|我们)?(?:可以|能|建议|推荐)|如果你(?:同意|愿意|确认)[，, ]*(?:我|我们)|要不要我|是否需要我|I (?:recommend|suggest)|I can (?:also |next )?|Would you like me to)\s*[^。！？]{2,}/i.test(s)
      && !excluded.test(s))
    actions.push(...replies(candidates, explicit || alternatives.test(end)))
  }
  if (actions.length) return { itemId: item.id, actions }
}
