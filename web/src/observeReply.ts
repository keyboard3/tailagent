function visibleReply(article: HTMLElement) {
  if (document.hidden || document.querySelector('dialog[open], [aria-modal="true"]')) return false
  const viewport = window.visualViewport
  const left = viewport?.offsetLeft ?? 0
  const top = viewport?.offsetTop ?? 0
  const right = left + (viewport?.width ?? window.innerWidth)
  const bottom = top + (viewport?.height ?? window.innerHeight)
  const bounds = article.getBoundingClientRect()
  if (bounds.bottom <= top || bounds.top >= bottom || !article.isConnected) return false

  function hit(rect: DOMRect, node: Node, clip: DOMRect) {
    const x = Math.max(left, rect.left, clip.left)
    const y = Math.max(top, rect.top, clip.top)
    const width = Math.min(right, rect.right, clip.right) - x
    const height = Math.min(bottom, rect.bottom, clip.bottom) - y
    if (width <= 0 || height <= 0) return false
    const target = document.elementFromPoint(x + width / 2, y + height / 2)
    return !!target && (node.contains(target) || (node.parentElement?.contains(target) && target.contains(node)))
  }

  // A generated image can be the entire reply. Ignore placeholders and failed loads.
  for (const image of article.querySelectorAll<HTMLImageElement>(':scope > .chat-pictures > .chat-thumbnail > img')) {
    if (image.complete && image.naturalWidth && hit(image.getBoundingClientRect(), image, bounds)) return true
  }
  // A completed diagram can contain only shapes. Its loading and error labels are UI.
  for (const preview of article.querySelectorAll(':scope > .markdown .mermaid-preview')) {
    const svg = preview.querySelector(':scope > svg')
    if (svg && hit(svg.getBoundingClientRect(), svg, preview.getBoundingClientRect())) return true
  }
  const range = document.createRange()
  for (const body of article.querySelectorAll(':scope > .markdown, :scope > .phone-questions')) {
    const questions = body.classList.contains('phone-questions')
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (!node.textContent?.trim()) continue
      const parent = node.parentElement
      if (questions) {
        if (!parent?.matches('fieldset > legend, fieldset > .phone-choice > span, fieldset > ul > li')) continue
      } else if (parent?.closest('button, summary, .mermaid-loading, .mermaid-error, svg')) continue
      range.selectNodeContents(node)
      for (const rect of range.getClientRects()) {
        if (hit(rect, node, bounds)) return true
      }
    }
  }
  return false
}

export function observeReply(article: HTMLElement, onVisible: () => void) {
  const controller = new AbortController()
  const options = { signal: controller.signal, passive: true }
  let frame = 0
  function check() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (visibleReply(article)) onVisible()
    })
  }
  const resize = new ResizeObserver(check)
  resize.observe(article)
  const timeline = article.closest('.phone-timeline')
  if (timeline) resize.observe(timeline)
  const dialogs = new MutationObserver(check)
  dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] })
  dialogs.observe(article, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open'] })
  article.addEventListener('load', check, { ...options, capture: true })
  document.addEventListener('visibilitychange', check, options)
  document.addEventListener('scroll', check, { ...options, capture: true })
  document.addEventListener('transitionend', check, options)
  window.visualViewport?.addEventListener('resize', check, options)
  window.visualViewport?.addEventListener('scroll', check, options)
  check()
  function stop() {
    controller.abort()
    resize.disconnect()
    dialogs.disconnect()
    cancelAnimationFrame(frame)
  }
  return { check, stop }
}
