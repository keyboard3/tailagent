import MarkdownIt from 'markdown-it'
import type { Suggestion } from './suggestion'
import { windowsLinks } from '../../src/markdown-windows.mjs'

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true })
markdown.use(windowsLinks)
type Token = ReturnType<typeof markdown.parse>[number]

export interface Diagram {
  key: string
  source: string
}

export type DiagramResult = { svg: string } | { error: string }

const escape = markdown.utils.escapeHtml
const externalLink = (link: string) => /^https?:\/\//i.test(link)
const threadPath = String.raw`//threads/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})/?`
const threadLink = new RegExp('^codex:' + threadPath + '$', 'i')
const bareThreadPath = new RegExp('^' + threadPath + '(?![\\w/?#-])', 'i')
markdown.linkify.add('codex:', {
  validate: (text, pos) => bareThreadPath.exec(text.slice(pos))?.[0].length ?? 0,
})

function localPath(link: string) {
  try {
    const path = decodeURIComponent(link)
    if (/[\u0000-\u001f\u007f]/.test(path) || /^[\\/]{2}/.test(path)) return ''
    if (/^[a-z]:[\\/]/i.test(path)) return path
    if (/^[a-z][a-z\d+.-]*:/i.test(path.replace(/:\d+(?::\d+)?$/, ''))) return ''
    if (/^(?:\/|~\/|\.{1,2}\/)/.test(path)) return path
    if (/^[^#?\\]+\/[^#?]+|^[^/#?]+\.\w+(?:[:#]|$)|^[^/#?]+#L\d+(?:-L?\d+)?$/i.test(path)) return path
  } catch {
    return ''
  }
  return ''
}

markdown.validateLink = link => externalLink(link) || threadLink.test(link) || Boolean(localPath(link))

markdown.renderer.rules.softbreak = () => '<br>'
markdown.renderer.rules.hardbreak = () => '<br>'
markdown.renderer.rules.image = (tokens, index) =>
  escape(tokens[index].content)

markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  const token = tokens[index]
  const href = String(token.attrGet('href') ?? '')
  const id = threadLink.exec(href)?.[1]
  if (id) return `<a href="#reply=${id.toLowerCase()}">`
  if (!externalLink(href)) {
    return '<span class="markdown-local-link"><button class="markdown-local-toggle" type="button" aria-expanded="false">'
  }
  token.attrSet('target', '_blank')
  token.attrSet('rel', 'noopener noreferrer')
  return renderer.renderToken(tokens, index, options)
}

markdown.renderer.rules.link_close = (tokens, index) => {
  let opener = index - 1
  while (opener >= 0 && tokens[opener].type !== 'link_open') opener--
  const path = localPath(String(tokens[opener]?.attrGet('href') ?? ''))
  if (!path) return '</a>'
  return `</button><span class="markdown-local-path" hidden><code>${escape(path)}</code> <button class="markdown-local-copy" type="button">复制路径</button></span></span>`
}

// Markdown accepts an unterminated fence at EOF. Check the actual closing line
// through the block state, where list and quote prefixes have already been handled.
const fenceRule = markdown.block.ruler.__rules__.find(rule => rule.name === 'fence')!
const originalFence = fenceRule.fn
markdown.block.ruler.at('fence', (state, start, end, silent) => {
  const matched = originalFence(state, start, end, silent)
  if (!matched || silent) return matched
  const token = state.tokens[state.tokens.length - 1]
  const language = token.info.trim().split(/\s+/)[0].toLowerCase()
  const diff = language === 'diff' || language === 'patch'
  if (!diff && token.info.trim().toLowerCase() !== 'mermaid') return matched
  const line = state.line - 1
  const from = state.bMarks[line] + state.tShift[line]
  const rest = state.skipChars(from, token.markup.charCodeAt(0))
  if (line > start && line < end && state.sCount[line] - state.blkIndent < 4 &&
      rest - from >= token.markup.length && state.skipSpaces(rest) === state.eMarks[line]) {
    token.meta = diff ? { diff: true } : { diagram: true }
  }
  return matched
}, { alt: fenceRule.alt })

function diagramKey(index: number, token: Token) {
  return `${index}:${token.content}`
}

function codeBlock(html: string, language = '') {
  return `<div class="code-block"><div class="code-toolbar"><span>${escape(language)}</span><button type="button" class="copy-code" aria-label="复制代码"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h1"/></svg><span role="status">复制代码</span></button></div>${html}</div>\n`
}

const originalCodeRenderer = markdown.renderer.rules.code_block!
markdown.renderer.rules.code_block = (...args) => codeBlock(originalCodeRenderer(...args))
const originalFenceRenderer = markdown.renderer.rules.fence!
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index]
  if (token.meta?.diff) return '<div data-diff-block="' + index + '"></div>\n'
  const diagrams = env?.diagrams as ReadonlyMap<string, DiagramResult> | undefined
  const source = codeBlock(originalFenceRenderer(tokens, index, options, env, renderer), token.info.trim().split(/\s+/)[0])
  if (!token.meta?.diagram || !diagrams) return source
  const result = diagrams.get(diagramKey(index, token))
  const preview = result && 'svg' in result
    ? `<button type="button" class="mermaid-preview" aria-haspopup="dialog" aria-label="放大查看 Mermaid 图">${result.svg}</button>`
    : result
      ? `<p class="mermaid-error" role="status">${escape(result.error)}</p>`
      : '<p class="mermaid-loading" role="status">正在绘制 Mermaid 图…</p>'
  return `<div class="mermaid-diagram">${preview}<details class="mermaid-source"${result && 'error' in result ? ' open' : ''}><summary>查看 Mermaid 源码</summary>${source}</details></div>\n`
}

