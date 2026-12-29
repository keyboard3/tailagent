import { reactive } from 'vue'
import type { Thread } from './thread'

export function useProjectPreview(expanded = reactive(new Set<string>())) {

  function toggle(key: string) {
    if (!expanded.delete(key)) expanded.add(key)
  }

  function preview<T extends Thread>(key: string, rows: T[], selectedId: string | undefined) {
    const first = rows.filter((row, index) => index < 5 || row.id === selectedId)
    const hidden = rows.length - first.length
    const open = expanded.has(key)
    return { visible: open || !hidden ? rows : first, hidden, open }
  }

  return { preview, toggle }
}
