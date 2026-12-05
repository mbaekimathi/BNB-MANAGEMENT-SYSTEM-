import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, Bell, CheckCircle2, Eraser, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button, Pill } from '../hr/ui'
import { parseApiError } from '../../lib/api'
import { bnb, type ClientClearRequest } from '../../lib/bnb'
import { formatDate, useApi } from '../../lib/hr'
import { chime, fmtTime } from '../../lib/notifications'
import { useNow } from '../../lib/time'
import type { WorkspaceTheme } from '../../lib/workspaces'

/** How often a dismissed popup comes back — until every request is decided. */
const RENAG_MS = 30 * 60_000
/** How long decided results stay up before the popup closes itself. */
const RESULT_MS = 4_000

/** A decided request — the row stays listed with what happened so the admin
 *  sees the outcome before the popup closes. */
type DoneRec = { id: number; name: string; text: string }

/** One pending request — the client, their branch, the desk's reason, and
 *  the approve/decline decision. The admin additionally checks which of the
 *  houses still holding the client's bookings the wipe should run at; a
 *  branch manager's approval only ever covers the requesting house. */
function ReqRow({ t, r, busy, admin, onDecide }: {
  t: WorkspaceTheme
  r: ClientClearRequest
  busy: boolean
  admin: boolean
  onDecide: (r: ClientClearRequest, approve: boolean, branches?: string[]) => void
}) {
  /** Branches the wipe runs at — all of the client's houses start checked. */
  const [checked, setChecked] = useState<Set<string>>(
    () => new Set((r.stay_branches ?? []).map((b) => b.name)),
  )
  const toggle = (name: string) => setChecked((s) => {
    const next = new Set(s)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    return next
  })
  return (
    <li className="px-1 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{r.name}</p>
          <p className={`truncate text-[11px] font-medium ${t.muted}`}>
            {r.branch_name} · asked {formatDate(r.created_at)} {fmtTime(r.created_at)}{r.requested_by_name ? ` by ${r.requested_by_name}` : ''}
          </p>
        </div>
        <Pill tone="amber">Pending</Pill>
      </div>
      <p className={`mt-1.5 rounded-lg px-2.5 py-2 text-xs italic ${t.chip}`}>“{r.reason}”</p>
      {admin && (r.stay_branches?.length ?? 0) > 0 && (
        <fieldset className="mt-2">
          <legend className={`mb-1 text-[11px] font-semibold ${t.muted}`}>Branches to wipe</legend>
          <ul className={`divide-y divide-slate-900/10 dark:divide-white/10 ${t.chip}`}>
            {r.stay_branches.map((b) => (
              <li key={b.id}>
                <label className="flex cursor-pointer items-center gap-2.5 px-2.5 py-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={checked.has(b.name)}
                    onChange={() => toggle(b.name)}
                    disabled={busy}
                    className="size-3.5 shrink-0 accent-sky-600"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{b.name}</span>
                  <span className={`shrink-0 text-[10px] ${t.muted}`}>
                    {b.bookings} {b.bookings === 1 ? 'booking' : 'bookings'}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <div className="mt-2 flex justify-end gap-2">
        <Button t={t} variant="ghost" className="h-8 px-2.5" disabled={busy} onClick={() => onDecide(r, false)}>
          Decline
        </Button>
        <Button
          t={t} variant="danger" className="h-8 px-2.5" busy={busy}
          disabled={busy || (admin && checked.size === 0)}
          onClick={() => onDecide(r, true, admin ? [...checked] : undefined)}
        >
          <Eraser className="size-3.5" /> Approve &amp; erase
        </Button>
      </div>
    </li>
  )
}

/** The manager's history-clear queue — the branch manager sees their house's
 *  requests, the admin sees them all. The desk files a request with a reason
 *  from the client portal; the header bell badges the pending count and a new
 *  request pops the queue open for an approve/decline decision — approving
 *  erases the client's bookings and transactions and keeps only their
 *  details. Dismissing snoozes the pop-up 30 minutes (the bell still badges
 *  and reopens it on tap); it re-pops until every request is decided. */
export function ClearRequestNags({ t, admin }: { t: WorkspaceTheme; admin: boolean }) {
  const reqs = useApi(() => bnb.clientClearRequests({ status: 'pending' }))
  const now = useNow(30_000).getTime()
  const [snoozed, setSnoozed] = useState(0)
  const [busy, setBusy] = useState(0)
  const [flash, setFlash] = useState('')
  const [done, setDone] = useState<DoneRec[]>([])
  /** While set, the popup shows decided results instead of closing. */
  const [hold, setHold] = useState(false)
  /** The bell was tapped — the popup stays open past a snooze. */
  const [opened, setOpened] = useState(false)
  const rang = useRef(false)

  // Stay fresh — requests filed at any branch land within half a minute.
  useEffect(() => {
    const id = setInterval(reqs.reload, 30_000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const pending = reqs.data ?? []
  const showing = hold || opened || (pending.length > 0 && now >= snoozed)

  // When the pending list empties after a decision, hold open on the
  // results for a beat, then close.
  useEffect(() => {
    if (!hold && done.length && pending.length === 0) setHold(true)
  }, [hold, done, pending.length])

  useEffect(() => {
    if (!hold) return
    const id = setTimeout(() => { setHold(false); setDone([]); setOpened(false) }, RESULT_MS)
    return () => clearTimeout(id)
  }, [hold])

  // Ring once each time the popup appears (re-pops included), never while hidden.
  useEffect(() => {
    if (showing && !rang.current) { rang.current = true; chime(2) }
    if (!showing) rang.current = false
  }, [showing])

  /** Wraps the bell and the floating card — a tap outside either dismisses. */
  const boxRef = useRef<HTMLDivElement>(null)

  // Floating, not modal — the page stays live behind the card, so clicking
  // anywhere off it (or Escape) takes the place of the old backdrop tap.
  useEffect(() => {
    if (!showing) return
    const onDown = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) dismiss()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && dismiss()
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showing, hold])

  async function decide(r: ClientClearRequest, approve: boolean, branches?: string[]) {
    setBusy(r.id)
    setFlash('')
    try {
      const res = await bnb.decideClearRequest(r.id, approve ? 'approve' : 'decline', branches)
      reqs.setData((l) => l?.filter((x) => x.id !== r.id) ?? null)
      const wiped = res.request.cleared_branches ?? []
      setDone((d) => [...d, {
        id: r.id, name: r.name,
        text: approve
          ? `History cleared${wiped.length > 1 ? ` at ${wiped.join(' · ')}` : ''} — ${res.deleted} ${res.deleted === 1 ? 'booking' : 'bookings'} erased; details kept`
          : 'Declined — the client keeps their history',
      }])
    } catch (err) {
      setFlash(`${r.name}: ${parseApiError(err).message}`)
      // A refusal usually means the request was already decided — resync so
      // it drops instead of nagging again.
      reqs.reload()
    } finally {
      setBusy(0)
    }
  }

  /** Hide the popup — a results hold or a 30-minute snooze for pending rows. */
  function dismiss() {
    if (!hold) setSnoozed(Date.now() + RENAG_MS)
    setHold(false)
    setDone([])
    setOpened(false)
  }

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => setOpened(true)}
        aria-label={pending.length ? `${pending.length} client reset request${pending.length === 1 ? '' : 's'} pending` : 'Client reset requests'}
        title="Client reset requests"
        className={`relative grid size-10 shrink-0 place-items-center rounded-xl transition ${t.iconButton}`}
      >
        <motion.span
          key={pending.length}
          animate={pending.length ? { rotate: [0, -14, 12, -8, 6, 0] } : { rotate: 0 }}
          transition={{ duration: 0.6 }}
          className="grid place-items-center"
        >
          <Bell className="size-5" />
        </motion.span>
        <AnimatePresence>
          {pending.length > 0 && (
            <motion.span
              key={pending.length}
              initial={{ scale: 0.4, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.4, opacity: 0 }}
              className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white shadow"
            >
              {pending.length > 99 ? '99+' : pending.length}
            </motion.span>
          )}
        </AnimatePresence>
      </button>
      <AnimatePresence>
      {showing && (
        <motion.div
          role="dialog" aria-label="Client history clear requests"
          initial={{ opacity: 0, y: -10, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.97 }}
          transition={{ type: 'spring', stiffness: 380, damping: 32 }}
          className={`fixed right-4 top-[4.5rem] z-[80] flex max-h-[calc(100dvh-5.5rem)] w-[calc(100vw-2rem)] max-w-md flex-col overflow-hidden shadow-2xl shadow-black/25 ring-1 ring-black/10 dark:shadow-black/60 dark:ring-white/10 sm:right-6 ${t.radius} ${t.root}`}
        >
          <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
            <div className="flex min-w-0 items-center gap-3">
              <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
                <Eraser className="size-5" />
              </span>
              <div className="min-w-0">
                <h3 className={`text-base ${t.heading}`}>Clear history requests</h3>
                <p className={`text-xs ${t.muted}`}>
                  Approving erases the client's stays and transactions — only their details remain.
                </p>
              </div>
            </div>
            <button type="button" onClick={dismiss} aria-label="Remind me in 30 minutes" title="Remind me in 30 minutes" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
              <X className="size-4" />
            </button>
          </header>

          <ul className="max-h-80 divide-y divide-slate-900/10 overflow-y-auto px-5 py-1 dark:divide-white/10">
            {!pending.length && !done.length && (
              <li className={`px-1 py-6 text-center text-xs ${t.muted}`}>No reset requests waiting.</li>
            )}
            {pending.map((r) => (
              <ReqRow key={r.id} t={t} r={r} busy={busy !== 0} admin={admin} onDecide={(x, ok, branches) => void decide(x, ok, branches)} />
            ))}
            {done.map((d) => (
              <li key={`done-${d.id}`} className="flex items-center gap-x-3 px-1 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{d.name}</p>
                  <p className="truncate text-[11px] font-medium text-emerald-600 dark:text-emerald-400">{d.text}</p>
                </div>
                <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
              </li>
            ))}
          </ul>

          <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 dark:border-white/10">
            {flash && (
              <p className={`flex items-center gap-2 px-3 py-2 text-xs font-semibold text-rose-600 ring-1 ring-rose-500/50 dark:text-rose-400 ${t.radius} bg-rose-500/10`}>
                <AlertTriangle className="size-3.5 shrink-0 animate-pulse" />
                <span className="min-w-0">{flash}</span>
              </p>
            )}
            <div className="flex items-center justify-between gap-2">
              {pending.length === 0 ? (
                <>
                  <p className={`text-[11px] ${t.muted}`}>{done.length ? 'All decided — closing…' : 'Nothing to decide right now.'}</p>
                  <Button t={t} onClick={dismiss}>Done</Button>
                </>
              ) : (
                <Button t={t} variant="ghost" onClick={dismiss} disabled={busy !== 0}>Remind me in 30 min</Button>
              )}
            </div>
          </footer>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  )
}
