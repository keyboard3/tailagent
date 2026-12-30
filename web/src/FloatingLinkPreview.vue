<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue'
import { ExternalLink, Grip, Maximize2, PanelTop, RefreshCw, X } from 'lucide-vue-next'
import { previewUrl } from './previewLink'
import LinkReader from './LinkReader.vue'

const props = defineProps<{ source?: HTMLElement; hidden?: boolean }>()
type Point = { x: number; y: number }
type Bounds = Point & { width: number; height: number }
type Link = { anchor: HTMLAnchorElement; url: URL }
type Movement = 'move' | 'resize'

const menu = ref<Link & Point>()
const menuButton = ref<HTMLButtonElement>()
const preview = ref<Link>()
const moveButton = ref<HTMLButtonElement>()
const revision = ref(0)
const reading = ref(true)
// Keep public articles local to this conversation, never in persistent storage.
const articles = new Map<string, { html: string; url: string; expires: number }>()
function refreshPreview() {
  if (reading.value && preview.value) articles.delete(preview.value.url.href)
  revision.value++
}
const rect = ref<Bounds>()
const viewport = ref<Bounds>({ x: 0, y: 0, width: 0, height: 0 })
const margin = 8
let hold: { timer: number; id: number; point: Point } | undefined
let suppressClick: Link | undefined
const movement = ref<{ kind: Movement; id: number; start: Point; bounds: Bounds }>()

function point(event: MouseEvent): Point {
  return { x: event.clientX, y: event.clientY }
}

