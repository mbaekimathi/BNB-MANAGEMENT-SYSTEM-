import { AnimatePresence, motion } from 'framer-motion'
import { AlarmClock, CheckCircle2, LogOut, Timer, Wallet, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Pill } from '../hr/ui'
import { parseApiError, type Employee } from '../../lib/api'
import { bnb, clientKey, PAYMENT_METHODS, type Booking, type CheckoutRequest, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import { chime, fmtTime } from '../../lib/notifications'
import { clientPath } from '../../lib/roles'
import { useNow } from '../../lib/time'
import type { WorkspaceTheme } from '../../lib/workspaces'

/** The grace hour after a stay's checkout deadline — the desk gets this long
 *  to settle a departure before the nag popups start asking whether the
 *  guest left or is staying on their advance. */
const GRACE_MS = 60 * 60_000
/** How often a dismissed nag comes back — until every overdue stay is confirmed. */
const RENAG_MS = 30 * 60_000
/** How long confirmed results stay up before the popup closes itself. */
const RESULT_MS = 4_000

/** Which of the two nags a confirm belonged to. */
type NagKind = 'advance' | 'checkout'
/** A confirmed row — the updated booking plus the outcome line the popup shows. */
type DoneRec = { kind: NagKind; b: Booking; text: string }

const methodLabel = (m: PaymentMethod) => PAYMENT_METHODS.find((x) => x.value === m)?.label ?? m

/** The outcome line a confirmed row shows — what the confirm actually did. */
function resultText(kind: NagKind, before: Booking, after: Booking, settle: 'keep' | 'refund', refundMethod: PaymentMethod): string {
  if (kind === 'advance') {
    const n = before.proceed_nights
    const left = Number(after.held)
    return `Proceeds to ${formatDate(after.end)} ${fmtTime(after.end)} — ${n} ${n === 1 ? 'night' : 'nights'} on the advance${left > 0 ? ` · ${formatMoney(left)} still held` : ''}`
  }
  if (after.status === 'credit') return `Checked out — left owing ${formatMoney(after.balance)}`
  const held = Number(before.held)
  if (held <= 0) return 'Checked out — settled'
  if (settle === 'refund') return `Checked out — ${formatMoney(held)} refunded via ${methodLabel(refundMethod)}`
  const voucher = after.vouchers.find((v) => !before.vouchers.some((p) => p.id === v.id))
  return `Checked out — ${formatMoney(held)} held as credit${voucher ? ` · voucher ${voucher.code}` : ''}`
}

const overdueFor = (end: string, now: number) => {
  const ms = now - new Date(end).getTime()
  const h = Math.floor(ms / 3_600_000)
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h overdue` : h >= 1 ? `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m overdue` : `${Math.floor(ms / 60_000)} min overdue`
}

/** One overdue guest in a nag popup — a bold room badge and the guest's name
 *  linked to their portal, how overdue they are, and the confirm button. */
function NagRow({ t, me, b, now, busy, action, onConfirm }: {
  t: WorkspaceTheme
  me: Employee
  b: Booking
  now: number
  busy: boolean
  action: 'proceed' | 'checkout'
  onConfirm: (b: Booking) => void
}) {
  const portal = `${clientPath(me.role)}/${encodeURIComponent(clientKey(b))}`
  const held = Number(b.held)
  const due = Number(b.due)
  const covers = b.proceed_nights
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1 py-2.5">
      <Link to={portal} title={`Open ${b.guest_name}'s portal`} className="group flex min-w-0 flex-1 items-center gap-3">
        <span className={`grid h-10 min-w-10 shrink-0 place-items-center px-2 text-sm font-bold ${t.radius} ${t.iconBox}`}>
          {b.room_name ?? '—'}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold group-hover:underline">{b.guest_name}</p>
          <p className="truncate text-[11px] font-medium text-rose-500">{overdueFor(b.end, now)}</p>
        </div>
      </Link>
      {action === 'proceed' ? (
        <Pill tone="blue">{formatMoney(held)} · {covers} {covers === 1 ? 'night' : 'nights'}</Pill>
      ) : due > 0 ? (
        <Pill tone="red">owes {formatMoney(due)}</Pill>
      ) : held > 0 ? (
        <Pill tone="blue">{formatMoney(held)} held</Pill>
      ) : (
        <Pill tone="slate">settled</Pill>
      )}
      <Button t={t} busy={busy} onClick={() => onConfirm(b)} className="h-8 shrink-0 px-2.5">
        {action === 'proceed' ? <><Timer className="size-3.5" /> Proceeding</> : <><LogOut className="size-3.5" /> Checked out</>}
      </Button>
    </li>
  )
}

/** A row already confirmed — the guest stays listed with what happened, so
 *  the desk sees the result before the popup closes. */
function DoneRow({ t, rec }: { t: WorkspaceTheme; rec: DoneRec }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1 py-2.5">
      <span className={`grid h-10 min-w-10 shrink-0 place-items-center px-2 text-sm font-bold ${t.radius} ${t.iconBox}`}>
        {rec.b.room_name ?? '—'}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{rec.b.guest_name}</p>
        <p className="truncate text-[11px] font-medium text-emerald-600 dark:text-emerald-400">{rec.text}</p>
      </div>
      <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
    </li>
  )
}

