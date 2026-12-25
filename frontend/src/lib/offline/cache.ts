import { GET_STORE, META_STORE, idb } from './store'

/** Persistent read cache — the offline half of GET requests. Successful GETs
 *  write through (`recordGet`); a network-failed GET reads the last good
 *  answer back (`serveGet`), so pages keep rendering their last-known data
 *  instead of erroring out.
 *
 *  Entries key on `scope|url|params` where `scope` is the token's user id —
 *  two staff accounts sharing one device never see each other's cached data.
 *  Freshness is per-path: reference data (rooms, packages, staff) stays
 *  usable for a week, transaction lists for a day. */

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Path → max staleness the fallback will serve, longest wins. A response
 *  older than its window is treated as a miss — too stale to present as
 *  current, even labelled. */
const TTL: [RegExp, number][] = [
  [/^\/auth\/me\//, 30 * DAY],
  [/^\/auth\/roles\//, 30 * DAY],
  [/^\/bnb\/(branches|rooms|room-activities|packages|suppliers|kiosk-items|my-branch|tills\/staff|tickets\/staff|kra-codes)\//, 7 * DAY],
  [/^\/hr\/(summary|employees|team|task-types|my-attendance)\//, 2 * DAY],
  [/^\/bnb\//, DAY],
  [/^\/hr\//, DAY],
]
const DEFAULT_TTL = 12 * HOUR
const MAX_ENTRIES = 800

interface CacheEntry {
  data: unknown
  /** When the response was captured — age decides whether it still serves. */
  at: number
}

/** Key-stable JSON: object keys sorted so `{a:1,b:2}` and `{b:2,a:1}` share a
 *  cache entry. Params are small flat objects — recursion guards nesting. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export const cacheKey = (scope: string, url: string, params: unknown) => `${scope}|${url}|${stable(params ?? null)}`

const ttlFor = (url: string) => TTL.find(([re]) => re.test(url))?.[1] ?? DEFAULT_TTL

const dirtyKey = (scope: string) => `dirty:${scope}`

/** Stamp the scope's last successful write — cached reads captured before it
 *  are pre-write state and mustn't serve, TTL or not. Awaited on the write
 *  path so the very next read can't race past the stamp. */
export async function markDirty(scope: string) {
  await idb.put(META_STORE, Date.now(), dirtyKey(scope))
}

/** Last good response for this request — inside its freshness window AND
 *  captured after the scope's last write (a read older than a payment or
 *  check-in shows a register that no longer exists). */
export async function serveGet<T>(scope: string, url: string, params: unknown): Promise<{ data: T; at: number } | null> {
  const [entry, dirtyAt] = await Promise.all([
    idb.get<CacheEntry>(GET_STORE, cacheKey(scope, url, params)),
    idb.get<number>(META_STORE, dirtyKey(scope)),
  ])
  if (!entry || Date.now() - entry.at > ttlFor(url)) return null
  if (dirtyAt && entry.at <= dirtyAt) return null
  return { data: entry.data as T, at: entry.at }
}

/** Write-through on every successful GET — always reflects the newest
 *  answer, so the offline fallback is as fresh as the last render. */
export async function recordGet(scope: string, url: string, params: unknown, data: unknown) {
  await idb.put(GET_STORE, { data, at: Date.now() }, cacheKey(scope, url, params))
  void trim()
}

/** LRU cap — the cache can't grow past MAX_ENTRIES; oldest entries evict
 *  first. Runs async off the put path, failures are ignored. */
let trimming = false
async function trim() {
  if (trimming) return
  trimming = true
  try {
    const keys = await idb.keys(GET_STORE)
    if (!keys || keys.length <= MAX_ENTRIES) return
    const all = await Promise.all(keys.map(async (k) => ({ k, e: await idb.get<CacheEntry>(GET_STORE, k) })))
    const byAge = all.sort((a, b) => (a.e?.at ?? 0) - (b.e?.at ?? 0))
    for (const { k } of byAge.slice(0, keys.length - MAX_ENTRIES)) await idb.del(GET_STORE, k)
  } finally {
    trimming = false
  }
}
