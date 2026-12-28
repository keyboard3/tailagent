import { inlineText, parseMessage } from './markdown'
import type { Turn } from './thread'

type Line = { block: number; end: number; value: string }
export type Suggestion = { label: '同意' | '选择' | '全部同意'; text: string; anchor?: Line }

const prompt = /下一步|建议|推荐|请选择|选哪|选项|二选一|方案|同意|要不要|是否需要|如果你愿意|I (?:recommend|suggest)|I can (?:also |next )?|Would you like me to|Next steps|Choose/i
const option = /^(?:方案\s*)?([A-Z]\d{1,3}(?:-[A-Z0-9]+)*|[A-H](?=\s*[：:、.)—–-]))(?:[ \t]*[：:、.)—–-]\s*|\s+)(\S.*)$/su
const numbered = /^([1-9])\s*[.、)]\s*(\S.*)$/su
const alternatives = /还是|或者|或是|[二两三四五六2-6]选一|任选其一|只(?:能)?选|互斥|更倾向|以下(?:几|两|三|[2-9])种|方案\s*[AB一二12]|choose one/i
const listHeading = /^(?:(?:下一步|下一轮|下一阶段|接下来|后续)[，, ]*)?(?:我|我们)?(?:建议|推荐|请选择|二选一)|^(?:以下|这些|有)?[几两二三四五六2-6]条建议/
const excluded = /^(?:上次|此前|之前)|不建议|不推荐|建议(?:已|被|反馈|后面|按钮)|仅供参考|你建议|你的建议|审批请求/
const headingOnly = /^(?:下一步|下一轮|下一阶段|接下来|后续)?[，, ]*(?:我|我们)?(?:建议|推荐)(?:如下|是|以下(?:几项|几点)?)?[：:。]?$/
const range = /^[A-Z]\d+\s*[-–—]\s*[A-Z]\d+\b/

function replies(lines: Line[], exclusive: boolean): Suggestion[] {
  if (!lines.length || lines.length > 6 || lines.some(s => s.value.length > 240)) return []
  if (lines.length === 1 && exclusive) return []
  const actions: Suggestion[] = lines.map(anchor => ({
    anchor, label: exclusive ? '选择' : '同意',
    text: (exclusive ? '选择：' : lines.length === 1 ? '同意：' : '只同意这一项：') + anchor.value,
  }))
  if (!exclusive && lines.length > 1) actions.push({
    label: '全部同意', text: '全部同意：\n' + lines.map(line => '- ' + line.value).join('\n'),
  })
  return actions
}

// Parse visible prose only. Do not turn quoted examples, code blocks or tool calls into actions.
export function suggestionFor(turn?: Turn) {
  if (!turn || turn.status !== 'completed' || turn.items.some(i => i.questions?.length)) return
  const item = turn.items.at(-1)
  if (!item || item.kind !== 'answer' || item.automation || !item.text.trim()) return
  const lines: Line[] = []
  let ignored = 0
  let ordinal = 0
  let listDepth = 0
  let listStart = -1
  let listItems = 0
  let listEnd = -1
  for (const [block, token] of parseMessage(item.text).tokens.entries()) {
    if (token.type === 'blockquote_open' || token.type === 'table_open') ignored++
    if (token.type === 'blockquote_close' || token.type === 'table_close') ignored--
    if (ignored) continue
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
    const text = token.children.map(inlineText).join('')
    if (!text.trim() || !token.children.some(c => c.type === 'text' && c.content.trim())) continue
    const first = lines.length
    let offset = 0
    for (const raw of text.split('\n')) {
      const end = offset + raw.trimEnd().length
      offset += raw.length + 1
      if (!raw.trim()) continue
      const line = (ordinal && lines.length === first ? ordinal++ + '. ' : '') + raw.trim()
      const last = lines.at(-1)
      if (lines.length > first && last && (option.test(last.value) || numbered.test(last.value)) && !option.test(line) && !numbered.test(line)) {
        last.value += '\n' + line
        last.end = end
      } else lines.push({ block, end, value: line })
    }
  }
  const tail = lines.slice(-10)
  let start = tail.length - 1
  while (start >= 0 && (!prompt.test(tail[start].value) || option.test(tail[start].value) || numbered.test(tail[start].value))) start--
  const explicit = start >= 0 && /请选择|选哪|选项|二选一|选择一个|Choose/i.test(tail[start].value)
  const actions: Suggestion[] = []
  const ids = new Set<string>()
  const options = start < 0 ? [] : tail.slice(start + 1)
  for (const line of options) {
    const match = option.exec(line.value) || (explicit && numbered.exec(line.value))
    if (!match || range.test(line.value)) continue
    const [, id, label] = match
    if (label.length > 240 || /[<>]/.test(label) || ids.has(id)) return
    ids.add(id)
    actions.push({ anchor: line, label: '选择', text: id + ' ' + label })
  }
  if (actions.length) {
    if (actions.length !== options.length || actions.length > 6) return
    return { itemId: item.id, actions }
  }
  // Only group a complete, flat closing list under a suggestion heading.
  const heading = lines[listStart - 1]?.value || ''
  if (listStart > 0 && listEnd === lines.length && listHeading.test(heading)) {
    const labels = lines.slice(listStart).map(s => ({ ...s, value: s.value.replace(/^\d+\.\s+/, '') }))
    if (labels.length !== listItems || excluded.test(heading) || labels.some(s => excluded.test(s.value) || range.test(s.value))) return
    actions.push(...replies(labels, explicit || alternatives.test([heading, ...labels.map(s => s.value)].join('\n'))))
  } else {
    const end = tail.slice(-7)
    const candidates = end.flatMap(line => {
      const parts = line.value.split(/(?<=[。！？!?\n])|(?<=[；;])(?=(?:我|我们)?(?:建议|推荐))/)
      let offset = line.end - line.value.length
      return parts.map(part => {
        offset += part.length
        return { block: line.block, end: offset, value: part.trim() }
      })
    }).filter(({ value: s }) =>
      /(?:^|[，,：:；;]\s*)(?:(?:我(?:的)?|我们)?(?:建议|推荐)(?:是|你|我们|下一步|先)?|(?:下一步|下一轮|下一阶段|接下来|后续)[，, ]*(?:我|我们)?(?:可以|能|建议|推荐)|如果你(?:同意|愿意|确认)[，, ]*(?:我|我们)|要不要我|是否需要我|I (?:recommend|suggest)|I can (?:also |next )?|Would you like me to)\s*[^。！？]{2,}/i.test(s)
      && !excluded.test(s) && !headingOnly.test(s))
    actions.push(...replies(candidates, explicit || alternatives.test(end.map(s => s.value).join('\n'))))
  }
  if (actions.length) return { itemId: item.id, actions }
}
