// Markdown treats the separator before a dot-directory as a punctuation
// escape. Protect it only inside drive-qualified link destinations, after
// markdown-it has established the boundaries (never rewrite code or prose).
export function windowsLinks(md) {
  const parse = md.helpers.parseLinkDestination
  md.helpers = { ...md.helpers, parseLinkDestination(text, start, max) {
    const result = parse(text, start, max)
    if (!result.ok || !/^<?[a-z]:[\\/]/i.test(text.slice(start, start + 4))) return result
    const bracket = text[start] === '<' ? 1 : 0
    const raw = text.slice(start + bracket, result.pos - bracket)
    const protectedPath = raw.replace(/(^|[^\\])\\(?=\.[^\\/.])/g, '$1\\\\')
    if (protectedPath !== raw) result.str = md.utils.unescapeAll(protectedPath)
    return result
  } }
}
