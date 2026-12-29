// Move existing drafts and preferences once, before any component reads them.
for (const area of ['localStorage', 'sessionStorage'] as const) {
  try {
    const storage = window[area]
    for (const key of Object.keys(storage)) {
      if (!key.startsWith('mobidesk:')) continue
      const next = 'tailagent:' + key.slice('mobidesk:'.length)
      const value = storage.getItem(key)
      if (value === null) continue
      if (storage.getItem(next) === null) storage.setItem(next, value)
      if (storage.getItem(next) === value) storage.removeItem(key)
    }
  } catch { /* Storage may be unavailable or full. Keep the original data. */ }
}
export {}
