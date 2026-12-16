import type { AxiosError, AxiosInstance } from 'axios'
// Circular with api.ts (it calls enqueueWrite from its error interceptor) —
// safe: this binding is only invoked at drain time, long after both modules
// finish evaluating.
import { invalidateGetCache, tokenScope } from '../api'
import { OFFLINE_SYNCED, markOnline, offlineState, setOfflineState } from './status'
import { OUTBOX_STORE, idb } from './store'

/** The write outbox — mutations that die on the network layer park here and
 *  replay in order when connectivity returns. FIFO matters: a check-in
 *  replayed before the payment that followed it keeps the desk's register
 *  faithful to what happened at the counter.
 *
 *  Entries the server *rejects* on replay (a validation error, a staff_code
 *  bounce, a booking state that moved on) aren't lost or looped — they flip
 *  to `failed` and sit in the banner's review list for a retry or discard.
 *
 *  FormData bodies (photo uploads, ticket attachments) survive the round
 *  trip: files structured-clone into IndexedDB whole. */

export interface OutboxEntry {
  /** IDB autoincrement — set once stored. */
  id?: number
  method: 'post' | 'put' | 'patch' | 'delete'
  url: string
  params: unknown
  /** JSON body, or a `{ __form: [key, value][] }` snapshot of a FormData. */
  data: unknown
  /** The token's user id at enqueue time — an entry only replays while that
   *  same account is signed in, so one employee's parked work can't file
   *  under a colleague's session on a shared device. Optional: entries queued
   *  before scopes existed carry none and drain under whoever is signed in. */
  scope?: string
  /** Short human description for the review list ("Check-in", "Expense"). */
  label: string
  at: number
  tries: number
  /** Server rejected the replay — waits for a manual retry or discard. */
  failed: boolean
  /** Last rejection message the server sent back. */
  error: string
}

const MAX_QUEUE = 200

/** The error a queued write rejects its caller with — `parseApiError` renders
 *  it as "saved, sends later" instead of a failure. */
export class QueuedError extends Error {
  readonly queuedForSync = true as const
  readonly entry: OutboxEntry
  constructor(entry: OutboxEntry) {
    super('Saved offline — will send when you are back online.')
    this.name = 'QueuedError'
    this.entry = entry
  }
}

export const isQueuedError = (e: unknown): e is QueuedError =>
  e instanceof QueuedError || (typeof e === 'object' && e !== null && (e as QueuedError).queuedForSync === true)

/** url → wording for the review list — specific routes read better than a
 *  bare `POST /bnb/bookings/4/checkin/`. */
