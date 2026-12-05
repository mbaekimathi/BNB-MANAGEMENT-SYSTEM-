import { AnimatePresence, motion } from 'framer-motion'
import { AlarmClock, ArrowLeftRight, ArrowUpRight, BedDouble, BellOff, BellRing, CheckCheck, Clock, LogOut, Phone } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Empty, Flash, LinkButton, PageHeader, Panel, Pill } from '../components/hr/ui'
import { parseApiError, type Employee } from '../lib/api'
import { bnb, checkoutRelease, clientKey, enabledMethods, PAYMENT_METHODS, useBranchProfile, validMethod, type Booking, type CheckoutRequest, type CreditTransfer, type PaymentMethod } from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import { departCountdown, fmtTime, markAllNoticesRead, sameDay, useDeskNotices, type DeskNotice } from '../lib/notifications'
import { clientPath } from '../lib/roles'
import { useNow } from '../lib/time'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

/** When a notice fired — a clock time today, date + time for older ones. */
const fmtFiredAt = (firedAt: number, now: number) => {
  const iso = new Date(firedAt).toISOString()
  return sameDay(iso, now)
    ? fmtTime(iso)
    : `${new Date(firedAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${fmtTime(iso)}`
}

/** One compact notice card — a single line: icon, guest, room, type, time,
 *  then the check-out / portal actions. Live rows join the booking for the
 *  countdown; once the guest leaves the row settles into a resolved state. */
function NoticeRow({ t, me, notice: n, live, now, wasUnread, i, busy, onCheckOut }: {
  t: WorkspaceTheme
  me: Employee
  notice: DeskNotice
  live: Map<number, Booking>
  now: number
  wasUnread: boolean
  i: number
  busy: boolean
  onCheckOut: (b: Booking, body: CheckoutRequest) => void
}) {
  const [settle, setSettle] = useState<'keep' | 'refund'>('keep')
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash')
  /** Refund channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker and can't be handed out through it. */
  const profile = useBranchProfile().data
  const refundMethods = useMemo(() => enabledMethods(profile, PAYMENT_METHODS), [profile])
  const refundPick = validMethod(refundMethods, refundMethod) as PaymentMethod
  const b = live.get(n.bookingId)
  const held = b ? checkoutRelease(b, now) : 0
  const end = b?.end ?? n.end
  const ms = new Date(end).getTime() - now
  const overdue = !!b && ms <= 0
  const mins = Math.max(0, Math.ceil(ms / 60_000))
  const left = b ? departCountdown(end, now) : null
  const portal = `${clientPath(me.role)}/${encodeURIComponent(b ? clientKey(b) : n.client)}`

  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: -12 }}
      transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 ${t.radius} ${t.chip}`}
    >
      <span
        className={`grid size-8 shrink-0 place-items-center rounded-lg ${
          b
            ? overdue
              ? 'bg-rose-500/12 text-rose-600 dark:text-rose-300'
              : 'bg-amber-500/12 text-amber-600 dark:text-amber-300'
            : 'bg-slate-500/12 text-slate-600 dark:text-slate-300'
        }`}
      >
        {b ? (overdue ? <AlarmClock className="size-4" /> : <BellRing className="size-4" />) : <CheckCheck className="size-4" />}
      </span>

      <Link to={portal} title={`Open ${n.guest}'s portal`} className="group min-w-0 flex-1 basis-48">
        <p className="truncate text-sm font-semibold group-hover:underline">
          {n.guest}
          {n.phone && (
            <span className={`ml-2 text-xs font-normal ${t.muted}`}>
              <Phone className="mr-0.5 inline size-3" />{n.phone}
            </span>
          )}
        </p>
        <p className={`truncate text-[11px] ${b ? (overdue ? 'text-rose-500' : 'text-amber-600 dark:text-amber-300') : t.muted}`}>
          {b
            ? overdue
              ? `Was due at ${fmtTime(end)} — please check the guest out`
              : `Checks out in ${mins} min — due ${fmtTime(end)}`
            : 'No longer in house'}
        </p>
      </Link>

      <span className={`flex w-28 shrink-0 items-center gap-1 truncate text-xs font-medium`}>
        <BedDouble className="size-3.5 shrink-0" />{b?.room_name ?? n.room}
      </span>

      <span className="flex shrink-0 items-center gap-1.5">
        <Pill tone={b ? (overdue ? 'red' : 'amber') : 'slate'}>
          {b ? (overdue ? 'Checkout due' : 'Reminder') : 'Checked out'}
        </Pill>
        {wasUnread && <Pill tone="blue">New</Pill>}
      </span>

      <span className={`shrink-0 text-[11px] tabular-nums ${t.muted}`}>
        <Clock className="mr-0.5 inline size-3" />{fmtFiredAt(n.firedAt, now)}
      </span>

      {left && <Pill tone={left.tone}>{left.text}</Pill>}

      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        {b && held > 0 && (
          <span className="flex items-center gap-1.5 text-[11px]">
            <span className={`font-semibold tabular-nums text-violet-600 dark:text-violet-400`} title="Paid ahead for nights not yet slept">
              Held {formatMoney(held)}
            </span>
            <select
              value={settle}
              onChange={(e) => setSettle(e.target.value as 'keep' | 'refund')}
              aria-label="What happens to the advance held"
              className={`h-8 bg-transparent px-2 text-xs outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`}
            >
              <option value="keep">house holds it as credit</option>
              <option value="refund">refund it</option>
            </select>
            {settle === 'refund' && (
              <select
                value={refundPick}
                onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)}
                aria-label="Refund channel"
                className={`h-8 bg-transparent px-2 text-xs outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:text-slate-100`}
              >
                {refundMethods.map((m) => <option key={m.value} value={m.value}>via {m.label}</option>)}
              </select>
            )}
          </span>
        )}
        {b && (
          <Button
            t={t} busy={busy} className="h-8 px-2.5" title={`Check ${n.guest} out of ${b.room_name}`}
            onClick={() => onCheckOut(b, { settle, ...(held > 0 && settle === 'refund' ? { method: refundPick } : {}) })}
          >
            <LogOut className="size-3.5" /> Check out
          </Button>
        )}
        <LinkButton t={t} to={portal} className="h-8 px-2.5" title={`Open ${n.guest}'s portal`}>
          <ArrowUpRight className="size-3.5" /> Portal
        </LinkButton>
        {!b && <Pill tone="slate">Resolved</Pill>}
      </span>
    </motion.li>
  )
}

