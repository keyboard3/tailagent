import { ref } from 'vue'
import type { Thread } from './thread'

export function useProjectPreview() {
  const expanded = ref(new Set<string>())

  function toggle(key: string) {
    if (!expanded.value.delete(key)) expanded.value.add(key)
  }

  function preview(key: string, rows: Thread[], selectedId: string | undefined, searching: boolean) {
    const first = rows.filter((row, index) => index < 5 || row.id === selectedId)
    const hidden = searching ? 0 : rows.length - first.length
    const open = expanded.value.has(key)
    return { visible: open || !hidden ? rows : first, hidden, open }
  }

  return { preview, toggle }
}
