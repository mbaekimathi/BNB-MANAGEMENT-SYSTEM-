/* Haven Stays service worker — powers "install app" for both entries
 * (the portal and Haven Chat) and keeps the shells usable on a flaky
 * connection.
 *
 * Caching rules:
 *  - navigations and anything not listed below are network-first, so a new
 *    deploy is picked up immediately (a stale shell once broke this app) —
 *    but navigations race a short timeout, so a dead-or-crawling link falls
 *    back to the cached shell instead of hanging on a TCP timeout; the
 *    in-flight fetch still updates the cache when it lands;
 *  - /assets/ and /icons/ are cache-first — Vite hashes asset filenames, so
 *    they're immutable;
 *  - /media/ (room photos, avatars, attachments) is cache-first too — the
 *    same image URL always returns the same file, and caching keeps guest
 *    and room cards rendering while offline;
 *  - /api, /site-admin, /static and Vite's dev-module paths are never
 *    cached here — API reads have their own offline layer in the app
 *    (IndexedDB) where user scoping and freshness windows apply.
 * Bump VERSION to force a clean cache on the next load. */
const VERSION = 'v5'
const SHELL_CACHE = `haven-shell-${VERSION}`
const ASSET_CACHE = `haven-assets-${VERSION}`
const PAGE_CACHE = `haven-pages-${VERSION}`
const MEDIA_CACHE = `haven-media-${VERSION}`
const CACHES = [SHELL_CACHE, ASSET_CACHE, PAGE_CACHE, MEDIA_CACHE]
const SHELL = ['/', '/index.html', '/chat.html', '/manifest.json', '/manifest-chat.json']
const NEVER_CACHE = /^\/(api|site-admin|static|src|node_modules|@vite|@fs|@react-refresh|__vite)(\/|$)/
/** Media entries are few-MB images at most — cap the store so a busy desk
 *  can't fill the disk; oldest entries evict first. */
const MEDIA_MAX = 400

self.addEventListener('install', (event) => {
  // addAll aborts the whole install if any one file is missing (e.g. a
  // deployment without chat.html) — fetch each entry independently.
  event.waitUntil(
    caches.open(SHELL_CACHE).then((c) => Promise.allSettled(SHELL.map((url) => c.add(url)))).then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => !CACHES.includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  )
})

/** Longest a navigation waits on the wire before the cached shell answers —
 *  bounds load time on links that are alive but too slow to be useful. */
const NAV_TIMEOUT = 3500

async function networkFirst(request, cacheName, fallback, timeoutMs = 0) {
  const cache = await caches.open(cacheName)
  const network = fetch(request).then((res) => {
    if (res.ok) cache.put(request, res.clone())
    return res
  })
  const res = timeoutMs
    ? await Promise.race([network.catch(() => null), new Promise((r) => setTimeout(() => r(null), timeoutMs))])
    : await network.catch(() => null)
  if (res) return res
  // The fallback shell lives in SHELL_CACHE — match across all caches.
  const hit = (await cache.match(request)) ?? (fallback ? await caches.match(fallback) : null)
  // Nothing cached (first-ever visit): the in-flight fetch may still land.
  return hit ?? (await network.catch(() => null)) ?? Response.error()
}

async function cacheFirst(request, cacheName = ASSET_CACHE, cap = 0) {
  const cache = await caches.open(cacheName)
  const hit = await cache.match(request)
  if (hit) return hit
  const res = await fetch(request)
  if (res.ok) {
    cache.put(request, res.clone())
    if (cap) cache.keys().then((keys) => keys.length > cap && keys.slice(0, keys.length - cap).forEach((k) => cache.delete(k)))
  }
  return res
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== location.origin) return
  if (NEVER_CACHE.test(url.pathname)) return

  if (request.mode === 'navigate') {
    const fallback = url.pathname === '/chat.html' ? '/chat.html' : '/index.html'
    event.respondWith(networkFirst(request, PAGE_CACHE, fallback, NAV_TIMEOUT))
    return
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(cacheFirst(request))
    return
  }
  if (url.pathname.startsWith('/media/')) {
    event.respondWith(cacheFirst(request, MEDIA_CACHE, MEDIA_MAX))
    return
  }
  event.respondWith(networkFirst(request, PAGE_CACHE))
})
