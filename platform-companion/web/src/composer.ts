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
