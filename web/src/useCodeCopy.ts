import { onScopeDispose } from 'vue'

export function useCodeCopy() {
  const copyTimers = new Map<HTMLButtonElement, number>()
  onScopeDispose(() => copyTimers.forEach(timer => window.clearTimeout(timer)))

  return async function copyCode(button: HTMLButtonElement) {
    const code = button.closest('.code-block')?.querySelector('pre > code')
    const label = button.querySelector('span')
    if (!code || !label) return
    window.clearTimeout(copyTimers.get(button))
    try {
      await navigator.clipboard.writeText(code.textContent ?? '')
      label.textContent = '已复制'
    } catch {
      if (!button.isConnected) return
      window.getSelection()?.selectAllChildren(code)
      label.textContent = '已选中，请手动复制'
    }
    if (!button.isConnected) return
    copyTimers.set(button, window.setTimeout(() => {
      label.textContent = '复制代码'
      copyTimers.delete(button)
    }, 2200))
  }
}
