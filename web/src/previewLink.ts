export function previewUrl(href: string) {
  if (!/^https?:\/\//i.test(href)) return
  try {
    const url = new URL(href)
    // TailAgent itself disallows embedding.
    if (!url.username && !url.password && url.origin !== globalThis.location?.origin) return url
  } catch {
    return
  }
}

export const previewAction = '<button type="button" class="link-preview-action" title="浮窗显示">浮窗</button>'
