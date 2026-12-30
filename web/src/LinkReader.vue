<script setup lang="ts">
import { onMounted, onScopeDispose, ref } from 'vue'

const props = defineProps<{
  url: string
  articles: Map<string, { html: string; url: string; expires: number }>
}>()
const article = ref<HTMLElement>()
const status = ref('正在读取正文…')
const controller = new AbortController()
const blobs: string[] = []
const images = new Map<HTMLImageElement, string>()
let observer: IntersectionObserver | undefined

onScopeDispose(() => {
  controller.abort()
  observer?.disconnect()
  blobs.forEach(url => URL.revokeObjectURL(url))
})

async function request(url: string, image = false) {
  const headers = new Headers({'X-Mobile-Request': '1'})
  if (image) headers.set('X-Reader-Image', '1')
  const response = await fetch('/api/reader?url=' + encodeURIComponent(url), {
    headers, redirect: 'error', cache: 'no-store', signal: controller.signal
  })
  if (!response.ok) throw Error('Unavailable')
  return response
}

function resolveUrl(value: string | null, base: string) {
  if (!value) return
  try {
    const url = new URL(value, base)
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href
  } catch { return }
}

const tags = new Set('h1 h2 h3 h4 h5 h6 p br hr blockquote pre code kbd strong b i em sup sub mark ul ol li dl dt dd figure figcaption table thead tbody tr th td section div'.split(' '))

function extract(html: string, base: string) {
  // Template contents stay in an inert document. Never adopt source nodes or attributes.
  const template = document.implementation.createHTMLDocument().createElement('template')
  template.innerHTML = html
  const doc = template.content
  const title = doc.querySelector('title')?.textContent?.trim()
  doc.querySelectorAll('title,script,style,noscript,template,iframe,object,embed,svg,math,nav,aside,footer,form,button,dialog,[hidden],[aria-hidden=true],[role=navigation],.advertisement,.social-share').forEach(n => n.remove())
  const main = doc.querySelector('main,[role=main]') ?? doc
  const articles = main.querySelectorAll('article')
  const source = articles.length === 1 ? articles[0] : main
  const output = document.createDocumentFragment()
  const heading = source.querySelector('h1') ? '' : main.querySelector('h1')?.textContent || title
  if (heading) {
    const h1 = document.createElement('h1')
    h1.textContent = heading
    output.append(h1)
  }
  let remaining = 20000
  function copy(node: Node, parent: ParentNode, depth: number) {
    if (--remaining < 0 || depth > 100) throw Error('Page too complex')
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(node.textContent ?? '')
      return
    }
    if (!(node instanceof Element)) return
    const tag = node.localName
    let target: HTMLElement | undefined
    if (tag === 'a') {
      const href = resolveUrl(node.getAttribute('href'), base)
      if (href) {
        const link = document.createElement('a')
        link.href = href
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        target = link
      }
    } else if (tag === 'img') {
      const src = resolveUrl(node.getAttribute('data-src') || node.getAttribute('src'), base)
      if (!src || images.size >= 32) return
      const img = document.createElement('img')
      img.alt = node.getAttribute('alt') || ''
      images.set(img, src)
      target = img
    } else if (tags.has(tag)) target = document.createElement(tag)
    if (target) parent.append(target)
    for (const child of node.childNodes) copy(child, target ?? parent, depth + 1)
  }
  for (const child of source.childNodes) copy(child, output, 0)
  if (!output.querySelector('p,pre,li,blockquote,td') && !images.size &&
      (output.textContent?.trim().length ?? 0) < 100) throw Error('No content')
  return output
}

async function loadImage(img: HTMLImageElement) {
  try {
    const response = await request(images.get(img)!, true)
    const blob = await response.blob()
    if (controller.signal.aborted) return
    img.src = URL.createObjectURL(blob)
    blobs.push(img.src)
  } catch { img.replaceWith(img.alt) }
}

onMounted(async () => {
  try {
    const cache = props.articles
    const now = Date.now()
    for (const [key, value] of cache) if (value.expires <= now) cache.delete(key)
    const cached = cache.get(props.url)
    const {html, url} = cached ?? await (await request(props.url)).json()
    if (!article.value || controller.signal.aborted) return
    article.value.replaceChildren(extract(html, url))
    if (!cached) {
      if (cache.size >= 5) cache.delete(cache.keys().next().value!)
      cache.set(props.url, {html, url, expires: Date.now() + 5 * 60_000})
    }
    status.value = ''
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        observer?.unobserve(entry.target)
        void loadImage(entry.target as HTMLImageElement)
      }
    }, {root: article.value})
    images.forEach((_, img) => observer?.observe(img))
  } catch {
    status.value = '无法读取公开正文。可切换到「原网页」或在新标签页打开。'
  }
})
</script>

<template>
  <div v-if="status" role="status" class="reader-message">{{ status }}</div>
  <article ref="article" v-show="!status" class="link-reader" aria-label="网页正文" tabindex="0"></article>
</template>

<style scoped>
.reader-message, .link-reader { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 14px 16px; line-height: 1.75; font-size: 15px; overflow-wrap: anywhere; user-select: text; }
.reader-message { color: var(--muted); font-size: 14px; }
.link-reader :deep(h1) { margin: 0 0 14px; font-size: 1.4em; line-height: 1.35; }
.link-reader :deep(h2) { font-size: 1.2em; line-height: 1.4; }
.link-reader :deep(a) { color: var(--link); text-decoration: underline; }
.link-reader :deep(img) { display: block; max-width: 100%; min-height: 1px; }
.link-reader :deep(figure) { margin: 1em 0; }
.link-reader :deep(pre), .link-reader :deep(table) { display: block; overflow-x: auto; padding: 10px; background: var(--control-hover); border-radius: 6px; }
.link-reader :deep(pre) { white-space: pre; font-size: .88em; }
.link-reader :deep(:is(ul,ol)) { padding-inline-start: 1.4em; }
</style>
