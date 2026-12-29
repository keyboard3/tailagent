import type MarkdownIt from 'markdown-it'

export function codeBlocks(markdown: InstanceType<typeof MarkdownIt>) {
  const escape = markdown.utils.escapeHtml
  function codeBlock(html: string, language = '') {
    return `<div class="code-block"><div class="code-toolbar"><span>${escape(language)}</span><button type="button" class="copy-code" aria-label="复制代码"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h1"/></svg><span role="status">复制代码</span></button></div>${html}</div>\n`
  }

  const originalCodeRenderer = markdown.renderer.rules.code_block!
  markdown.renderer.rules.code_block = (...args) => codeBlock(originalCodeRenderer(...args))
  const originalFence = markdown.renderer.rules.fence!
  markdown.renderer.rules.fence = (...args) => {
    const [tokens, index] = args
    return codeBlock(originalFence(...args), tokens[index].info.trim().split(/\s+/)[0])
  }
}
