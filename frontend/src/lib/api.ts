import axios, { AxiosError, type AxiosResponse } from 'axios'
import { cacheKey, markDirty, recordGet, serveGet } from './offline/cache'
import { enqueueWrite, initOffline, isQueuedError } from './offline/queue'
import { API_REFRESHED, markOffline, markOnline } from './offline/status'

export type Role =
  | 'admin'
  | 'company_manager'
  | 'it_support'
  | 'company_store_manager'
  | 'branch_store_manager'
  | 'branch_manager'
  | 'branch_receptionist'
  | 'branch_employee'
  | 'branch_housekeeping'

export interface BranchInfo {
  id: number
  name: string
  code: string
  location: string
  phone: string
  email: string
  photo: string | null
  /** Workspace theme name the branch picked for this user's role, if any. */
  theme: string | null
}

export interface Employee {
  id: number
  code: string
  email: string
  first_name: string
  last_name: string
  full_name: string
  phone: string
  photo: string | null
  role: Role
  role_label: string
  status: 'pending' | 'active' | 'suspended'
  status_label: string
  branch: number | null
  branch_name: string | null
  branch_detail: BranchInfo | null
  /** Shared front-desk account — the branch it serves, else null. Desk writes
   *  from one must carry a receptionist's `staff_code` so the record files
   *  under the receptionist whose code approved it instead of the shared
   *  sign-in. */
  reception_of: number | null
  last_login: string | null
  created_at: string
}

export interface LoginResponse {
  access: string
  refresh: string
  user: Employee
}

export interface SignupPayload {
  first_name: string
  last_name: string
  email: string
  phone: string
  code: string
  password: string
  confirm_password: string
  photo: File | null
}

const ACCESS_KEY = 'haven.access'
const REFRESH_KEY = 'haven.refresh'

export const tokens = {
  get access() {
    return localStorage.getItem(ACCESS_KEY) ?? sessionStorage.getItem(ACCESS_KEY)
  },
  get refresh() {
    return localStorage.getItem(REFRESH_KEY) ?? sessionStorage.getItem(REFRESH_KEY)
  },
  save(access: string, refresh: string, remember?: boolean) {
    const persistent = remember ?? localStorage.getItem(REFRESH_KEY) !== null
    const store = persistent ? localStorage : sessionStorage
    this.clear()
    store.setItem(ACCESS_KEY, access)
    store.setItem(REFRESH_KEY, refresh)
  },
  clear() {
    for (const s of [localStorage, sessionStorage]) {
      s.removeItem(ACCESS_KEY)
      s.removeItem(REFRESH_KEY)
    }
  },
}

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL ?? '/api',
  headers: { 'Content-Type': 'application/json' },
})

/** Extra axios config flags the offline layer understands. */
declare module 'axios' {
  interface AxiosRequestConfig {
    /** Set by the drain — a replayed write must never re-queue itself. */
    __replaying?: boolean
    /** Connectivity probe — never cache-served, never queued, never counted. */
    __probe?: boolean
    /** Opt a write out of the offline outbox (auth flows opt out by URL). */
    __noQueue?: boolean
    /** Opt a read out of stale-while-revalidate — always wait for the wire. */
    __noSwr?: boolean
    /** Set by the request interceptor — the response came from the read cache. */
    __fromCache?: boolean
    /** Set by the request interceptor — this cached read is stale enough to
     *  want a background refetch. */
    __revalidate?: boolean
    /** Set by the revalidator — a background refetch must hit the wire and
     *  record its own answer (never itself cache-served or re-revalidated). */
    __revalidating?: boolean
  }
}

/** A cached read younger than this answers without a background refetch at
 *  all — it was pulled moments ago. Older entries still answer instantly,
 *  but also kick a refetch whose result streams into mounted views. */
const REVALIDATE_MIN = 20_000

/** In-flight background refetches, keyed like the read cache — a page full
 *  of widgets mounting the same list triggers one refetch, not five. */
const revalidating = new Set<string>()

/** Background half of stale-while-revalidate: refetch the request for real,
 *  store the answer, then tell mounted views their data moved. The in-memory
 *  shared-GET windows are dropped first — they may still be holding the older
 *  answer the cache just replaced. */