function updateViewport() {
  const view = window.visualViewport
  viewport.value = { x: view?.offsetLeft ?? 0, y: view?.offsetTop ?? 0,
    width: view?.width ?? window.innerWidth, height: view?.height ?? window.innerHeight }
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function limit(bounds: Bounds): Bounds {
  const view = viewport.value
  const maxWidth = Math.max(1, view.width - 2 * margin)
  const maxHeight = Math.max(1, view.height - 2 * margin)
  const width = clamp(bounds.width, Math.min(210, maxWidth), maxWidth)
  const height = clamp(bounds.height, Math.min(150, maxHeight), maxHeight)
  return { width, height,
    x: clamp(bounds.x, view.x + margin, view.x + view.width - margin - width),
    y: clamp(bounds.y, view.y + margin, view.y + view.height - margin - height) }
}

const bounds = computed(() => rect.value && limit(rect.value))
const frameStyle = computed(() => {
  const area = bounds.value
  if (!area) return
  return { left: `${area.x}px`, top: `${area.y}px`, width: `${area.width}px`, height: `${area.height}px` }
})
const menuStyle = computed(() => {
  if (!menu.value) return
  const view = viewport.value
  const width = Math.min(184, Math.max(1, view.width - 2 * margin))
  const maxTop = view.y + view.height - margin - 52
  const top = menu.value.y + margin <= maxTop ? menu.value.y + margin : menu.value.y - margin - 52
  return { width: `${width}px`,
    left: `${clamp(menu.value.x, view.x + margin, view.x + view.width - margin - width)}px`,
    top: `${clamp(top, view.y + margin, maxTop)}px` }
})

function getLink(target: EventTarget | null): Link | undefined {
  if (props.hidden || !(target instanceof Element)) return
  const anchor = target.closest<HTMLAnchorElement>('.markdown a[href]')
  if (!anchor || !props.source?.contains(anchor)) return
  const url = previewUrl(anchor.getAttribute('href') ?? '')
  if (!url) return
  return { anchor, url }
}

function cancelHold() {
  if (hold) window.clearTimeout(hold.timer)
  hold = undefined
}

function dismissMenu(restoreFocus = false) {
  if (restoreFocus) menu.value?.anchor.focus({ preventScroll: true })
  menu.value = undefined
}

function showMenu(link: Link, position: Point) {
  cancelHold()
  menu.value = { ...link, ...position }
  void nextTick(() => menuButton.value?.focus({ preventScroll: true }))
}

function startHold(event: PointerEvent) {
  cancelHold()
  if (!event.isPrimary || event.pointerType === 'mouse' || event.button !== 0) return
  const link = getLink(event.target)
  if (!link) return
  const start = point(event)
  const timer = window.setTimeout(() => {
    if (!props.source?.contains(link.anchor) || props.hidden) return cancelHold()
    suppressClick = link
    showMenu(link, start)
  }, 380)
  hold = { timer, id: event.pointerId, point: start }
}

function trackHold(event: PointerEvent) {
  if (hold?.id === event.pointerId && Math.hypot(event.clientX - hold.point.x, event.clientY - hold.point.y) > 10) {
    cancelHold()
  }
}

function contextMenu(event: MouseEvent) {
  const link = getLink(event.target)
  if (!link) return
  event.preventDefault()
  if (event instanceof PointerEvent && event.pointerType !== 'mouse' && event.pointerType !== '') {
    suppressClick = link
  }
  if (menu.value?.anchor !== link.anchor) {
    const area = link.anchor.getBoundingClientRect()
    showMenu(link, event.clientX || event.clientY ? point(event) : { x: area.left, y: area.bottom + 4 })
  }
}

function linkKeys(event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  const link = getLink(event.target)
  if (!link) return
  event.preventDefault()
  const area = link.anchor.getBoundingClientRect()
  showMenu(link, { x: area.left, y: area.bottom + 4 })
}

watch(() => props.source, (source, _, cleanup) => {
  if (!source) return
  const controller = new AbortController()
  const options = { signal: controller.signal }
  source.classList.add('floating-link-preview-source')
  source.addEventListener('pointerdown', startHold, options)
  source.addEventListener('contextmenu', contextMenu, { ...options, capture: true })
  source.addEventListener('touchend', event => {
    if (suppressClick && event.cancelable) event.preventDefault()
  }, { ...options, passive: false })
  source.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return
    const button = event.target.closest('button.link-preview-action')
    if (!button) return
    const link = getLink(button.previousElementSibling)
    if (link) openPreview(link)
  }, options)
  source.addEventListener('keydown', linkKeys, options)
  source.addEventListener('scroll', () => { cancelHold(); dismissMenu() }, options)
  window.addEventListener('pointermove', trackHold, options)
  window.addEventListener('pointerup', cancelHold, options)
  window.addEventListener('pointercancel', cancelHold, options)
  window.addEventListener('pointerdown', event => {
    suppressClick = undefined
    if (menu.value && event.target instanceof Node && !menuButton.value?.contains(event.target)) dismissMenu()
  }, { ...options, capture: true })
  window.addEventListener('click', event => {
    if (!suppressClick || getLink(event.target)?.url.href !== suppressClick.url.href) return
    suppressClick = undefined
    event.preventDefault()
    event.stopImmediatePropagation()
  }, { ...options, capture: true })
  cleanup(() => {
    controller.abort()
    source.classList.remove('floating-link-preview-source')
    cancelHold()
    dismissMenu()
    suppressClick = undefined
  })
}, { immediate: true })

watch(() => props.hidden, hidden => {
  if (!hidden) return
  cancelHold()
  dismissMenu()
  movement.value = undefined
})

onMounted(() => {
  updateViewport()
  window.addEventListener('resize', updateViewport)
  window.visualViewport?.addEventListener('resize', updateViewport)
  window.visualViewport?.addEventListener('scroll', updateViewport)
})
onScopeDispose(() => {
  window.removeEventListener('resize', updateViewport)
  window.visualViewport?.removeEventListener('resize', updateViewport)
  window.visualViewport?.removeEventListener('scroll', updateViewport)
})

function openPreview(link: Link | undefined) {
  if (!link) return
  if (!rect.value) {
    const view = viewport.value
    const width = Math.min(580, view.width < 600 ? view.width * .83 : view.width * .44)
    rect.value = limit({ width, height: Math.min(470, view.height * .52),
      x: view.x + view.width - width - 14, y: view.y + 68 })
  }
  reading.value = true
  preview.value = link
  dismissMenu()
  void nextTick(() => moveButton.value?.focus({ preventScroll: true }))
}

