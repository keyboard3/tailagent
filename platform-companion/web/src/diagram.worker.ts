import mermaid from 'mermaid'

const maxSourceLength = 12_000

// Workers render without a document. Resource loading is disabled even if a
// diagram renderer attempts to retrieve a resource.
self.fetch = () => Promise.reject(new Error('Diagram network access is disabled'))

mermaid.initialize({
  securityLevel: 'strict',
  deterministic: true,
  linkSchemes: [],
  output: { cssVariables: false },
  limits: {
    maxSourceLength,
    maxNodes: 130,
    maxEdges: 180,
    maxDepth: 12,
    maxOutputLength: 300_000,
    maxLayoutWork: 300_000,
  },
})

self.addEventListener('message', async (event: MessageEvent<{ id: string; source: string }>) => {
  const { id, source } = event.data
  try {
    if (source.length > maxSourceLength) throw new Error('Diagram exceeds the source limit')
    const { svg, width, height } = await mermaid.render(id, source)
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
        width > 12_000 || height > 12_000 || svg.length > 300_000) {
      throw new Error('Diagram exceeds the output limit')
    }
    self.postMessage({ svg, width, height })
  } catch (error) {
    const syntaxError = error instanceof Error && 'code' in error && error.code === 'SYNTAX'
    self.postMessage({ error: 'Mermaid 图无法绘制。', syntaxError })
  }
})
