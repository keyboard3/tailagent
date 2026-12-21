// Only recognize complete standalone Desktop directives. Ambiguous Markdown
// stays intact, including quoted examples, code and mixed prose.
export function turnQuestions(text) {
  if (!text.startsWith(':::question_for_user') || text.length > 32768) return
  const questions = []
  const groups = text.trim().replaceAll('\r\n', '\n').split(/\n:::[ \t]*\n+?(?=:::question_for_user)/)
  for (const [i, group] of groups.entries()) {
    const lines = group.split('\n')
    if (!/^:::question_for_user(?:\{\})?[ \t]*$/.test(lines.shift())) return
    if (i === groups.length - 1 && lines.pop() !== ':::') return
    const content = lines.filter(line => line.trim())
    const title = content.shift()?.replace(/^#{1,6} +/, '').trim()
    if (!title || title.startsWith(':::') || /^\d+[.)] /.test(title)) return
    const options = []
    for (const line of content) {
      const match = /^(\d+)[.)] +(.+)$/.exec(line)
      if (!match || Number(match[1]) !== options.length + 1 || !match[2].trim()) return
      options.push(match[2].trim())
    }
    questions.push({title, options})
  }
  return questions
}
