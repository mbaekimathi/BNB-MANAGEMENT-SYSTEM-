import { useSyncExternalStore } from 'react'

/** Live view of the app's connectivity and sync state — what the offline
 *  banner and queue render from. `online` is our own observed state, not just
 *  `navigator.onLine`: a dead server counts as offline the same as no Wi-Fi,
 *  because a network-level request failure flips it until a response lands. */
export interface OfflineState {
  /** A request recently reached the server (or the browser reports a link). */
  online: boolean
  /** Writes parked in the outbox, still waiting to send. */
  pending: number
  /** Writes the server rejected on replay — they wait for a retry or discard. */
  failed: number
  /** A drain pass is currently replaying the outbox. */
  syncing: boolean
  /** Last time a drain emptied the outbox (ms epoch), null if never. */
  lastSyncAt: number | null
}

/** Fired on window when mounted views should pull fresh data: after a drain
 *  empties the outbox, and again the moment connectivity is restored (server
 *  state may have moved on while the desk was offline, even with nothing
 *  queued). `useApi` hooks refetch so pages drop the stale reads they were
 *  showing offline. */
export const OFFLINE_SYNCED = 'haven:offline-synced'

/** Fired on window after a background revalidate stored a fresher read —
 *  `useApi` hooks silently re-run so the page swaps in the new data without
 *  a loading flash. */
export const API_REFRESHED = 'haven:api-refreshed'

let state: OfflineState = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  pending: 0,
  failed: 0,
  syncing: false,
  lastSyncAt: null,
}
const listeners = new Set<() => void>()

const get = () => state
/** Non-reactive read for the queue's timers — components use the hook. */
export const offlineState = get
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function setOfflineState(patch: Partial<OfflineState>) {
  const next = { ...state, ...patch }
  if (Object.keys(patch).every((k) => next[k as keyof OfflineState] === state[k as keyof OfflineState])) return
  state = next
  listeners.forEach((l) => l())
}

/** Any server response proves connectivity — flips the banner off and wakes
 *  the drain if the outbox was parked by an earlier outage. On the
 *  offline→online transition it also pings mounted views: data they read
 *  from cache while offline needs a fresh pull even when the outbox was
 *  empty. */
export const markOnline = () => {
  const restored = !state.online
  setOfflineState({ online: true })
  if (restored && typeof window !== 'undefined') window.dispatchEvent(new Event(OFFLINE_SYNCED))
}
/** A request died at the network layer — no response ever arrived. */
export const markOffline = () => setOfflineState({ online: false })

/** Live connection/sync state for components — re-renders on every change. */
export function useOfflineStatus(): OfflineState {
  return useSyncExternalStore(subscribe, get)
}
