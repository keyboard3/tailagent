type Shortcut = {
  visitedAt?: number
  visitOrder?: number
  live?: { attention?: unknown; reviewPending?: boolean }
}

const priority = (row: Shortcut) => row.live?.attention ? 2 : row.live?.reviewPending ? 1 : 0

export function orderShortcuts<T extends Shortcut>(rows: readonly T[], all: boolean) {
  const pending = rows.filter(priority).sort((a, b) => priority(b) - priority(a))
  const other = rows.filter(row => !priority(row))
  if (all) return [...pending, ...other]
  const recent = other.filter(row => row.visitedAt !== undefined)
    .sort((a, b) => b.visitedAt! - a.visitedAt! || (a.visitOrder ?? 0) - (b.visitOrder ?? 0))
  return [...pending, ...recent.slice(0, 4)]
}
