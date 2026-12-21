import DOMPurify from 'dompurify'
import type { DiagramResult } from './markdown'

type WorkerResult = { svg: string; width: number; height: number } | { error: string }

const renderError = { error: 'Mermaid 图无法绘制。' }
const maxSourceLength = 12_000
const maxRenderTime = 8_000
let worker: Worker | undefined
let sequence = 0
let queue = Promise.resolve()

function requestDiagram(id: string, source: string): Promise<WorkerResult> {
  return new Promise(resolve => {
    let current: Worker
    try {
      current = worker ??= new Worker(new URL('./diagram.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      resolve(renderError)
      return
    }

    function finish(result: WorkerResult, reset = false) {
      clearTimeout(timeout)
      current.onmessage = null
      current.onerror = null
      current.onmessageerror = null
      if (reset) {
        current.terminate()
        worker = undefined
      }
      resolve(result)
    }

    const timeout = window.setTimeout(() => finish({ error: 'Mermaid 图绘制超时。' }, true), maxRenderTime)
    current.onmessage = (event: MessageEvent<WorkerResult>) => finish(event.data)
    current.onerror = () => finish(renderError, true)
    current.onmessageerror = () => finish(renderError, true)
    try {
      current.postMessage({ id, source })
    } catch {
      finish(renderError, true)
    }
  })
}

const paintAttributes = new Set(['fill', 'stroke', 'stop-color', 'color'])
const fragmentAttributes = new Set(['marker-start', 'marker-mid', 'marker-end', 'clip-path', 'mask'])
const color = /^(?:#[0-9a-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d.,%\s+-]+\))$/i

function sanitizeDiagram(id: string, result: Extract<WorkerResult, { svg: string }>): DiagramResult {
  const fragment = DOMPurify.sanitize(result.svg, {
    ALLOWED_TAGS: [
      'svg', 'g', 'defs', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse',
      'line', 'polyline', 'polygon', 'text', 'tspan', 'marker', 'clipPath',
      'linearGradient', 'radialGradient', 'stop', 'mask',
    ],
    ALLOWED_ATTR: [
      'id', 'class', 'viewBox', 'preserveAspectRatio', 'role', 'aria-label', 'aria-hidden',
      'aria-labelledby', 'aria-describedby', 'xmlns', 'x', 'y', 'x1', 'x2', 'y1', 'y2',
      'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'd', 'points', 'transform',
      'fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap',
      'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity',
      'opacity', 'color', 'font-family', 'font-size', 'font-style', 'font-weight',
      'text-anchor', 'dominant-baseline', 'alignment-baseline', 'dx', 'dy',
      'marker-start', 'marker-mid', 'marker-end', 'markerWidth', 'markerHeight',
      'markerUnits', 'orient', 'refX', 'refY', 'clip-path', 'clipPathUnits',
      'mask', 'gradientUnits', 'gradientTransform', 'offset', 'stop-color', 'stop-opacity',
    ],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  })
  const svg = fragment?.firstElementChild
  if (svg?.localName !== 'svg' || svg.namespaceURI !== 'http://www.w3.org/2000/svg') return renderError

  const ids = new Set<string>()
  for (const element of [svg, ...svg.querySelectorAll('[id]')]) {
    if (element.id === id || element.id.startsWith(`${id}-`)) ids.add(element.id)
    else element.removeAttribute('id')
  }
  for (const element of [svg, ...svg.querySelectorAll('*')]) {
    for (const { name, value } of Array.from(element.attributes)) {
      if (!paintAttributes.has(name) && !fragmentAttributes.has(name)) continue
      const localId = /^url\(#([\w.-]+)\)$/.exec(value)?.[1]
      if (localId && ids.has(localId)) continue
      if (paintAttributes.has(name) && color.test(value)) continue
      element.removeAttribute(name)
    }
  }

  svg.setAttribute('width', String(Math.ceil(result.width)))
  svg.setAttribute('height', String(Math.ceil(result.height)))
  return { svg: svg.outerHTML }
}

function sourceError(source: string) {
  if (source.length > maxSourceLength) return 'Mermaid 源码超过长度限制。'
  const inspected = source.replace(/<br[ \t]*\/?>/gi, '')
  const directives = /^\s*---(?:[\t ]*\n|$)|%%\s*\{|(?:^|[;\n])\s*(?:click|link|links|style|classDef|linkStyle)\b/i
  const externalContent = /[a-z][a-z\d+.-]*:\/\/|(?:^|[\s("'=])\/\/[^\s/]+|\b(?:javascript|data|file|blob|mailto):|\burl\s*\(|\]\(/i
  const markup = /<\/?[a-z][a-z\d:-]*(?:[ \t][^<>\r\n]*|\/?)>|[\w-]+\s*:\s*image\b|@\{[^}]*\b(?:img|image)\s*:/i
  if (directives.test(inspected) || externalContent.test(inspected) || markup.test(inspected)) {
    return 'Mermaid 源码包含外部资源、交互或自定义配置。'
  }
}

export function renderDiagram(source: string, isCurrent: () => boolean): Promise<DiagramResult> {
  const error = sourceError(source)
  if (error) return Promise.resolve({ error })
  const result = queue.then(async () => {
    if (!isCurrent()) return renderError
    const id = `codex-diagram-${++sequence}`
    const result = await requestDiagram(id, source)
    if ('error' in result) return result
    return isCurrent() ? sanitizeDiagram(id, result) : renderError
  }).catch(() => renderError)
  queue = result.then(() => undefined)
  return result
}