/** The nag popup itself — one of the two overdue-stay confirmations. Closing
 *  it only snoozes for `RENAG_MS`; it comes back until every row is confirmed. */
function NagDialog({ t, me, now, kind, list, done, busy, flash, settle, refundMethod, onSnooze, onConfirm, onConfirmAll, onSettle, onRefundMethod }: {
  t: WorkspaceTheme
  me: Employee
  now: number
  kind: 'advance' | 'checkout'
  list: Booking[]
  done: DoneRec[]
  busy: number
  flash: string
  settle: 'keep' | 'refund'
  refundMethod: PaymentMethod
  onSnooze: () => void
  onConfirm: (b: Booking) => void
  onConfirmAll: () => void
  onSettle: (v: 'keep' | 'refund') => void
  onRefundMethod: (v: PaymentMethod) => void
}) {
  const advance = kind === 'advance'
  const heldTotal = list.reduce((s, b) => s + Number(b.held), 0)
  return (
    <motion.div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <button type="button" aria-label="Remind me in 30 minutes" onClick={onSnooze} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true"
        aria-label={advance ? 'Guests staying on their advance' : 'Guests due to check out'}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-lg flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              {advance ? <Wallet className="size-5" /> : <AlarmClock className="size-5" />}
            </span>
            <div className="min-w-0">
              <h3 className={`text-base ${t.heading}`}>{advance ? 'Staying on their advance?' : 'Past checkout — confirm'}</h3>
              <p className={`text-xs ${t.muted}`}>
                {advance
                  ? 'Checkout passed — confirm who is staying on their held advance.'
                  : 'Checkout passed — confirm each guest has left.'}
              </p>
            </div>
          </div>
          <button type="button" onClick={onSnooze} aria-label="Remind me in 30 minutes" title="Remind me in 30 minutes" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <ul className="max-h-80 divide-y divide-slate-900/10 overflow-y-auto px-5 py-1 dark:divide-white/10">
          {list.map((b) => (
            <NagRow
              key={b.id} t={t} me={me} b={b} now={now}
              busy={busy !== 0}
              action={advance ? 'proceed' : 'checkout'}
              onConfirm={onConfirm}
            />
          ))}
          {done.map((rec) => <DoneRow key={`done-${rec.b.id}`} t={t} rec={rec} />)}
        </ul>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 dark:border-white/10">
          {list.length > 0 && (advance ? (
            <p className={`text-[11px] ${t.muted}`}>
              {formatMoney(heldTotal)} held across {list.length} {list.length === 1 ? 'guest' : 'guests'} — each confirm spends it on the nights owed.
            </p>
          ) : (
            heldTotal > 0 && (
              <span className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className={t.muted}>
                  {formatMoney(heldTotal)} held advance across the list —
                </span>
                <select
                  value={settle}
                  onChange={(e) => onSettle(e.target.value as 'keep' | 'refund')}
                  aria-label="What happens to the advance held"
                  className={`h-8 bg-transparent px-2 text-xs outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`}
                >
                  <option value="keep">house holds it as credit</option>
                  <option value="refund">refund it</option>
                </select>
                {settle === 'refund' && (
                  <select
                    value={refundMethod}
                    onChange={(e) => onRefundMethod(e.target.value as PaymentMethod)}
                    aria-label="Refund channel"
                    className={`h-8 bg-transparent px-2 text-xs outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`}
                  >
                    {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>via {m.label}</option>)}
                  </select>
                )}
              </span>
            )
          ))}
          {flash && <p className={`px-3 py-2 text-xs text-rose-500 ${t.radius} ${t.chip}`}>{flash}</p>}
          <div className="flex items-center justify-between gap-2">
            {list.length === 0 ? (
              <>
                <p className={`text-[11px] ${t.muted}`}>All confirmed — closing…</p>
                <Button t={t} onClick={onSnooze}>Done</Button>
              </>
            ) : (
              <>
                <Button t={t} variant="ghost" onClick={onSnooze} disabled={busy !== 0}>Remind me in 30 min</Button>
                <Button t={t} busy={busy === -1} disabled={busy !== 0} onClick={onConfirmAll}>
                  {advance ? <Timer className="size-4" /> : <LogOut className="size-4" />}
                  {advance ? `Proceeding — all ${list.length}` : `Checked out — all ${list.length}`}
                </Button>
              </>
            )}
          </div>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** The desk's overdue-departure nags. Once a stay runs an hour past checkout
 *  without leaving, two popups start asking for a confirm: guests whose held
 *  advance still covers a night can proceed — the advance pays the nights
 *  owed and the deadline moves — and guests who must check out get the
 *  keep/refund settle choice. A confirmed row lists what happened — the
 *  popup holds on those results a few seconds, then closes. Dismissing a
 *  popup only snoozes it 30 minutes; it re-pops until every overdue stay
 *  is confirmed. */
export function DepartureNags({ t, me }: { t: WorkspaceTheme; me: Employee }) {
  const bookings = useApi(() => bnb.bookings({ status: 'occupied' }))
  const now = useNow(30_000).getTime()
  const [snoozed, setSnoozed] = useState({ advance: 0, checkout: 0 })
  const [busy, setBusy] = useState(0) // booking id being confirmed, -1 for confirm-all
  const [flash, setFlash] = useState('')
  const [settle, setSettle] = useState<'keep' | 'refund'>('keep')
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash')
  const [done, setDone] = useState<DoneRec[]>([])
  /** While set, the popup shows confirmed results instead of closing. */
  const [hold, setHold] = useState<NagKind | null>(null)
  const rang = useRef(false)

  // Stay fresh — departures and check-ins elsewhere land within a minute.
  useEffect(() => {
    const t = setInterval(bookings.reload, 60_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Past the grace hour, split by whether the held advance buys a night. */
  const { advance, checkout } = useMemo(() => {
    const a: Booking[] = [], c: Booking[] = []
    for (const b of bookings.data ?? []) {
      // Only an occupied stay can still leave — a row confirmed here, or
      // checked out elsewhere since the fetch, is stale, not due again.
      if (b.status !== 'occupied') continue
      if (new Date(b.end).getTime() + GRACE_MS > now) continue
      ;(b.proceed_nights > 0 ? a : c).push(b)
    }
    return { advance: a, checkout: c }
  }, [bookings.data, now])

  const showAdvance = advance.length > 0 && now >= snoozed.advance
  const showCheckout = !showAdvance && checkout.length > 0 && now >= snoozed.checkout
  const pending: NagKind | null = showAdvance ? 'advance' : showCheckout ? 'checkout' : null
  const showing: NagKind | null = hold ?? pending

  // A confirmed kind whose list emptied holds open on its results for a
  // beat — RESULT_MS later the popup closes (or the other nag takes over).
  useEffect(() => {
    if (hold || !done.length) return
    const k = done[0].kind
    if ((k === 'advance' ? advance : checkout).length === 0) setHold(k)
  }, [hold, done, advance, checkout])

  useEffect(() => {
    if (!hold) return
    const id = setTimeout(() => { setHold(null); setDone([]) }, RESULT_MS)
    return () => clearTimeout(id)
  }, [hold])

  // Ring once each time a nag pops (re-pops included), never while hidden.
  useEffect(() => {
    if (showing && !rang.current) { rang.current = true; chime(2) }
    if (!showing) rang.current = false
  }, [showing])

  const apply = (next: Booking) =>
    bookings.setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)

  const checkoutBody = (): CheckoutRequest =>
    ({ settle, ...(settle === 'refund' ? { method: refundMethod } : {}) })

  async function confirm(b: Booking) {
    if (!showing) return
    const kind = showing
    setBusy(b.id)
    setFlash('')
    try {
      const next = kind === 'advance' ? await bnb.proceedBooking(b.id) : await bnb.checkoutBooking(b.id, checkoutBody())
      apply(next)
      setDone((d) => [...d, { kind, b: next, text: resultText(kind, b, next, settle, refundMethod) }])
    } catch (err) {
      setFlash(parseApiError(err).message)
      // A refusal usually means the row was stale — already confirmed or
      // checked out elsewhere; resync so it drops instead of nagging again.
      bookings.reload()
    } finally {
      setBusy(0)
    }
  }

  /** Confirm the whole list — a row that fails stays listed with its error. */
  async function confirmAll() {
    if (!showing) return
    const kind = showing
    const list = kind === 'advance' ? advance : checkout
    setBusy(-1)
    setFlash('')
    let firstErr = ''
    const recs: DoneRec[] = []
    for (const b of list) {
      try {
        const next = kind === 'advance' ? await bnb.proceedBooking(b.id) : await bnb.checkoutBooking(b.id, checkoutBody())
        apply(next)
        recs.push({ kind, b: next, text: resultText(kind, b, next, settle, refundMethod) })
      } catch (err) {
        firstErr ||= `${b.guest_name}: ${parseApiError(err).message}`
      }
    }
    if (recs.length) setDone((d) => [...d, ...recs])
    // Failures usually mean stale rows — resync so they drop off the list.
    if (firstErr) bookings.reload()
    setFlash(firstErr)
    setBusy(0)
  }

  /** Hide the popup — a results hold or a 30-minute snooze for pending rows. */
  function dismiss() {
    if (showing) setSnoozed((s) => ({ ...s, [showing]: Date.now() + RENAG_MS }))
    setHold(null)
    setDone([])
  }

  const list = showing === 'advance' ? advance : checkout
  return (
    <AnimatePresence>
      {showing && (
        <NagDialog
          key={showing}
          t={t} me={me} now={now} kind={showing} list={list} done={done.filter((d) => d.kind === showing)}
          busy={busy} flash={flash}
          settle={settle} refundMethod={refundMethod}
          onSnooze={dismiss}
          onConfirm={(b) => void confirm(b)}
          onConfirmAll={() => void confirmAll()}
          onSettle={setSettle}
          onRefundMethod={setRefundMethod}
        />
      )}
    </AnimatePresence>
  )
}