/** The desk's notification centre — that day's checkout reminders and due
 *  alerts only, overdue stays still in house first, then upcoming checkouts,
 *  then resolved rows. Opening the page marks everything read, so the bell's
 *  badge clears itself; notices arriving while it's open are read on arrival
 *  too. */
export default function NotificationsPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const { notices } = useDeskNotices()
  const bookings = useApi(() => bnb.bookings({ status: 'occupied' }))
  /** Advance-credit offers waiting on the receiver — accepting runs the
   *  giver's parked checkout; declining leaves them in house. */
  const transfers = useApi(() => bnb.creditTransfers({ status: 'pending' }))
  const now = useNow(30_000).getTime()
  const [busy, setBusy] = useState(0)
  const [tBusy, setTBusy] = useState(0)
  const [flash, setFlash] = useState({ text: '', bad: false })

  // Keep live status fresh — a check-out done elsewhere flips the row to resolved.
  useEffect(() => {
    const t = setInterval(bookings.reload, 60_000)
    const u = setInterval(transfers.reload, 30_000)
    return () => { clearInterval(t); clearInterval(u) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /** Keys unread when the page opened — they keep a "New" tag so the
   *  receptionist can still tell what just landed. */
  const [fresh] = useState(() => new Set(notices.filter((n) => !n.read).map((n) => n.key)))

  useEffect(() => markAllNoticesRead(), [notices])

  const live = useMemo(() => new Map((bookings.data ?? []).map((b) => [b.id, b])), [bookings.data])

  /** Today's notices, ordered for the desk's workflow — guests past checkout
   *  still in house first (longest overdue first), then in-house guests with
   *  their checkout still coming (soonest first), then resolved rows newest
   *  first. Older days' notices stay in the log but off the page. */
  const ordered = useMemo(() => {
    const endOf = (n: DeskNotice) => new Date(live.get(n.bookingId)?.end ?? n.end).getTime()
    const rank = (n: DeskNotice) => (!live.has(n.bookingId) ? 2 : endOf(n) <= now ? 0 : 1)
    return notices
      .filter((n) => sameDay(n.end, now))
      .sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.firedAt - a.firedAt : endOf(a) - endOf(b)))
  }, [notices, live, now])

  /** Check a guest straight off a live notice — same call the check-out board uses. */
  async function checkOut(b: Booking, body: CheckoutRequest) {
    setBusy(b.id)
    setFlash({ text: '', bad: false })
    try {
      const next = await bnb.checkoutBooking(b.id, body)
      bookings.setData((l) => l?.map((x) => (x.id === b.id ? next : x)) ?? null)
      const released = checkoutRelease(b, now)
      const refunded = body.settle === 'refund' && released > 0
      const kept = body.settle !== 'refund' && released > 0
      setFlash({
        text: next.status === 'credit'
          ? `${b.guest_name} checked out on credit — ${b.room_name} is free, balance still due.`
          : `${b.guest_name} checked out — ${b.room_name} is free.${refunded ? ` ${formatMoney(released)} of held advance refunded via ${body.method}.` : ''}${kept ? ` ${formatMoney(released)} held as advance credit on their account.` : ''}`,
        bad: false,
      })
      bookings.reload()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
    } finally {
      setBusy(0)
    }
  }

  /** The receiver's decision on an offered advance — accepting finishes the
   *  giver's checkout and lands the credit on the receiver's account. */
  async function decideTransfer(x: CreditTransfer, accept: boolean) {
    setTBusy(x.id)
    setFlash({ text: '', bad: false })
    try {
      if (accept) {
        const r = await bnb.acceptTransfer(x.id)
        setFlash({
          text: `${x.from_name} checked out — ${formatMoney(r.moved)} moved onto ${x.to_name}'s account.`,
          bad: false,
        })
        bookings.reload()
      } else {
        await bnb.declineTransfer(x.id)
        setFlash({ text: `Declined — ${x.from_name} keeps their ${formatMoney(x.amount)} and stays in house.`, bad: false })
      }
      transfers.reload()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
      transfers.reload()
    } finally {
      setTBusy(0)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        t={t}
        icon={item.icon}
        title={item.label}
        text="Today's checkout reminders and due alerts — opening this page marks them all as read."
      />

      <Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />

      {(transfers.data ?? []).length > 0 && (
        <Panel
          t={t}
          title="Advance transfers"
          actions={<Pill tone="amber">{(transfers.data ?? []).length} waiting</Pill>}
        >
          <ul className="space-y-1.5">
            <AnimatePresence initial={false}>
              {(transfers.data ?? []).map((x) => (
                <motion.li
                  key={x.id}
                  layout
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.25 }}
                  className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 ${t.radius} ${t.chip}`}
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-violet-500/12 text-violet-600 dark:text-violet-300">
                    <ArrowLeftRight className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="truncate text-sm font-semibold">
                      {x.from_name} <span className={t.muted}>→</span> {x.to_name}
                    </p>
                    <p className={`truncate text-[11px] ${t.muted}`}>
                      <b className="font-semibold text-violet-600 dark:text-violet-400">{formatMoney(x.amount)}</b> offered
                      {x.room_name ? ` from ${x.room_name}` : ''} — accepting checks {x.from_name} out
                    </p>
                  </div>
                  <span className="ml-auto flex shrink-0 items-center gap-1.5">
                    <Button t={t} variant="ghost" className="h-8 px-2.5" disabled={tBusy !== 0} onClick={() => void decideTransfer(x, false)}>
                      Decline
                    </Button>
                    <Button t={t} className="h-8 px-2.5" busy={tBusy === x.id} onClick={() => void decideTransfer(x, true)}>
                      <CheckCheck className="size-3.5" /> Accept
                    </Button>
                    <LinkButton t={t} to={`${clientPath(me.role)}/${encodeURIComponent(x.to_key)}`} className="h-8 px-2.5" title={`Open ${x.to_name}'s portal`}>
                      <ArrowUpRight className="size-3.5" /> Portal
                    </LinkButton>
                  </span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </Panel>
      )}

      <Panel
        t={t}
        actions={
          <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold tabular-nums ${t.radius} ${t.chip}`}>
            <span className="size-1.5 rounded-full bg-sky-500" />
            {ordered.length}
          </span>
        }
      >
        {!ordered.length ? (
          <Empty
            t={t}
            icon={BellOff}
            title="No notifications today"
            text="Checkout reminders and due alerts will land here as guests approach their checkout time."
          />
        ) : (
          <ul className="space-y-1.5">
            <AnimatePresence initial={false}>
              {ordered.map((n, i) => (
                <NoticeRow
                  key={n.key} t={t} me={me} notice={n} live={live} now={now}
                  wasUnread={fresh.has(n.key)} i={i} busy={busy === n.bookingId}
                  onCheckOut={(b, body) => void checkOut(b, body)}
                />
              ))}
            </AnimatePresence>
          </ul>
        )}
      </Panel>
    </div>
  )
}