export function parseMessage(text: string, compact = false) {
  const env = {}
  const diffFence = compact && /^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:diff|patch)(?:\s|$)/im.test(text)
  const tokens = compact && !diffFence ? markdown.parseInline(text, env) : markdown.parse(text, env)
  const diagrams: Diagram[] = []
  tokens.forEach((token, index) => {
    if (token.type === 'fence' && token.meta?.diagram) {
      diagrams.push({ key: diagramKey(index, token), source: token.content })
    }
  })
  return { tokens, diagrams }
}

export function inlineText(token: Token) {
  if (token.type === 'text' || token.type === 'code_inline') return token.content
  return token.type === 'softbreak' || token.type === 'hardbreak' ? '\n' : ''
}

// Only the numeric action index enters the markup. The actual reply stays in Vue.
type Insertion = { offset: number; html: string }
for (const type of ['text', 'code_inline']) {
  const original = markdown.renderer.rules[type]!
  markdown.renderer.rules[type] = (tokens, index, options, env, renderer) => {
    const token = tokens[index]
    const inserts = (env?.buttons as Map<Token, Insertion[]> | undefined)?.get(token)
    if (!inserts) return original(tokens, index, options, env, renderer)
    if (type === 'code_inline') return original(tokens, index, options, env, renderer) + inserts[0].html
    let from = 0, html = ''
    for (const { offset, html: button } of inserts) {
      html += escape(token.content.slice(from, offset)) + button
      from = offset
    }
    return html + escape(token.content.slice(from))
  }
}

export function renderMessage(tokens: Token[], diagrams: ReadonlyMap<string, DiagramResult>, actions?: Suggestion[]) {
  const buttons = new Map<Token, Insertion[]>()
  actions?.forEach(({ anchor, label }, index) => {
    if (!anchor) return
    let offset = anchor.end
    for (const child of tokens[anchor.block]?.children ?? []) {
      const length = inlineText(child).length
      if (offset > length) { offset -= length; continue }
      if (child.type !== 'text' && child.type !== 'code_inline') return
      const html = `<button type="button" class="quick-agree" data-action="${index}" title="发送选择并保留草稿">${escape(label)}</button>`
      const list = buttons.get(child) ?? []
      list.push({ offset, html })
      buttons.set(child, list)
      break
    }
  })
  return markdown.renderer.render(tokens, markdown.options, { diagrams, buttons })
}