function closePreview() {
  preview.value?.anchor.focus({ preventScroll: true })
  preview.value = undefined
  movement.value = undefined
}

function startMovement(event: PointerEvent, kind: Movement) {
  if (!event.isPrimary || event.button !== 0 || !bounds.value) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  movement.value = { kind, id: event.pointerId, start: point(event), bounds: bounds.value }
}

function adjust(kind: Movement, area: Bounds, dx: number, dy: number) {
  if (kind === 'move') {
    rect.value = limit({ ...area, x: area.x + dx, y: area.y + dy })
    return
  }
  const view = viewport.value
  const width = clamp(area.width + dx, Math.min(210, area.width), view.x + view.width - margin - area.x)
  const height = clamp(area.height + dy, Math.min(150, area.height), view.y + view.height - margin - area.y)
  rect.value = { ...area, width, height }
}

function trackMovement(event: PointerEvent) {
  const active = movement.value
  if (active?.id === event.pointerId) {
    adjust(active.kind, active.bounds, event.clientX - active.start.x, event.clientY - active.start.y)
  }
}

function endMovement(event: PointerEvent) {
  if (movement.value?.id === event.pointerId) movement.value = undefined
}

function movementKeys(event: KeyboardEvent, kind: Movement) {
  if (!bounds.value) return
  const step = event.shiftKey ? 32 : 8
  const dx = (Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')) * step
  const dy = (Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')) * step
  if (!dx && !dy) return
  event.preventDefault()
  adjust(kind, bounds.value, dx, dy)
}
</script>

<template>
  <Teleport to="body">
    <div v-if="menu && !hidden" class="floating-link-menu" :style="menuStyle">
      <button ref="menuButton" type="button" @click="openPreview(menu)" @keydown.esc.stop.prevent="dismissMenu(true)"
        @keydown.tab="dismissMenu(true)"><PanelTop :size="17" />浮窗显示</button>
    </div>
    <section v-if="preview" class="floating-link-window" :class="{ manipulating: movement }" :hidden="hidden"
      :style="frameStyle" aria-label="网页浮窗" @keydown.esc.stop.prevent="closePreview"
      @pointermove="trackMovement" @pointerup="endMovement" @pointercancel="endMovement" @lostpointercapture="endMovement">
      <header>
        <button ref="moveButton" class="floating-link-move" type="button" aria-label="移动浮窗（方向键）"
          :title="preview.url.href" @pointerdown="startMovement($event, 'move')" @keydown="movementKeys($event, 'move')">
          <Grip :size="16" /><span>{{ preview.url.host }}</span>
        </button>
        <button type="button" aria-label="刷新预览" title="刷新预览" @click="refreshPreview"><RefreshCw :size="16" /></button>
        <a :href="preview.url.href" target="_blank" rel="noopener noreferrer" aria-label="在新标签页打开"
          title="在新标签页打开"><ExternalLink :size="16" /></a>
        <button type="button" aria-label="关闭浮窗" title="关闭浮窗" @click="closePreview"><X :size="19" /></button>
      </header>
      <div class="preview-modes" role="group" aria-label="预览方式">
        <button type="button" :aria-pressed="reading" @click="reading = true">阅读</button>
        <button type="button" :aria-pressed="!reading" @click="reading = false">原网页</button>
      </div>
      <LinkReader v-if="reading" :key="revision + preview.url.href" :url="preview.url.href" :articles="articles" />
      <iframe v-else :key="revision" :src="preview.url.href" :title="'网页预览 ' + preview.url.host"></iframe>
      <footer>
        <span>{{ reading ? '公开网页 · 仅显示正文' : '无法嵌入时可在新标签页打开' }}</span>
        <button type="button" class="floating-link-resize" aria-label="调整浮窗大小（方向键）" title="调整浮窗大小"
          @pointerdown="startMovement($event, 'resize')" @keydown="movementKeys($event, 'resize')"><Maximize2 :size="16" /></button>
      </footer>
    </section>
  </Teleport>
</template>

<style scoped>
.floating-link-menu, .floating-link-window {
  position: fixed; box-sizing: border-box; color: var(--ink); background: var(--raised);
  border: 1px solid var(--edge); border-radius: 12px; box-shadow: 0 8px 28px #0003;
}
.floating-link-menu { z-index: 13; padding: 3px; }
.floating-link-window { z-index: 12; display: flex; flex-direction: column; padding: 0; }
.floating-link-window[hidden] { display: none; }
.floating-link-window header, .floating-link-window footer {
  display: flex; align-items: center; flex: none; min-width: 0; padding-inline: 4px;
}
.floating-link-window header { border-bottom: 1px solid var(--line); }
.preview-modes { display:flex; padding: 3px 8px; border-bottom: 1px solid var(--line); }
.floating-link-window .preview-modes button { min-height: 30px; padding: 0 12px; font-size: 13px; color: var(--muted); }
.floating-link-window .preview-modes [aria-pressed=true] { color: var(--link); background: var(--control-hover); font-weight: 600; }
.floating-link-window footer { justify-content: space-between; border-top: 1px solid var(--line); }
.floating-link-window button, .floating-link-window a, .floating-link-menu button {
  display: flex; align-items: center; justify-content: center; flex: none; gap: 6px; box-sizing: border-box;
  min-height: 38px; min-width: 38px; padding: 0; color: inherit; background: transparent;
  border: 0; border-radius: 8px; text-decoration: none; cursor: pointer;
}
.floating-link-window :is(button, a):hover, .floating-link-menu button:hover { background: var(--control-hover); }
.floating-link-window :is(button, a):focus-visible, .floating-link-menu button:focus-visible {
  outline: 2px solid var(--link); outline-offset: -2px;
}
.floating-link-menu button { justify-content: flex-start; min-height: 44px; width: 100%; padding-inline: 9px; }
.floating-link-window .floating-link-move {
  flex: 1; min-width: 0; justify-content: flex-start; padding-inline: 6px; font-size: 13px; font-weight: 600;
  cursor: move; touch-action: none; user-select: none;
}
.floating-link-move svg { flex: none; color: var(--muted); }
.floating-link-move span, .floating-link-window footer span {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.floating-link-window iframe { flex: 1; display: block; width: 100%; min-height: 0; border: 0; background: white; }
.floating-link-window.manipulating iframe { pointer-events: none; }
.floating-link-window footer span { padding-inline: 6px; font-size: 11px; color: var(--muted); }
.floating-link-window .floating-link-resize { min-height: 32px; cursor: nwse-resize; touch-action: none; user-select: none; }
:global(.floating-link-preview-source .markdown a:has(+ .link-preview-action)),
:global(.floating-link-preview-source .markdown a:has(+ .link-preview-action) *) {
  -webkit-touch-callout: none;
}
:global(.floating-link-preview-source .markdown .link-preview-action) {
  display: inline-flex; align-items: center; vertical-align: middle; min-height: 28px;
  margin-inline: 4px; padding: 0 7px; border-radius: 7px; border: 1px solid var(--edge);
  background: var(--raised); color: var(--link); font: 500 12px/1.4 system-ui; cursor: pointer;
}
@media (any-pointer: coarse) {
  :global(.floating-link-preview-source .markdown a:has(+ .link-preview-action)),
  :global(.floating-link-preview-source .markdown a:has(+ .link-preview-action) *) {
    -webkit-user-select: none; user-select: none;
  }
  .floating-link-window header :is(button, a), .floating-link-window .floating-link-resize { min-height: 44px; min-width: 40px; }
  .floating-link-window .floating-link-move { min-width: 0; }
}
</style>
