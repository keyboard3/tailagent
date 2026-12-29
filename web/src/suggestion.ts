import { parseMessage } from './markdown'
import { suggestionActions } from './markdownSuggestions'
import type { Turn } from './thread'

export type { Suggestion } from './markdownSuggestions'

export function suggestionFor(turn?: Turn) {
  if (!turn || turn.status !== 'completed' || turn.items.some(i => i.questions?.length)) return
  const item = turn.items.at(-1)
  if (!item || item.kind !== 'answer' || item.automation || !item.text.trim()) return
  const actions = suggestionActions(parseMessage(item.text).tokens)
  if (actions) return { itemId: item.id, actions }
}