const LABELS: [RegExp, string][] = [
  [/\/checkin\//, 'Check-in'],
  [/\/checkout\//, 'Check-out'],
  [/\/recheckin\//, 'Return to stay'],
  [/\/pay\//, 'Payment'],
  [/\/edit-payment\//, 'Payment correction'],
  [/\/void-payment\//, 'Payment void'],
  [/\/proceed\//, 'Stay extension'],
  [/\/cancel\//, 'Cancellation'],
  [/\/change-room\//, 'Room change'],
  [/\/convert\//, 'Day-rest conversion'],
  [/\/add-package\//, 'Package sale'],
  [/\/remove-package\//, 'Package removal'],
  [/\/redeem-credit\//, 'Credit redemption'],
  [/\/drawings\//, 'Till drawing'],
  [/\/tills\/open\//, 'Day start'],
  [/\/tills\/\d+\/close\//, 'Day end'],
  [/kiosk-receipts\//, 'Kiosk sale'],
  [/kiosk-purchases\//, 'Kiosk stock-in'],
  [/kiosk-movements\//, 'Stock adjustment'],
  [/expenses\//, 'Expense'],
  [/stock-purchases\//, 'Stock purchase'],
  [/bookings\//, 'Booking'],
  [/my-attendance\//, 'Clock in/out'],
  [/leave\//, 'Leave record'],
  [/payroll\//, 'Payroll'],
  [/task-assignments\//, 'Task'],
  [/employees\//, 'Employee record'],
]
const describe = (method: string, url: string) =>
  LABELS.find(([re]) => re.test(url))?.[1] ?? `${method.toUpperCase()} ${url}`

/** Bodies IDB can store whole — FormData serializes its entries (Files clone),
 *  JSON strings parse back to objects so replay sends the same payload. */
function serializeData(data: unknown): unknown {
  if (data instanceof FormData) {
    return { __form: [...data.entries()].map(([k, v]) => [k, v]) }
  }
  if (typeof data === 'string') {
    try {
      return JSON.parse(data)
    } catch {
      return data
    }
  }
  return data ?? null
}

function reviveData(data: unknown): unknown {
  if (data && typeof data === 'object' && '__form' in data) {
    const form = new FormData()
    for (const [k, v] of (data as { __form: [string, unknown][] }).__form) form.append(k, v as string | Blob)
    return form
  }
  return data
}

async function refreshCounts() {
  const all = (await idb.all<OutboxEntry>(OUTBOX_STORE)) ?? []
  setOfflineState({
    pending: all.filter((e) => !e.failed).length,
    failed: all.filter((e) => e.failed).length,
  })
}

/** Park a request that never got a response. The caller gets a QueuedError —
 *  parseApiError words it as "saved, sends later". Returns null when the
 *  outbox is full — the original error then surfaces so the UI never claims
 *  to have saved something it didn't. */
export async function enqueueWrite(config: {
  method?: string
  url?: string
  params?: unknown
  data?: unknown
}): Promise<QueuedError | null> {
  const method = (config.method ?? 'post').toLowerCase() as OutboxEntry['method']
  const entry: OutboxEntry = {
    method,
    url: config.url ?? '',
    params: config.params ?? null,
    data: serializeData(config.data),
    scope: tokenScope(),
    label: describe(method, config.url ?? ''),
    at: Date.now(),
    tries: 0,
    failed: false,
    error: '',
  }
  const count = (await idb.count(OUTBOX_STORE)) ?? 0
  if (count >= MAX_QUEUE) return null
  entry.id = (await idb.put(OUTBOX_STORE, entry)) as number | undefined
  await refreshCounts()
  return new QueuedError(entry)
}

/** Best-effort wording from a DRF error body — detail first, else the first
 *  field message, else a generic "rejected". */
function serverMessage(err: AxiosError): string {
  const data = err.response?.data
  if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      if (k === 'detail' || k === 'non_field_errors') return Array.isArray(v) ? String(v[0]) : String(v)
    }
    for (const v of Object.values(data as Record<string, unknown>)) {
      return Array.isArray(v) ? String(v[0]) : String(v)
    }
  }
  return `The server rejected it (${err.response?.status ?? 'no response'}).`
}

let axiosRef: AxiosInstance | null = null
let draining = false

/** Replay the outbox oldest-first. Stops at the first network failure (still
 *  offline or the server's still down); server rejections mark the entry
 *  failed and move on — one bad record can't jam the line behind it. */
export async function drainQueue() {
  if (!axiosRef || draining) return
  const scope = tokenScope()
  const all = ((await idb.all<OutboxEntry>(OUTBOX_STORE)) ?? [])
    /** Only the signed-in identity's entries replay — a different employee's
     *  parked writes wait for their own session on this device. Entries from
     *  before scopes existed (no field) drain under whoever's here. */
    .filter((e) => !e.failed && (e.scope === undefined || e.scope === scope))
    .sort((a, b) => a.at - b.at || (a.id ?? 0) - (b.id ?? 0))
  if (!all.length) return
  draining = true
  setOfflineState({ syncing: true })
  let synced = false
  try {
    for (const entry of all) {
      try {
        await axiosRef.request({
          method: entry.method,
          url: entry.url,
          params: entry.params,
          data: reviveData(entry.data),
          /** Replay marker — the interceptor mustn't re-queue this on another
           *  network failure, and the GET cache never applies to writes. */
          __replaying: true,
        })
        await idb.del(OUTBOX_STORE, entry.id!)
        synced = true
      } catch (e) {
        const err = e as AxiosError
        if (!err.response) {
          /** The network died again mid-drain — keep this and everything
           *  after it parked for the next window. */
          entry.tries += 1
          await idb.put(OUTBOX_STORE, entry)
          break
        }
        /** A real server answer — the record itself is the problem. Park it
         *  as failed with the reason; it stays visible until reviewed. */
        entry.tries += 1
        entry.failed = true
        entry.error = serverMessage(err)
        await idb.put(OUTBOX_STORE, entry)
      }
    }
  } finally {
    draining = false
    await refreshCounts()
    setOfflineState({ syncing: false })
  }
  if (synced) {
    /** Queued writes changed server state — the reads pages are showing came
     *  from cache while offline. Invalidate and tell mounted views to pull. */
    invalidateGetCache()
    setOfflineState({ lastSyncAt: Date.now() })
    window.dispatchEvent(new Event(OFFLINE_SYNCED))
  }
}

/** Manual retry for a rejected entry — clears the flag and drains again so a
 *  fixed record (or a fresh staff_code prompt) gets through. */
export async function retryEntry(id: number) {
  const entry = await idb.get<OutboxEntry>(OUTBOX_STORE, id)
  if (!entry) return
  entry.failed = false
  entry.error = ''
  await idb.put(OUTBOX_STORE, entry)
  await refreshCounts()
  void drainQueue()
}

/** Give up on an entry — the desk decided the record isn't worth sending. */
export async function discardEntry(id: number) {
  await idb.del(OUTBOX_STORE, id)
  await refreshCounts()
}

/** The failed list for the banner's review popover. */
export const listOutbox = () => idb.all<OutboxEntry>(OUTBOX_STORE).then((a) => a ?? [])

/** Connectivity probe — a cheap unauthenticated GET. Runs while the app
 *  thinks it's offline: when it lands, the link is back and the outbox can
 *  drain. `/auth/roles/` is AllowAny, so it works signed in or out. */
async function probe() {
  try {
    await axiosRef!.get('/auth/roles/', {
      timeout: 4000,
      /** Probe flag — skips the offline cache path; a probe must hit the wire. */
      __probe: true,
    })
    markOnline()
    void drainQueue()
  } catch {
    /* still unreachable — next tick retries */
  }
}

let started = false

/** Wires the queue to the app's axios instance and browser events. Called
 *  once from lib/api.ts at module load. The work defers to a microtask —
 *  api.ts and this module import each other, so this can fire while this
 *  module's `let` bindings are still evaluating (TDZ) depending on which
 *  module loads first; a microtask always lands after both finish. */
export function initOffline(instance: AxiosInstance) {
  queueMicrotask(() => {
    axiosRef = instance
    if (started) return
    started = true
    start()
  })
}

function start() {
  window.addEventListener('online', () => {
    markOnline()
    void drainQueue()
  })
  window.addEventListener('offline', () => setOfflineState({ online: false }))
  /** Server outage doesn't fire the browser's events — a periodic probe is
   *  the self-heal that flips us back when responses start landing again.
   *  Only runs while degraded or with a non-empty outbox; a healthy app pays
   *  nothing. */
  setInterval(() => {
    if (!axiosRef || navigator.onLine === false) return
    const s = offlineState()
    if (s.online && !s.pending) return
    void probe()
  }, 30_000)
  /** Boot: entries queued by a previous session drain as soon as we load. */
  void refreshCounts()
  void drainQueue()
}