function revalidateGet(scope: string, url: string, params: unknown) {
  const key = cacheKey(scope, url, params)
  if (revalidating.has(key)) return
  revalidating.add(key)
  api
    .get(url, { params, __revalidating: true })
    .then(async (res) => {
      /** A network-failed refetch resolves the same cached entry via the
       *  error path — nothing new arrived, nothing to announce. */
      if ((res as AxiosResponse & { fromCache?: boolean }).fromCache) return
      await recordGet(scope, url, params, res.data)
      invalidateGetCache()
      window.dispatchEvent(new Event(API_REFRESHED))
    })
    .catch(() => {
      /* link still flaky — the cached answer stays the answer */
    })
    .finally(() => revalidating.delete(key))
}

/** Cache scope = the token's user id — two staff accounts sharing a device
 *  get separate read caches, and queued writes only replay under the
 *  identity that made them. 'anon' covers pre-login reads (roles). */
export function tokenScope(): string {
  const t = tokens.access ?? tokens.refresh
  if (!t) return 'anon'
  try {
    const claims = JSON.parse(atob(t.split('.')[1]))
    return String(claims.user_id ?? 'anon')
  } catch {
    return 'anon'
  }
}

api.interceptors.request.use(async (config) => {
  const access = tokens.access
  if (access) config.headers.Authorization = `Bearer ${access}`
  /** The browser reports no link — skip the doomed round trip entirely so
   *  reads answer from cache instantly and writes park without hanging on a
   *  TCP timeout. Lands in the response interceptor's network-error path. */
  if (navigator.onLine === false && !config.__replaying) {
    throw new AxiosError('browser reports offline', AxiosError.ERR_NETWORK, config)
  }
  /** Stale-while-revalidate for reads: a cached answer still inside its
   *  freshness window (and newer than the scope's last write) resolves the
   *  request instantly — mounted pages render without waiting on the wire.
   *  Entries older than REVALIDATE_MIN also flag for a background refetch
   *  (the response interceptor kicks it), so the "less time to load" never
   *  costs freshness: the pulled answer streams in moments later. */
  if (
    (!config.method || config.method === 'get') &&
    !config.__probe &&
    !config.__replaying &&
    !config.__revalidating &&
    !config.__noSwr
  ) {
    const cached = await serveGet(tokenScope(), config.url ?? '', config.params)
    if (cached) {
      config.__fromCache = true
      config.__revalidate = Date.now() - cached.at > REVALIDATE_MIN
      const cachedData = cached.data
      config.adapter = () =>
        Promise.resolve({
          data: cachedData,
          status: 200,
          statusText: 'OK (cache)',
          headers: {},
          config,
          fromCache: true,
        } as AxiosResponse)
    }
  }
  return config
})

let refreshing: Promise<string | null> | null = null

/** The mounted staff-code prompt — `StaffCodeGate` registers it while the
 *  workspace is open; outside it (auth pages) there's nobody to ask, so a
 *  `staff_code` bounce just surfaces as the field error it is. */
let staffCodeAsker: ((message?: string) => Promise<string | null>) | null = null
export function setStaffCodeAsker(ask: typeof staffCodeAsker) {
  staffCodeAsker = ask
}

/** Ask the mounted prompt for a member's 6-digit staff code directly — a
 *  batch write takes it once upfront and stamps it on every call instead of
 *  letting each one bounce. Null without an asker or on a cancelled prompt. */
export function askStaffCode(message?: string): Promise<string | null> {
  return staffCodeAsker ? staffCodeAsker(message) : Promise.resolve(null)
}

/** The code a retry was just approved with, kept briefly — a burst of desk
 *  writes (a batch check out, a run of proceeds) reuses it on the next bounce
 *  instead of asking per call. Consumed on use: a stale code bounces once,
 *  drops out and the prompt returns; a corrected code re-seeds the burst. */
let staffCodeMemory: { code: string; at: number } | null = null
const STAFF_CODE_MEMORY_MS = 60_000

/** Inject `staff_code` into a request body for the approval retry — JSON
 *  strings and plain objects merge at the top level, arrays at the first
 *  element (matching the backend's `data[0]` read), FormData sets the key. */
