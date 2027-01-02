// Start from the entry button while transient user activation is available.
export function enterLandscape() {
  const orientation = screen.orientation as ScreenOrientation & {
    lock?: (mode: 'landscape') => Promise<void>
  }
  if (!/Android/i.test(navigator.userAgent) || !orientation?.lock) return

  const root = document.documentElement
  let closed = false
  let ownsFullscreen = false
  let requested = false
  function release() {
    closed = true
    document.removeEventListener('fullscreenchange', onFullscreen)
    if (requested) {
      requested = false
      orientation.unlock()
    }
    if (ownsFullscreen && document.fullscreenElement === root) {
      void document.exitFullscreen().catch(() => {})
    }
  }
  function onFullscreen() {
    if (ownsFullscreen && document.fullscreenElement !== root) release()
  }
  async function start() {
    if (!document.fullscreenElement && document.fullscreenEnabled) {
      try {
        await root.requestFullscreen()
        ownsFullscreen = document.fullscreenElement === root
        if (closed) return release()
        document.addEventListener('fullscreenchange', onFullscreen)
      } catch {
        // Installed PWAs may allow orientation lock without fullscreen.
      }
    }
    if (closed) return
    requested = true
    try {
      await orientation.lock!('landscape')
    } catch {
      requested = false
      // The preview follows actual viewport dimensions even if lock fails.
    }
  }
  void start()
  return release
}
