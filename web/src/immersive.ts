import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

const touchSlop = 8
const interactive = 'button, a, summary, input, textarea, select, [contenteditable="true"]'

type ImmersiveOptions = {
  initiallyHidden?: boolean
  active: Readonly<Ref<boolean>>
  blocked: Readonly<Ref<boolean>>
  timeline: Ref<HTMLElement | undefined>
  header: Ref<HTMLElement | undefined>
  footer: Ref<HTMLElement | undefined>
}

export function useImmersiveConversation({ active, blocked, timeline, header, footer, initiallyHidden }: ImmersiveOptions) {
  const hidden = ref(initiallyHidden===true && active.value)
  const immersive = computed(() => active.value && hidden.value)
  let touch: { id: number; x: number; y: number; moved: boolean } | undefined
  let pointer: number | undefined
  let composing = false
  let swipeEndedAt = -Infinity
  let insetTop = 0
  let insetBottom = 0

  function isChromeControl(target: EventTarget | null): target is Element {
    return target instanceof Element && !!target.closest(interactive)
      && !!(header.value?.contains(target) || footer.value?.contains(target))
  }

  function hideForScroll() {
    const focus = document.activeElement
    const needsFocus = isChromeControl(focus)
      && focus.matches('input, textarea, select, [contenteditable="true"], :focus-visible')
    if (active.value && !blocked.value && pointer === undefined && !composing && !needsFocus) {
      hidden.value = true
    }
  }

  function reveal() {
    if (active.value) hidden.value = false
  }

  function reset() {
    touch = undefined
    pointer = undefined
    composing = false
    swipeEndedAt = -Infinity
    hidden.value = false
  }

  function updateInsets() {
    const el = timeline.value
    if (!el) return
    const top = active.value && !hidden.value ? header.value?.offsetHeight ?? 0 : 0
    const bottom = active.value && !hidden.value ? footer.value?.offsetHeight ?? 0 : 0
    if (top === insetTop && bottom === insetBottom) return

    const offset = el.scrollTop
    const atLatest = el.scrollHeight - el.clientHeight - offset <= 2
    const newOffset = offset < 1 ? 0 : offset + top - insetTop
    insetTop = top
    insetBottom = bottom
    el.style.setProperty('--conversation-top-inset', top + 'px')
    el.style.setProperty('--conversation-bottom-inset', bottom + 'px')
    if (el.clientHeight) el.scrollTop = atLatest ? el.scrollHeight : newOffset
  }

  function onTouchStart(event: TouchEvent) {
    if (!active.value || event.touches.length !== 1) {
      onTouchCancel()
      return
    }
    const start = event.touches[0]
    touch = { id: start.identifier, x: start.clientX, y: start.clientY, moved: false }
    swipeEndedAt = -Infinity
  }

  function onTouchMove(event: TouchEvent) {
    const point = event.touches.length === 1 ? event.touches[0] : undefined
    if (!touch || !point || point.identifier !== touch.id) return
    const x = Math.abs(point.clientX - touch.x)
    const y = Math.abs(point.clientY - touch.y)
    if (Math.max(x, y) < touchSlop) return
    touch.moved = true
    if (y > x) hideForScroll()
  }

  function onTouchEnd(event: TouchEvent) {
    const id = touch?.id
    if (id !== undefined && Array.from(event.changedTouches).some(point => point.identifier === id)) onTouchCancel()
  }

  function onTouchCancel() {
    if (touch?.moved) swipeEndedAt = performance.now()
    touch = undefined
  }

  function onWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) hideForScroll()
  }

  function onTimelineClick(event: MouseEvent) {
    const target = event.target
    const readingSurface = target instanceof Element && !target.closest(interactive + ', pre, code, label, [role="button"], [role="radio"], [role="option"], [role="checkbox"], [role="link"]')
    if (readingSurface && performance.now() - swipeEndedAt > 400 && window.getSelection()?.isCollapsed !== false) reveal()
  }

  function onPointerDown(event: PointerEvent) {
    if (!active.value || !isChromeControl(event.target)) return
    pointer = event.pointerId
  }

  function onPointerEnd(event: PointerEvent) {
    if (event.pointerId === pointer) pointer = undefined
  }

  function onFocus(event: FocusEvent) {
    if (isChromeControl(event.target)) reveal()
  }

  function onBlur(event: FocusEvent) {
    if (event.target instanceof Element && event.target.matches('input, textarea, [contenteditable="true"]')) composing = false
  }

  function onCompositionStart() { composing = true; reveal() }
  function onCompositionEnd() { composing = false }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      onTouchCancel()
      pointer = undefined
    }
  }

  watch(active, reset)
  watch([active, immersive], updateInsets, { flush: 'post' })
  watch([timeline, header, footer], ([el, top, bottom], _previous, cleanup) => {
    if (!el || !top || !bottom) return
    insetTop = 0
    insetBottom = 0
    const observer = new ResizeObserver(updateInsets)
    observer.observe(top)
    observer.observe(bottom)
    updateInsets()
    cleanup(() => observer.disconnect())
  }, { flush: 'post' })

  onMounted(() => {
    window.addEventListener('pointerup', onPointerEnd)
    window.addEventListener('pointercancel', onPointerEnd)
    document.addEventListener('visibilitychange', onVisibilityChange)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('pointerup', onPointerEnd)
    window.removeEventListener('pointercancel', onPointerEnd)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  })

  return {
    immersive, reveal, reset, updateInsets, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, onWheel, onTimelineClick,
    onPointerDown, onFocus, onBlur, onCompositionStart, onCompositionEnd,
  }
}