function withStaffCode(data: unknown, code: string): unknown {
  if (data instanceof FormData) {
    data.set('staff_code', code)
    return data
  }
  let body: unknown = data
  if (typeof data === 'string') {
    if (!data) return JSON.stringify({ staff_code: code })
    try {
      body = JSON.parse(data)
    } catch {
      return data
    }
  }
  if (Array.isArray(body)) return JSON.stringify([{ ...(body[0] as object), staff_code: code }, ...body.slice(1)])
  if (body && typeof body === 'object') return JSON.stringify({ ...(body as object), staff_code: code })
  return JSON.stringify({ staff_code: code })
}

/** Fired on window when the session can't be recovered — AuthContext listens and logs out. */
export const SESSION_EXPIRED = 'haven:session-expired'

async function refreshAccess(): Promise<string | null> {
  const refresh = tokens.refresh
  if (!refresh) return null
  try {
    const { data } = await axios.post(`${api.defaults.baseURL}/auth/refresh/`, { refresh })
    tokens.save(data.access, data.refresh ?? refresh)
    return data.access as string
  } catch {
    tokens.clear()
    return null
  }
}

api.interceptors.response.use(
  async (res) => {
    /** A cache-served read never touched the wire — it mustn't mark online
     *  (nothing proved connectivity) or re-record itself. If the entry was
     *  stale enough to flag, kick the background refetch here. */
    if (res.config.__fromCache) {
      if (res.config.__revalidate) revalidateGet(tokenScope(), res.config.url ?? '', res.config.params)
      return res
    }
    markOnline()
    if (!res.config.method || res.config.method === 'get') {
      /** Write every successful read through to the offline cache — the
       *  fallback below then always has the freshest answer this device saw.
       *  Background revalidations record themselves (awaited, before the
       *  refresh event goes out). */
      if (!res.config.__probe && !res.config.__revalidating) {
        void recordGet(tokenScope(), res.config.url ?? '', res.config.params, res.data)
      }
    } else {
      /** Any successful write invalidates every cached GET — the caller's own
       *  changes always reflect on the next read, whatever the entry's TTL.
       *  The dirty stamp lands in the read cache too and is awaited, so a
       *  reload fired the moment this resolves can't serve pre-write data. */
      invalidateGetCache()
      await markDirty(tokenScope())
    }
    return res
  },
  async (error: AxiosError) => {
    const original = error.config as (typeof error.config & { _retry?: boolean; _staffCodeTries?: number }) | undefined
    if (original?.__probe) return Promise.reject(error)
    /** A response of any kind proves the link works — even a 4xx. */
    if (error.response) markOnline()
    /** Nothing came back — a dead link or an unreachable server, not a
     *  server answer. Reads serve their last good response from the offline
     *  cache; writes park in the outbox and replay when connectivity returns
     *  (auth writes never queue — logging in needs the server). */
    if (!error.response && original && !original.__replaying) {
      markOffline()
      if (!original.method || original.method === 'get') {
        const cached = await serveGet(tokenScope(), original.url ?? '', original.params)
        if (cached) {
          return { data: cached.data, status: 200, statusText: 'OK (cache)', headers: {}, config: original, fromCache: true }
        }
      } else if (!original.__noQueue && !original.url?.startsWith('/auth/')) {
        const queued = await enqueueWrite(original)
        if (queued) return Promise.reject(queued)
      }
      return Promise.reject(error)
    }
    /** A desk write bounced on `staff_code` — a shared front-desk account must
     *  approve with a named member's 6-digit code. Ask (up to three tries, so
     *  a mistyped code re-asks), inject it into the body and retry; a
     *  cancelled prompt surfaces the original error. */
    if (error.response?.status === 400 && original && (original._staffCodeTries ?? 0) < 3) {
      const data = error.response.data as Record<string, unknown> | undefined
      if (data && typeof data === 'object' && 'staff_code' in data && staffCodeAsker) {
        original._staffCodeTries = (original._staffCodeTries ?? 0) + 1
        const field = data.staff_code
        const remembered =
          staffCodeMemory && Date.now() - staffCodeMemory.at < STAFF_CODE_MEMORY_MS ? staffCodeMemory.code : null
        staffCodeMemory = null
        const code = remembered ?? (await staffCodeAsker(Array.isArray(field) ? String(field[0]) : String(field)))
        if (code) {
          original.data = withStaffCode(original.data, code)
          const retry = api(original)
          retry.then(
            () => {
              staffCodeMemory = { code, at: Date.now() }
            },
            () => {},
          )
          return retry
        }
      }
    }
    if (error.response?.status === 401 && original && !original.url?.includes('/auth/login')) {
      if (!original._retry) {
        original._retry = true
        refreshing ??= refreshAccess().finally(() => (refreshing = null))
        const access = await refreshing
        if (access) {
          original.headers.Authorization = `Bearer ${access}`
          return api(original)
        }
      }
      /** Refresh failed or a fresh token was still rejected — log the client out
       *  rather than surfacing "Authentication credentials were not provided." */
      if (!original.url?.includes('/auth/logout')) window.dispatchEvent(new Event(SESSION_EXPIRED))
    }
    return Promise.reject(error)
  },
)

