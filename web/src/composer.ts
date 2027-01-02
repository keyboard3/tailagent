import { ref, watch } from 'vue'

// Blur only after submit: moving the button on pointer down can cancel the tap.
export function dismissKeyboard(event: SubmitEvent) {
  const field = document.activeElement
  if (field instanceof HTMLTextAreaElement && field.form === event.currentTarget &&
      window.matchMedia('(pointer: coarse)').matches) field.blur()
}

export function composerKeys() {
  let composing = false
  let endedAt = -Infinity
  return {
    compositionstart() { composing = true },
    compositionend(event: CompositionEvent) {
      composing = false
      endedAt = event.timeStamp
    },
    keyup(event: KeyboardEvent) {
      if (event.key === 'Enter') endedAt = -Infinity
    },
    keydown(event: KeyboardEvent) {
      if (event.key !== 'Enter' || event.defaultPrevented || event.shiftKey || event.altKey ||
          composing || event.isComposing || event.keyCode === 229) return
      if (!event.ctrlKey && !event.metaKey && window.matchMedia('(pointer: coarse)').matches) return
      event.preventDefault()
      if (event.repeat || event.timeStamp - endedAt < 80) return
      const form = (event.currentTarget as HTMLTextAreaElement).form
      const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]:enabled')
      submit?.click()
    },
  }
}

export function useSlowSend(current: () => string | boolean | undefined) {
  const slow = ref(false)
  watch(current, (key, _, cleanup) => {
    slow.value = false
    if (!key) return
    const timer = window.setTimeout(() => { slow.value = true }, 3000)
    cleanup(() => window.clearTimeout(timer))
  }, { flush: 'sync' })
  return slow
}
