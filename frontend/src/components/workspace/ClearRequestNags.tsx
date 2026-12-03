import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, CheckCircle2, Eraser, X } from 'lucide-react'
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
 *  the approve/decline decision. */
function ReqRow({ t, r, busy, onDecide }: {
  t: WorkspaceTheme
  r: ClientClearRequest
  busy: boolean
  onDecide: (r: ClientClearRequest, approve: boolean) => void
}) {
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
      <div className="mt-2 flex justify-end gap-2">
        <Button t={t} variant="ghost" className="h-8 px-2.5" disabled={busy} onClick={() => onDecide(r, false)}>
          Decline
        </Button>
        <Button t={t} variant="danger" className="h-8 px-2.5" busy={busy} onClick={() => onDecide(r, true)}>
          <Eraser className="size-3.5" /> Approve &amp; erase
        </Button>
      </div>
    </li>
  )
}

/** The manager's history-clear queue — the branch manager sees their house's
 *  requests, the admin sees them all. The desk files a request with a reason
 *  from the client portal; this popup surfaces each pending one for an
 *  approve/decline decision — approving erases the client's bookings and
 *  transactions and keeps only their details. Dismissing snoozes 30 minutes;
 *  it re-pops until every pending request is decided. */
export function ClearRequestNags({ t }: { t: WorkspaceTheme }) {
  const reqs = useApi(() => bnb.clientClearRequests({ status: 'pending' }))
  const now = useNow(30_000).getTime()
  const [snoozed, setSnoozed] = useState(0)
  const [busy, setBusy] = useState(0)
  const [flash, setFlash] = useState('')
  const [done, setDone] = useState<DoneRec[]>([])
  /** While set, the popup shows decided results instead of closing. */
  const [hold, setHold] = useState(false)
  const rang = useRef(false)

  // Stay fresh — requests filed at any branch land within half a minute.
  useEffect(() => {
    const id = setInterval(reqs.reload, 30_000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const pending = reqs.data ?? []
  const showing = hold || (pending.length > 0 && now >= snoozed)

  // When the pending list empties after a decision, hold open on the
  // results for a beat, then close.
  useEffect(() => {
    if (!hold && done.length && pending.length === 0) setHold(true)
  }, [hold, done, pending.length])

  useEffect(() => {
    if (!hold) return
    const id = setTimeout(() => { setHold(false); setDone([]) }, RESULT_MS)
    return () => clearTimeout(id)
  }, [hold])

  // Ring once each time the popup appears (re-pops included), never while hidden.
  useEffect(() => {
    if (showing && !rang.current) { rang.current = true; chime(2) }
    if (!showing) rang.current = false
  }, [showing])

  async function decide(r: ClientClearRequest, approve: boolean) {
    setBusy(r.id)
    setFlash('')
    try {
      const res = await bnb.decideClearRequest(r.id, approve ? 'approve' : 'decline')
      reqs.setData((l) => l?.filter((x) => x.id !== r.id) ?? null)
      setDone((d) => [...d, {
        id: r.id, name: r.name,
        text: approve
          ? `History cleared — ${res.deleted} ${res.deleted === 1 ? 'booking' : 'bookings'} erased; details kept`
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
  }

  return (
    <AnimatePresence>
      {showing && (
        <motion.div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <button type="button" aria-label="Remind me in 30 minutes" onClick={dismiss} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
          <motion.div
            role="dialog" aria-modal="true" aria-label="Client history clear requests"
            initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 340, damping: 30 }}
            className={`relative my-auto flex w-full max-w-lg flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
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
              {pending.map((r) => (
                <ReqRow key={r.id} t={t} r={r} busy={busy !== 0} onDecide={(x, ok) => void decide(x, ok)} />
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
                    <p className={`text-[11px] ${t.muted}`}>All decided — closing…</p>
                    <Button t={t} onClick={dismiss}>Done</Button>
                  </>
                ) : (
                  <Button t={t} variant="ghost" onClick={dismiss} disabled={busy !== 0}>Remind me in 30 min</Button>
                )}
              </div>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