export type FieldErrors = Record<string, string>

type SharedEntry = { p: Promise<unknown>; settled: boolean; at: number }
const sharedCaches = new Set<Map<string, SharedEntry>>()

/** Drops every cached shared GET — ran automatically on any successful write
 *  through `api`, and by hand where a control must guarantee a fresh pull. */
export function invalidateGetCache() {
  for (const m of sharedCaches) m.clear()
}

/**
 * De-dupes identical in-flight GETs — several widgets on a page often mount the
 * same list at once (e.g. stats + charts both fetch bookings). With `freshMs`
 * a settled result also answers repeat calls made inside that window — flipping
 * between report tabs reuses the pull instead of re-hitting the database for
 * every mount. Correctness: a result never outlives `freshMs` (each endpoint
 * picks a window under its own change cadence), errors are never cached, and
 * `invalidateGetCache` drops everything the moment a write lands through `api`.
 */
export function share<P = void, T = unknown>(load: (params: P) => Promise<T>, freshMs = 0): (params?: P) => Promise<T> {
  const entries = new Map<string, SharedEntry>()
  sharedCaches.add(entries)
  return (params?: P) => {
    const key = JSON.stringify(params ?? null)
    let e = entries.get(key)
    if (e?.settled && (freshMs <= 0 || Date.now() - e.at > freshMs)) {
      entries.delete(key)
      e = undefined
    }
    if (!e) {
      const p = load(params as P)
      e = { p, settled: false, at: 0 }
      p.then(
        () => {
          e!.settled = true
          e!.at = Date.now()
          if (freshMs <= 0) entries.delete(key)
        },
        () => entries.delete(key),
      )
      entries.set(key, e)
    }
    return e.p as Promise<T>
  }
}

/** Turns a DRF error response into a top-level message plus per-field messages. */
export function parseApiError(err: unknown): { message: string; fields: FieldErrors } {
  const fields: FieldErrors = {}
  /** A write parked in the outbox isn't a failure — it sends on reconnect. */
  if (isQueuedError(err)) return { message: err.message, fields }
  if (axios.isAxiosError(err)) {
    if (!err.response) {
      return navigator.onLine === false
        ? { message: "You're offline — this will work once you reconnect.", fields }
        : { message: 'Cannot reach the server. Check your connection and try again.', fields }
    }
    if (err.response.status === 429) return { message: 'Too many attempts. Please wait a minute and try again.', fields }
    const data = err.response.data as Record<string, unknown> | undefined
    let message = ''
    if (data && typeof data === 'object') {
      for (const [key, value] of Object.entries(data)) {
        const text = Array.isArray(value) ? String(value[0]) : String(value)
        if (key === 'detail' || key === 'non_field_errors') message = text
        else if (key !== 'code' || Array.isArray(value)) fields[key] = text
      }
    }
    return { message: message || (Object.keys(fields).length ? 'Please fix the highlighted fields.' : 'Something went wrong. Please try again.'), fields }
  }
  return { message: 'Something went wrong. Please try again.', fields }
}

/** Boots the outbox drain (online events, self-heal probe, boot replay).
 *  Injection — the queue replays through this instance, so importing it here
 *  directly would circle the module graph. */
initOffline(api)
