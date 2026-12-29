export type DiffRow = {
  text: string
  kind: 'add' | 'del' | 'hunk' | 'context' | 'meta'
  old?: number
  next?: number
}
export type DiffFile = { path: string; rows: DiffRow[]; truncated?: boolean }

function filename(header: string) {
  return header.slice(4).split('\t')[0].replace(/^"|"$/g, '').replace(/^[ab]\//, '')
}

export function parseDiff(source: string): DiffFile[] {
  // Keep unusually large inputs in the plain-text viewer.
  if (source.length > 512_000) return []
  const lines = source.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
  if (lines.length > 5000) return []
  const files: DiffFile[] = []
  let file: DiffFile = { path: 'Diff', rows: [] }
  let old: number | undefined, next: number | undefined
  let left = 0, right = 0, header = false, changed = false, named = false
  function begin(path: string) {
    if (header || changed) {
      files.push(file)
      file = { path, rows: [] }
    } else file.path = path
    old = next = undefined
    left = right = 0
    header = changed = named = false
  }
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]
    const row: DiffRow = { text, kind: 'meta' }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text)
    if (text.startsWith('diff --git ')) {
      begin(text.slice(11).split(' b/').at(-1)!)
      header = true
    } else if (left <= 0 && right <= 0 && text.startsWith('--- ') && lines[i+1]?.startsWith('+++ ')) {
      const before = filename(text), after = filename(lines[++i])
      const path = after === '/dev/null' ? before : before === '/dev/null' || before === after ? after : before + ' → ' + after
      if (header && !changed && !named) file.path = path
      else begin(path)
      header = named = true
      file.rows.push(row, { text: lines[i], kind: 'meta' })
      continue
    } else if (hunk) {
      old = Number(hunk[1])
      next = Number(hunk[3])
      left = Number(hunk[2] ?? 1)
      right = Number(hunk[4] ?? 1)
      row.kind = 'hunk'
    } else if (text.startsWith('+') || text.startsWith('-') || text.startsWith(' ')) {
      row.kind = text[0] === '+' ? 'add' : text[0] === '-' ? 'del' : 'context'
      if (row.kind !== 'context') changed = true
      if (row.kind !== 'add' && old !== undefined) { row.old = old++; left-- }
      if (row.kind !== 'del' && next !== undefined) { row.next = next++; right-- }
    }
    file.rows.push(row)
  }
  if (!changed && !header && !files.length) return []
  files.push(file)
  return files
}
