import { suggestionActions } from './markdownSuggestions'
import type { parseMessage } from './markdown'

type View = { running: boolean; partial: boolean; channel?: string; waiting?: boolean; notice: string; stop?: string }
type Message = { role: string; index: number; text: string; notice: string }

export function platformSuggestion(view: View | undefined, message: Message | undefined, parse: typeof parseMessage) {
  // ACP reports end_turn. Gateway and replayed history can have no stop reason.
  if (view?.running !== false || view.channel || view.partial || view.waiting || view.notice || (view.stop && view.stop !== 'end_turn')) return
  if (!message || message.index < 0 || message.notice || message.role !== 'answer' || !message.text.trim()) return
  const actions = suggestionActions(parse(message.text).tokens)
  if (actions) return { message, actions }
}
