/* Haven Stays service worker — powers "install app" for both entries
 * (the portal and Haven Chat) and keeps the shells usable on a flaky
 * connection.
 *
 * Caching rules:
 *  - navigations and anything not listed below are network-first, so a new
 *    deploy is picked up immediately (a stale shell once broke this app);
 *  - /assets/ and /icons/ are cache-first — Vite hashes asset filenames, so
 *    they're immutable;
 *  - /api, /site-admin, /media, /static and Vite's dev-module paths are never
 *    cached — they're live, authed or unhashed dev responses.
 * Bump VERSION to force a clean cache on the next load. */
const VERSION = 'v3'
const SHELL_CACHE = `haven-shell-${VERSION}`
const ASSET_CACHE = `haven-assets-${VERSION}`
const PAGE_CACHE = `haven-pages-${VERSION}`
const CACHES = [SHELL_CACHE, ASSET_CACHE, PAGE_CACHE]
const SHELL = ['/', '/index.html', '/chat.html', '/manifest.json', '/manifest-chat.json']
const NEVER_CACHE = /^\/(api|site-admin|media|static|src|node_modules|@vite|@fs|@react-refresh|__vite)(\/|$)/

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

async function networkFirst(request, cacheName, fallback) {
  const cache = await caches.open(cacheName)
  try {
    const res = await fetch(request)
    if (res.ok) cache.put(request, res.clone())
    return res
  } catch {
    // The fallback shell lives in SHELL_CACHE — match across all caches.
    return (await cache.match(request)) ?? (fallback ? await caches.match(fallback) : Response.error())
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE)
  const hit = await cache.match(request)
  if (hit) return hit
  const res = await fetch(request)
  if (res.ok) cache.put(request, res.clone())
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
    event.respondWith(networkFirst(request, PAGE_CACHE, fallback))
    return
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(cacheFirst(request))
    return
  }
  event.respondWith(networkFirst(request, PAGE_CACHE))
})
