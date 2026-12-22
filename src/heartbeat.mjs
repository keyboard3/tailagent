// Match only complete, standalone automation records. Leave quoted XML,
// code fences, unknown decisions and malformed records visible as text.
const result = /^<heartbeat>\s*<automation_id>\s*([^<>\s]+)\s*<\/automation_id>\s*<decision>\s*(DONT_NOTIFY|NOTIFY)\s*<\/decision>\s*<message>([\s\S]*?)<\/message>\s*<\/heartbeat>$/
const trigger = /^<heartbeat>\s*<automation_id>\s*([^<>\s]+)\s*<\/automation_id>\s*<current_time_iso>\s*([^<>\s]+)\s*<\/current_time_iso>\s*<instructions>[\s\S]*?<\/instructions>\s*<\/heartbeat>$/

export function heartbeat(text) {
  const value = text.trim()
  if (!value.startsWith('<heartbeat>') || value.indexOf('<heartbeat>', 1) !== -1) return
  const match = result.exec(value)
  if (!match || /<\/?(?:heartbeat|message|decision|automation_id)>/.test(match[3])) return
  const message = match[3].trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1').trim()
  if (match[2] === 'NOTIFY' && !message) return
  return { id: match[1], silent: match[2] === 'DONT_NOTIFY', message }
}

export function heartbeatInput(item, result) {
  if (!result || item.clientId || item.content.length !== 1) return false
  const text = item.content[0]?.text
  if (typeof text !== 'string' || item.content[0].type !== 'text') return false
  const match = trigger.exec(text.trim())
  return match?.[1] === result.id && Number.isFinite(Date.parse(match[2]))
}
