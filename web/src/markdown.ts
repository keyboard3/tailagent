import { codeBlocks } from './codeBlocks'
import MarkdownIt from 'markdown-it'
import { previewAction, previewUrl } from './previewLink'
import { buttonsFor, suggestionButtons, type Suggestion } from './markdownSuggestions'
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
  const href = String(tokens[opener]?.attrGet('href') ?? '')
  if (previewUrl(href)) return '</a>' + previewAction
  const path = localPath(href)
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

markdown.use(codeBlocks)
markdown.use(suggestionButtons)
const originalFenceRenderer = markdown.renderer.rules.fence!
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index]
  if (token.meta?.diff) return '<div data-diff-block="' + index + '"></div>\n'
  const diagrams = env?.diagrams as ReadonlyMap<string, DiagramResult> | undefined
  const source = originalFenceRenderer(tokens, index, options, env, renderer)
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

export function renderMessage(tokens: Token[], diagrams: ReadonlyMap<string, DiagramResult>, actions?: Suggestion[]) {
  return markdown.renderer.render(tokens, markdown.options, { diagrams, buttons: buttonsFor(markdown, tokens, actions) })
}
