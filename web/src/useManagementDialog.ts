import { nextTick, onBeforeUnmount, ref } from 'vue'
import './managementDialog.css'

// Keep the workspace mounted. Only pop the entry created by this dialog.
export function useManagementDialog() {
  const visible = ref(false)
  const dialog = ref<HTMLDialogElement | null>(null)
  let trigger: HTMLElement | null = null
  let marker = ''
  let closing: Promise<void> | undefined
  let done: (() => void) | undefined
  function finish() {
    window.removeEventListener('popstate', finish)
    dialog.value?.close()
    visible.value = false
    trigger?.focus({ preventScroll: true })
    trigger = null
    marker = ''
    done?.()
    done = closing = undefined
  }
  function show() {
    if (visible.value) return
    trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    marker = crypto.randomUUID()
    history.pushState({ ...history.state, agentManagement: marker }, '')
    window.addEventListener('popstate', finish)
    visible.value = true
    void nextTick(() => { if (visible.value) dialog.value?.showModal() })
  }
  function close(): Promise<void> {
    if (closing) return closing
    if (!visible.value || history.state?.agentManagement !== marker) {
      finish()
      return Promise.resolve()
    }
    closing = new Promise(resolve => { done = resolve })
    history.back()
    return closing
  }
  onBeforeUnmount(() => {
    if (!visible.value) return
    if (!closing && history.state?.agentManagement === marker) history.back()
    finish()
  })
  return { dialog, visible, show, close }
}
