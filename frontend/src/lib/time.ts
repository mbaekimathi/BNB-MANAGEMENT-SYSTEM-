import { useEffect, useRef, useState } from 'react'

/** A repeating task that pauses on hidden tabs and catches up the moment the
 *  tab is visible again — background tabs were still firing every tick. */
export function usePoll(fn: () => void, ms: number, enabled = true) {
  const ref = useRef(fn)
  useEffect(() => { ref.current = fn })
  useEffect(() => {
    if (!enabled) return
    const fire = () => { if (document.visibilityState !== 'hidden') ref.current() }
    const t = setInterval(fire, ms)
    document.addEventListener('visibilitychange', fire)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', fire) }
  }, [ms, enabled])
}

export const fmtT = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** "2h 14m 33s" — the live worked-hours countdown since clock-in. */
export const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0
    ? `${h}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`
    : `${m}m ${String(sec).padStart(2, '0')}s`
}

/** Today's Date at "HH:MM[:SS]" — the branch's open/close boundary, or null. */
export const dayBound = (hhmm: string | null | undefined, now: Date) => {
  if (!hhmm) return null
  const [h, m] = hhmm.split(':').map(Number)
  if (!Number.isFinite(h)) return null
  const d = new Date(now)
  d.setHours(h, Number.isFinite(m) ? m : 0, 0, 0)
  return d
}

export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

export function greetingFor(date: Date) {
  const h = date.getHours()
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}
