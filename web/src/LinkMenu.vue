<script setup lang="ts">
import { nextTick, ref, shallowRef, watch } from 'vue'
import { ExternalLink, Link2, PanelsTopLeft, PictureInPicture2, TextCursorInput } from 'lucide-vue-next'
import { previewUrl, type PreviewLink } from './previewLink'

const props = defineProps<{ source: HTMLElement }>()
const emit = defineEmits<{ preview: [link: PreviewLink] }>()
const active = shallowRef<PreviewLink>()
const panel = ref<HTMLElement>()
function windowOpen(url: string, popup: boolean) {
  window.open(url, '_blank', popup ? 'popup,noopener,noreferrer' : 'noopener,noreferrer')
  close()
}
const position = ref({ left: '0px', top: '0px' })

function close() {
  active.value = undefined
}
function dismiss() {
  active.value?.anchor.focus({ preventScroll: true })
  close()
}
function linkAt(event: Event) {
  if (!(event.target instanceof Element)) return
  const anchor = event.target.closest<HTMLAnchorElement>('.markdown a[data-preview-link]')
  const url = anchor && previewUrl(anchor.getAttribute('href') ?? '')
  if (anchor && url) return { anchor, url }
}
async function show(link: PreviewLink, x: number, y: number) {
  active.value = link
  await nextTick()
  const el = panel.value
  if (!el) return
  const view = window.visualViewport
  const left = view?.offsetLeft ?? 0
  const top = view?.offsetTop ?? 0
  position.value = {
    left: Math.max(left + 6, Math.min(x, left + (view?.width ?? innerWidth) - el.offsetWidth - 6)) + 'px',
    top: Math.max(top + 6, Math.min(y, top + (view?.height ?? innerHeight) - el.offsetHeight - 6)) + 'px',
  }
  el.querySelector('button')?.focus({ preventScroll: true })
}
watch(() => props.source, (source, _, cleanup) => {
  const controller = new AbortController()
  const { signal } = controller
  let timer: number | undefined
  let start: Touch | undefined
  let held = false
  function cancel() {
    window.clearTimeout(timer)
    start = undefined
  }
  source.classList.add('floating-link-preview-source')
  source.addEventListener('contextmenu', event => {
    const link = linkAt(event)
    if (!link || event.shiftKey || event.defaultPrevented) return
    event.preventDefault()
    cancel()
    if (held) return
    const rect = link.anchor.getBoundingClientRect()
    const keyboard = !event.clientX && !event.clientY
    void show(link, keyboard ? rect.left : event.clientX, keyboard ? rect.bottom : event.clientY)
  }, { signal })
  source.addEventListener('touchstart', event => {
    cancel()
    held = false
    const link = linkAt(event)
    if (!link || event.touches.length !== 1) return
    start = event.touches[0]
    const { clientX, clientY } = start
    timer = window.setTimeout(() => {
      start = undefined
      held = true
      void show(link, clientX, clientY)
    }, 480)
  }, { signal, passive: true })
  source.addEventListener('touchmove', event => {
    if (!start) return
    const touch = event.touches[0]
    if (event.touches.length !== 1 || touch.identifier !== start.identifier ||
        Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > 10) cancel()
  }, { signal, passive: true })
  source.addEventListener('touchcancel', () => { cancel(); held = false }, { signal })
  source.addEventListener('touchend', event => {
    cancel()
    if (held && event.cancelable) event.preventDefault()
    held = false
  }, { signal, passive: false })
  cleanup(() => {
    cancel()
    controller.abort()
    source.classList.remove('floating-link-preview-source')
    close()
  })
}, { immediate: true })

watch(active, (link, _, cleanup) => {
  if (!link) return
  const controller = new AbortController()
  const { signal } = controller
  function outside(event: Event) {
    if (!panel.value?.contains(event.target as Node)) close()
  }
  document.addEventListener('pointerdown', outside, { signal, capture: true })
  document.addEventListener('focusin', outside, { signal })
  document.addEventListener('scroll', outside, { signal, capture: true })
  window.addEventListener('blur', close, { signal })
  window.addEventListener('resize', close, { signal })
  cleanup(() => controller.abort())
})
function navigate(event: KeyboardEvent) {
  const buttons = Array.from(panel.value!.querySelectorAll('button'))
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const offset = event.key === 'ArrowDown' ? 1 : -1
  buttons[(index + offset + buttons.length) % buttons.length].focus()
}
async function copy(text: string) {
  const link = active.value
  try {
    await navigator.clipboard.writeText(text)
    if (active.value === link) dismiss()
  } catch {
    if (active.value === link) window.prompt('请手动复制', text)
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="active" ref="panel" class="link-menu" role="menu" aria-label="链接操作" :style="position"
      @keydown.esc.stop.prevent="dismiss" @keydown.up.prevent="navigate" @keydown.down.prevent="navigate"
      @contextmenu.prevent>
      <div class="address" dir="ltr" :title="active.url.href">{{ active.url.href }}</div>
      <button role="menuitem" @click="windowOpen(active.url.href, false)"><ExternalLink />在新标签页打开</button>
      <button role="menuitem" @click="windowOpen(active.url.href, true)"><PanelsTopLeft />在新窗口打开</button>
      <button role="menuitem" @click="emit('preview', active); close()"><PictureInPicture2 />浮窗打开</button>
      <hr>
      <button role="menuitem" @click="copy(active.url.href)"><Link2 />复制链接地址</button>
      <button role="menuitem" @click="copy(active.anchor.innerText)"><TextCursorInput />复制链接文字</button>
    </div>
  </Teleport>
</template>

<style scoped>
:global(.floating-link-preview-source .markdown a[data-preview-link]) { -webkit-touch-callout: none; }
.link-menu {
  position: fixed; z-index: 1000; width: min(236px, calc(100vw - 12px)); max-height: calc(100dvh - 12px);
  box-sizing: border-box; overflow: auto; padding: 5px; background: var(--raised); color: var(--ink);
  border: 1px solid var(--edge); border-radius: 12px; box-shadow: 0 6px 24px #0002, 0 1px 4px #0001;
}
.address { margin: 5px 10px 8px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); font-size: 12px; }
.link-menu button {
  display: flex; align-items: center; gap: 10px; width: 100%; min-height: 35px; padding: 0 10px;
  color: inherit; font: 14px system-ui; background: transparent; border: none; border-radius: 7px; cursor: pointer;
}
.link-menu svg { width: 16px; height: 16px; stroke-width: 1.7; }
.link-menu button:hover, .link-menu button:focus-visible { background: var(--control-hover); }
.link-menu hr { border: 0; border-top: 1px solid var(--line); margin: 4px 6px; }
@media (any-pointer: coarse) { .link-menu button { min-height: 44px; } }
</style>
