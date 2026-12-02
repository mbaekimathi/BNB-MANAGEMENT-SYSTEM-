/** Crash recovery — a failed lazy-chunk fetch (a new deploy while a tab was
 *  open, a stale cached shell, a flaky connection) otherwise surfaces as a
 *  blank page: React.lazy throws and nothing catches it. */

const RELOAD_KEY = 'haven.chunk-reload'
const RELOAD_WINDOW = 60_000

const CHUNK_RE =
  /dynamically imported module|module script failed|error loading dynamically imported module|Loading chunk|ChunkLoadError|vite:preloadError/i

/** Chrome, Firefox and Safari each word a failed dynamic import differently. */
export const isChunkLoadError = (err: unknown): boolean => {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err)
  return CHUNK_RE.test(msg)
}

let attempted = false

/** Reload at most once a minute — a persistent failure falls through to the
 *  error screen instead of looping forever. Returns false when a reload was
 *  already attempted recently. */
export function reloadOnce(): boolean {
  if (attempted) return false
  attempted = true
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0)
    if (Date.now() - last < RELOAD_WINDOW) return false
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
  } catch {
    /* storage blocked — reload anyway */
  }
  location.reload()
  return true
}

/** Vite emits `vite:preloadError` when a lazy import (or a preloaded
 *  dependency of one) fails — reloading picks up the fresh build. Call once
 *  per entry before the app mounts. */
export function installCrashRecovery() {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault()
    reloadOnce()
  })
}
