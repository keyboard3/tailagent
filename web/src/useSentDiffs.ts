import { shallowReactive, watch, type Ref } from 'vue'

type Message = { role: string; text: string }
type View = { id: string; messages: Message[]; stop?: string; partial: boolean }

function retains(prefix: Message[], messages: Message[]) {
  return prefix.every((m,i) => messages[i]?.role === m.role && messages[i].text === m.text)
}

export function useSentDiffs(epoch: Ref<string>) {
  const sessions = shallowReactive(new Map<string, { prefix: Message[]; files: Map<number, File[]> }>())
  watch(epoch, () => sessions.clear(), { flush: 'sync' })

  // External platforms have no stable message IDs. Never relocate a preview by name or text.
  function reconcile(view: View) {
    const saved = sessions.get(view.id)
    if (!saved) return
    if (view.partial || !retains(saved.prefix, view.messages)) {
      sessions.delete(view.id)
    } else if (view.stop === 'unknown' || view.stop === 'not_sent') {
      const index = view.messages.map(m => m.role).lastIndexOf('user')
      const files = new Map(saved.files)
      files.delete(index)
      if (files.size) sessions.set(view.id, { prefix: saved.prefix, files })
      else sessions.delete(view.id)
    }
  }

  function remember(connection: string, before: View, after: View, text: string, sent: File[]) {
    const previews = sent.filter(file => /\.(diff|patch)$/i.test(file.name) || /^image\/(png|jpeg|gif|webp)$/.test(file.type))
    if (!previews.length || epoch.value !== connection || before.id !== after.id || before.partial || after.partial ||
        after.stop === 'unknown' || after.stop === 'not_sent' || !retains(before.messages, after.messages)) return
    const index = before.messages.length
    const message = after.messages[index]
    if (message?.role !== 'user' || after.messages.slice(index+1).some(m => m.role === 'user')) return
    // Mirrors preparePlatformInput. Desktop may also echo the original upload trailer.
    const display = [text.trim() ? text : '', ...sent.map(file => '附件 · ' + file.name)].filter(Boolean).join('\n')
    if (message.text !== display && !message.text.startsWith(display + '\n\n[Codex Mobile 文件附件]\n')) return
    const files = new Map(sessions.get(after.id)?.files)
    files.set(index, previews)
    sessions.set(after.id, { prefix: after.messages.slice(0,index+1), files })
  }

  function lookup(id: string, index: number, text: string) {
    const saved = sessions.get(id)
    return saved?.prefix[index]?.text === text ? saved.files.get(index) : undefined
  }
  return {
    reconcile, remember,
    lookup: (...args:Parameters<typeof lookup>)=>lookup(...args)?.filter(file=>/\.(diff|patch)$/i.test(file.name)),
    images: (...args:Parameters<typeof lookup>)=>lookup(...args)?.filter(file=>! /\.(diff|patch)$/i.test(file.name))
  }
}
