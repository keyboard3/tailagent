import { onScopeDispose, watchPostEffect, type Ref } from 'vue'
import type { Diagram, DiagramResult } from './markdown'

export function useLazyDiagrams(
  body: Ref<HTMLElement | undefined>,
  html: Ref<string>,
  parsed: Ref<{ diagrams: Diagram[] }>,
  results: Map<string, DiagramResult>,
  render: (source: string, current: () => boolean) => Promise<DiagramResult>,
) {
  const pending = new Map<string, symbol>()
  onScopeDispose(() => pending.clear())

  function draw({ key, source }: Diagram) {
    if (pending.has(key) || results.has(key)) return
    const task = Symbol()
    pending.set(key, task)
    const current = () => pending.get(key) === task
    void render(source, current).then(result => {
      if (!current()) return
      pending.delete(key)
      results.set(key, result)
    })
  }

  watchPostEffect(cleanup => {
    const { diagrams } = parsed.value
    const keys = new Set(diagrams.map(d => d.key))
    for (const key of pending.keys()) if (!keys.has(key)) pending.delete(key)
    for (const key of results.keys()) if (!keys.has(key)) results.delete(key)

    // v-html replaces every slot even when only one diagram finishes.
    if (!diagrams.length || !html.value.includes('mermaid-loading') || !body.value) return
    if (typeof IntersectionObserver === 'undefined') {
      diagrams.forEach(draw)
      return
    }
    const slots = new Map<Element, Diagram>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const diagram = slots.get(entry.target)
        if (!entry.isIntersecting || !diagram) continue
        observer.unobserve(entry.target)
        draw(diagram)
      }
    }, { rootMargin: '320px 0px', scrollMargin: '320px 0px' } as IntersectionObserverInit)
    body.value.querySelectorAll('.mermaid-diagram').forEach((slot, index) => {
      const diagram = diagrams[index]
      if (!diagram || results.has(diagram.key) || pending.has(diagram.key)) return
      slots.set(slot, diagram)
      observer.observe(slot)
    })
    cleanup(() => {
      slots.clear()
      observer.disconnect()
    })
  })
}
