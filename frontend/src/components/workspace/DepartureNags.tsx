import { AnimatePresence, motion } from 'framer-motion'
import { AlarmClock, ArrowUpRight, CalendarDays, LogOut, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { Button } from '../hr/ui'
import type { Employee } from '../../lib/api'
import { bnb, type Booking } from '../../lib/bnb'
import { useApi } from '../../lib/hr'
import { chime } from '../../lib/notifications'
import { homePath } from '../../lib/roles'
import { useNow, usePoll } from '../../lib/time'
import type { WorkspaceTheme } from '../../lib/workspaces'

/** The grace hour after a stay's checkout deadline — the desk gets this long
 *  to settle a departure before the nag popup points at the boards. */
const GRACE_MS = 60 * 60_000
/** How often a dismissed nag comes back — until every overdue stay is settled. */
const RENAG_MS = 30 * 60_000

/** A stay that can keep its guest in house — a day rest runs on hours with
 *  no nightly boundary to reach, and a roomless booking has nothing to
 *  bill the nights against. */
const canProceed = (b: Booking) => b.kind !== 'day_rest' && b.room != null

const overdueFor = (end: string, now: number) => {
  const ms = now - new Date(end).getTime()
  const h = Math.floor(ms / 3_600_000)
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h overdue` : h >= 1 ? `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m overdue` : `${Math.floor(ms / 60_000)} min overdue`
}

/** A board shortcut in the nag — the count of overdue guests it handles,
 *  linking into the board itself. */
function BoardCard({ t, to, icon: Icon, count, label, hint, onOpen }: {
  t: WorkspaceTheme
  to: string
  icon: typeof LogOut
  count: number
  label: string
  hint: string
  onOpen: () => void
}) {
  return (
    <Link
      to={to} onClick={onOpen}
      className={`group flex items-center gap-3.5 px-4 py-3.5 ring-1 ring-slate-900/10 transition hover:ring-2 dark:ring-white/10 ${t.radius} ${t.ring} bg-slate-950/[0.02] dark:bg-white/[0.03]`}
    >
      <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
        <Icon className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="text-2xl font-bold tabular-nums">{count}</span>
          <span className={`text-xs font-semibold ${t.muted}`}>{label}</span>
        </span>
        <span className={`mt-0.5 block truncate text-[11px] ${t.muted}`}>{hint}</span>
      </span>
      <ArrowUpRight className="size-4 shrink-0 opacity-40 transition group-hover:translate-x-0.5 group-hover:opacity-100" />
    </Link>
  )
}

/** The nag popup — how many overdue guests head to each board, with a link
 *  into it. Closing it only snoozes for `RENAG_MS`; it comes back until the
 *  list is clear. */
function NagDialog({ t, now, list, checkoutCount, proceedCount, checkoutsTo, proceedsTo, onSnooze, onOpen }: {
  t: WorkspaceTheme
  now: number
  list: Booking[]
  checkoutCount: number
  proceedCount: number
  checkoutsTo: string
  proceedsTo: string
  onSnooze: () => void
  onOpen: () => void
}) {
  const oldest = list.reduce((a, b) => (b.end < a.end ? b : a))
  return createPortal(
    <motion.div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto p-3 sm:p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <button type="button" aria-label="Remind me in 30 minutes" onClick={onSnooze} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true"
        aria-label="Guests past checkout — check out or proceed"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-lg flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-4 py-3.5 sm:px-5 sm:py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <AlarmClock className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`text-base ${t.heading}`}>Past checkout</h3>
              <p className={`text-xs ${t.muted}`}>
                {list.length} {list.length === 1 ? 'guest is' : 'guests are'} past checkout — oldest {overdueFor(oldest.end, now)}.
              </p>
            </div>
          </div>
          <button type="button" onClick={onSnooze} aria-label="Remind me in 30 minutes" title="Remind me in 30 minutes" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-2 sm:px-5">
          <BoardCard
            t={t} to={checkoutsTo} icon={LogOut} count={checkoutCount}
            label="to check out" hint="Who left — settle and free the rooms"
            onOpen={onOpen}
          />
          <BoardCard
            t={t} to={proceedsTo} icon={CalendarDays} count={proceedCount}
            label="to proceed" hint="Staying on — roll to the next day"
            onOpen={onOpen}
          />
        </div>

        <footer className="border-t border-slate-900/10 px-4 py-4 sm:px-5 dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onSnooze}>Remind me in 30 min</Button>
        </footer>
      </motion.div>
    </motion.div>,
    document.body,
  )
}

/** The desk's overdue-departure nag. Once a stay runs an hour past checkout
 *  without leaving, one popup counts how many guests head to the check-out
 *  board — suggested by a stay with nothing left to roll on — and how many
 *  to the proceed board — the held advance still covers their nights. Each
 *  count links into its board, where the desk ticks the guests off. A link
 *  or a dismissal snoozes the nag 30 minutes; it re-pops until the overdue
 *  list is empty. */
/** The occupied-bookings feed — the workspace shell already polls it for the
 *  checkout notices, so it's handed in instead of fetched twice. */
type BookingFeed = ReturnType<typeof useApi<Booking[]>>

export function DepartureNags({ t, me, feed }: { t: WorkspaceTheme; me: Employee; feed?: BookingFeed }) {
  const own = useApi(() => (feed ? Promise.resolve<Booking[]>([]) : bnb.bookings({ status: 'occupied' })), [!!feed])
  const bookings = feed ?? own
  const now = useNow(30_000).getTime()
  const [snoozed, setSnoozed] = useState(0)
  const rang = useRef(false)

  // Stay fresh — departures and check-ins elsewhere land within a minute. A
  // shared feed is already polled by the shell.
  usePoll(bookings.reload, 60_000, !feed)

  /** Every occupied stay past the grace hour. A stay checked out or rolled
   *  on elsewhere since the fetch drops off once the feed resyncs. */
  const overdue = useMemo(
    () => (bookings.data ?? []).filter(
      (b) => b.status === 'occupied' && new Date(b.end).getTime() + GRACE_MS <= now
    ),
    [bookings.data, now]
  )

  /** The suggested split — a stay whose held advance still covers nights is
   *  expected to proceed; the rest are expected to leave. */
  const proceedCount = overdue.filter((b) => canProceed(b) && b.proceed_nights > 0).length
  const checkoutCount = overdue.length - proceedCount

  const showing = overdue.length > 0 && now >= snoozed

  // Ring once each time the nag pops (re-pops included), never while hidden.
  useEffect(() => {
    if (showing && !rang.current) { rang.current = true; chime(2) }
    if (!showing) rang.current = false
  }, [showing])

  const base = homePath(me)
  const snooze = () => setSnoozed(Date.now() + RENAG_MS)

  return (
    <AnimatePresence>
      {showing && (
        <NagDialog
          t={t} now={now} list={overdue}
          checkoutCount={checkoutCount} proceedCount={proceedCount}
          checkoutsTo={`${base}/guests-in-house/check-out`}
          proceedsTo={`${base}/guests-in-house/proceed`}
          onSnooze={snooze} onOpen={snooze}
        />
      )}
    </AnimatePresence>
  )
}
