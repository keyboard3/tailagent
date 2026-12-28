// Project recorded file edits only. Never read a path or invoke git to build a preview.
export const safePath = value => {
  if (typeof value !== 'string' || /[\0-\x1f]/.test(value)) return ''
  const parts = value.replaceAll('\\','/').split('/').filter(Boolean)
  if (!parts.length || parts.some(p => /^(?:\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.git|auth\.json|credentials(?:\..*)?|id_(?:ed25519|rsa)|.*\.(?:pem|p12|key))$/i.test(p))) return ''
  return parts.slice(-3).join('/').slice(-200)
}
export function changePreview(turn, visible = []) {
  const files = []
  const messages = new Set(visible.map(item => item.id))
  let afterItemId = null
  let left = 48000, limited = false
  const seen = new Set()
  for (const item of turn.items || []) {
    if (item?.type !== 'fileChange' && messages.has(item?.id)) afterItemId = item.id
    if (item?.type !== 'fileChange' || item.status !== 'completed' || typeof item.id !== 'string' ||
        seen.has(item.id) || !Array.isArray(item.changes) ||
        (item.moderation?.display ? item.moderation.display.mode !== 'show' : item.moderation?.moderated)) continue
    seen.add(item.id)
    for (const change of item.changes) {
      if (files.length >= 24 || !left) { limited = true; break }
      const path = safePath(change?.path), kind = change?.kind?.type
      if (!path || !['add','delete','update'].includes(kind) || typeof change.diff !== 'string') continue
      const moved = change.kind.move_path || change.kind.movePath
      if (moved && !safePath(moved)) continue
      const raw = change.diff.slice(0, Math.min(16000,left))
      const text = raw.split(/\r?\n/,401).slice(0,400).join('\n')
      left -= raw.length
      files.push({path,kind,text,afterItemId,...(moved ? {to:safePath(moved)} : {}),
        truncated:raw.length < change.diff.length || raw.split('\n',401).length > 400})
    }
  }
  return files.length ? {files,limited} : undefined
}
