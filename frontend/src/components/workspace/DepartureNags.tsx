import { AnimatePresence, motion } from 'framer-motion'
import { AlarmClock, AlertTriangle, Banknote, CheckCircle2, LogOut, Timer, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Pill } from '../hr/ui'
import { parseApiError, type Employee } from '../../lib/api'
import { bnb, clientKey, enabledMethods, PAYMENT_METHODS, useBranchProfile, validMethod, type Booking, type CheckoutRequest, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import { chime, fmtTime } from '../../lib/notifications'
import { clientPath } from '../../lib/roles'
import { useNow } from '../../lib/time'
import type { WorkspaceTheme } from '../../lib/workspaces'

/** The grace hour after a stay's checkout deadline — the desk gets this long
 *  to settle a departure before the nag popup starts asking whether each
 *  guest left or is staying on their advance. */
const GRACE_MS = 60 * 60_000
/** How often a dismissed nag comes back — until every overdue stay is confirmed. */
const RENAG_MS = 30 * 60_000
/** How long confirmed results stay up before the popup closes itself. */
const RESULT_MS = 4_000

/** What the desk picks per row — 'advance' spends the held money on the
 *  nights owed, 'credit' keeps the guest in house with the nights accruing
 *  on their account, 'pay' collects money now and stretches the stay, and
 *  'checkout' closes the stay. */
type NagAction = 'advance' | 'credit' | 'pay' | 'checkout'
/** Any pick that keeps the guest in house — everything but a check-out. */
const isStay = (a: NagAction) => a !== 'checkout'
/** The desk's pay-to-proceed entry on a row — amount, channel, reference. */
type PayPick = { amount: string; method: PaymentMethod; ref: string }
/** A confirmed row — the updated booking plus the outcome line the popup shows. */
type DoneRec = { b: Booking; text: string }

const methodLabel = (m: PaymentMethod) => PAYMENT_METHODS.find((x) => x.value === m)?.label ?? m
/** Channels that want a transaction reference — M-Pesa, card, bank. */
const needsRef = (m: PaymentMethod) => m === 'mpesa' || m === 'visa' || m === 'bank'

const selectCls = (t: WorkspaceTheme) =>
  `h-8 bg-transparent px-2 text-xs outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`
const inputCls = (t: WorkspaceTheme) =>
  `h-8 bg-transparent px-2 text-xs outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [color-scheme:light] dark:[color-scheme:dark]`

/** The outcome line a confirmed row shows — what the confirm actually did. */
function resultText(kind: NagAction, before: Booking, after: Booking, settle: 'keep' | 'refund', refundMethod: PaymentMethod, pay?: PayPick): string {
  if (kind === 'advance' || kind === 'credit') {
    const n = Math.round((new Date(after.end).getTime() - new Date(before.end).getTime()) / 86_400_000)
    const left = Number(after.held)
    const owed = Number(after.due)
    const tail = left > 0 ? ` · ${formatMoney(left)} still held` : owed > 0 ? ` · ${formatMoney(owed)} due on the account` : ''
    return `Proceeds to ${formatDate(after.end)} ${fmtTime(after.end)} — ${n} ${n === 1 ? 'night' : 'nights'} ${kind === 'advance' ? 'on the advance' : 'on credit'}${tail}`
  }
  if (kind === 'pay' && pay) {
    const owed = Number(after.due)
    return `Paid ${formatMoney(Number(pay.amount))} via ${methodLabel(pay.method)} — proceeds to ${formatDate(after.end)} ${fmtTime(after.end)}${owed > 0 ? ` · ${formatMoney(owed)} still due` : ''}`
  }
  if (after.status === 'credit') return `Checked out — left owing ${formatMoney(after.balance)}`
  const held = Number(before.held)
  if (held <= 0) return 'Checked out — settled'
  if (settle === 'refund') return `Checked out — ${formatMoney(held)} refunded via ${methodLabel(refundMethod)}`
  const voucher = after.vouchers.find((v) => !before.vouchers.some((p) => p.id === v.id))
  return `Checked out — ${formatMoney(held)} held as credit${voucher ? ` · voucher ${voucher.code}` : ''}`
}

/** What checking this stay out leaves behind — a deficit the guest still
 *  owes, or an excess advance the house is holding. null when square. */
function gap(b: Booking): { kind: 'deficit' | 'excess'; amount: number } | null {
  const due = Number(b.due)
  const held = Number(b.held)
  if (due > 0) return { kind: 'deficit', amount: due }
  if (held > 0) return { kind: 'excess', amount: held }
  return null
}

/** A stay that can keep its guest in house — a day rest runs on hours with
 *  no nightly boundary to reach, and a roomless booking has nothing to
 *  bill the nights against. */
const canProceed = (b: Booking) => b.kind !== 'day_rest' && b.room != null

/** Nights a proceed adds — enough to reach the next checkout boundary,
 *  whether or not the held advance covers them. */
const boundaryNights = (b: Booking, now: number) =>
  Math.max(1, Math.ceil((now - new Date(b.end).getTime()) / 86_400_000))

/** What a pay-to-proceed should collect — the bill still owed plus the
 *  nights it buys, at the stay's nightly rate. */
const paySuggestion = (b: Booking, now: number) =>
  Math.max(0, Math.round((Number(b.due) + boundaryNights(b, now) * Number(b.nightly)) * 100) / 100)

const overdueFor = (end: string, now: number) => {
  const ms = now - new Date(end).getTime()
  const h = Math.floor(ms / 3_600_000)
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h overdue` : h >= 1 ? `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m overdue` : `${Math.floor(ms / 60_000)} min overdue`
}

/** One overdue guest in the nag popup — a card with the room badge and the
 *  guest's name linked to their portal, how overdue they are, what their
 *  money looks like, then the stay-on/check-out choice. 'Pay now' opens an
 *  amount + channel row that previews where the stay lands; a check-out
 *  that leaves a deficit or an excess, and a stay on credit, needs the
 *  tick first. */
function NagRow({ t, me, b, now, busy, action, ok, pay, methods, settle, refundMethod, onAction, onOk, onPay, onConfirm, onOpen }: {
  t: WorkspaceTheme
  me: Employee
  b: Booking
  now: number
  busy: number
  action: NagAction
  ok: boolean
  pay: PayPick | undefined
  methods: { value: PaymentMethod; label: string }[]
  settle: 'keep' | 'refund'
  refundMethod: PaymentMethod
  onAction: (id: number, a: NagAction) => void
  onOk: (id: number, v: boolean) => void
  onPay: (id: number, patch: Partial<PayPick>) => void
  onConfirm: (b: Booking) => void
  onOpen: () => void
}) {
  const portal = `${clientPath(me.role)}/${encodeURIComponent(clientKey(b))}`
  const covers = b.proceed_nights
  const nights = boundaryNights(b, now)
  const g = gap(b)
  const needsOk = (action === 'checkout' && g !== null) || action === 'credit'
  // A pay row runs once the desk has an amount, a channel and — for the
  // channels that ask — a transaction reference.
  const payMethod = validMethod(methods, pay?.method ?? '', 'cash') as PaymentMethod
  const payReady = action !== 'pay' || (!!pay && Number(pay.amount) > 0 && (!needsRef(payMethod) || !!pay.ref.trim()))
  const ready = (!needsOk || ok) && payReady
  // Live preview of a pay-to-proceed — the checkout it lands and what's
  // left on the account once this payment settles.
  const newEnd = new Date(new Date(b.end).getTime() + nights * 86_400_000).toISOString()
  const left = Math.max(0, Math.round((Number(b.due) + nights * Number(b.nightly) - (Number(pay?.amount) || 0)) * 100) / 100)
  return (
    <li className={`space-y-2.5 px-3.5 py-3 ring-1 ring-slate-900/10 dark:ring-white/10 ${t.radius} bg-slate-950/[0.02] dark:bg-white/[0.03]`}>
      <div className="flex items-center gap-3">
        <Link
          to={portal} title={`Open ${b.guest_name}'s portal`} onClick={onOpen}
          className={`grid h-10 min-w-10 shrink-0 place-items-center px-2 text-sm font-bold ${t.radius} ${t.iconBox}`}
        >
          {b.room_name ?? '—'}
        </Link>
        <Link to={portal} title={`Open ${b.guest_name}'s portal`} onClick={onOpen} className="group min-w-0 flex-1">
          <p className="truncate text-sm font-semibold group-hover:underline">{b.guest_name}</p>
          <p className="truncate text-[11px] font-medium text-rose-500">{overdueFor(b.end, now)}</p>
        </Link>
        {g ? (
          <Pill tone={g.kind === 'deficit' ? 'red' : 'blue'}>
            {g.kind === 'deficit' ? `owes ${formatMoney(g.amount)}` : `${formatMoney(g.amount)} held`}
          </Pill>
        ) : (
          <Pill tone="slate">settled</Pill>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {canProceed(b) && (
          <select
            value={action}
            onChange={(e) => onAction(b.id, e.target.value as NagAction)}
            disabled={busy !== 0}
            aria-label={`${b.guest_name} — keep them in house or check out`}
            className={`min-w-0 flex-1 ${selectCls(t)}`}
          >
            {covers > 0 && <option value="advance">Advance {covers} {covers === 1 ? 'night' : 'nights'}</option>}
            <option value="credit">Stay on credit — +{nights} {nights === 1 ? 'night' : 'nights'}</option>
            <option value="pay">Pay now — +{nights} {nights === 1 ? 'night' : 'nights'}</option>
            <option value="checkout">Check out</option>
          </select>
        )}
        <Button
          t={t} busy={busy === b.id} disabled={busy !== 0 || !ready}
          title={!ready
            ? needsOk && !ok
              ? action === 'credit' ? 'Confirm the on-credit stay first' : 'Confirm the deficit or excess first'
              : 'Enter the amount and payment method first'
            : undefined}
          onClick={() => onConfirm(b)} className="h-8 shrink-0 px-2.5 sm:ml-auto"
        >
          {action === 'checkout' ? <><LogOut className="size-3.5" /> Check out</> : action === 'pay' ? <><Banknote className="size-3.5" /> Pay &amp; proceed</> : <><Timer className="size-3.5" /> Proceed</>}
        </Button>
      </div>

      {action === 'pay' && pay && (
        <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-2 px-2.5 py-2 ring-1 ring-slate-900/10 dark:ring-white/10 ${t.radius} bg-slate-950/[0.03] dark:bg-white/[0.04]`}>
          <Banknote className={`size-3.5 shrink-0 ${t.muted}`} />
          <label className="flex items-center gap-1.5">
            <span className={`text-[11px] ${t.muted}`}>Ksh</span>
            <input
              type="number" min="0" step="0.01" inputMode="decimal"
              value={pay.amount} disabled={busy !== 0}
              onChange={(e) => onPay(b.id, { amount: e.target.value })}
              aria-label={`${b.guest_name} — amount received`}
              className={`w-24 ${inputCls(t)}`}
            />
          </label>
          <select
            value={payMethod} disabled={busy !== 0}
            onChange={(e) => onPay(b.id, { method: e.target.value as PaymentMethod })}
            aria-label={`${b.guest_name} — payment method`}
            className={selectCls(t)}
          >
            {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
          {needsRef(payMethod) && (
            <input
              value={pay.ref} disabled={busy !== 0}
              onChange={(e) => onPay(b.id, { ref: e.target.value })}
              placeholder={`${methodLabel(payMethod)} reference`}
              aria-label={`${b.guest_name} — payment reference`}
              className={`min-w-0 flex-1 basis-32 ${inputCls(t)}`}
            />
          )}
          <span className={`w-full text-[11px] ${t.muted}`}>
            Stays to {formatDate(newEnd)} {fmtTime(newEnd)} — {left > 0 ? `${formatMoney(left)} still on the account` : 'the account settles'}
          </span>
        </div>
      )}

      {needsOk && (
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox" checked={ok} disabled={busy !== 0}
            onChange={(e) => onOk(b.id, e.target.checked)}
            className="size-3.5 shrink-0 accent-rose-500"
          />
          <span className={`text-[11px] font-medium ${action === 'credit' || g?.kind === 'deficit' ? 'text-rose-500' : 'text-sky-600 dark:text-sky-300'}`}>
            {action === 'credit'
              ? `Confirm — ${b.guest_name} stays in house on credit — the nights accrue on their account`
              : g?.kind === 'deficit'
                ? `Confirm — ${b.guest_name} leaves with a deficit of ${formatMoney(g.amount)} (out on credit)`
                : g
                  ? `Confirm — excess of ${formatMoney(g.amount)} ${settle === 'refund' ? `refunded via ${methodLabel(refundMethod)}` : 'held as client credit'}`
                  : ''}
          </span>
        </label>
      )}
    </li>
  )
}

/** A row already confirmed — the guest stays listed with what happened, so
 *  the desk sees the result before the popup closes. */
function DoneRow({ t, rec }: { t: WorkspaceTheme; rec: DoneRec }) {
  return (
    <li className={`flex items-center gap-3 px-3.5 py-3 ring-1 ring-emerald-500/25 ${t.radius} bg-emerald-500/[0.06]`}>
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

/** The nag popup itself — every overdue stay in one list. Closing it only
 *  snoozes for `RENAG_MS`; it comes back until every row is confirmed. */
function NagDialog({ t, me, now, list, done, busy, flash, actionOf, okSet, payOf, methods, settle, refundMethod, onSnooze, onAction, onOk, onPay, onConfirm, onSetAll, onApplyKind, onSettle, onRefundMethod, onOpen }: {
  t: WorkspaceTheme
  me: Employee
  now: number
  list: Booking[]
  done: DoneRec[]
  busy: number
  flash: string
  actionOf: (b: Booking) => NagAction
  okSet: ReadonlySet<number>
  payOf: (id: number) => PayPick | undefined
  methods: { value: PaymentMethod; label: string }[]
  settle: 'keep' | 'refund'
  refundMethod: PaymentMethod
  onSnooze: () => void
  onAction: (id: number, a: NagAction) => void
  onOk: (id: number, v: boolean) => void
  onPay: (id: number, patch: Partial<PayPick>) => void
  onConfirm: (b: Booking) => void
  onSetAll: (a: 'stay' | 'checkout') => void
  onApplyKind: (a: 'stay' | 'checkout') => void
  onSettle: (v: 'keep' | 'refund') => void
  onRefundMethod: (v: PaymentMethod) => void
  onOpen: () => void
}) {
  const stayCount = list.filter((b) => isStay(actionOf(b))).length
  const coCount = list.length - stayCount
  const heldTotal = list.reduce((s, b) => s + Number(b.held), 0)
  /** Any row being checked out with money held needs the settle choice. */
  const settleNeeded = list.some((b) => actionOf(b) === 'checkout' && Number(b.held) > 0)
  return (
    <motion.div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto p-3 sm:p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <button type="button" aria-label="Remind me in 30 minutes" onClick={onSnooze} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true"
        aria-label="Guests past checkout — keep in house or check out"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-2xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-4 py-3.5 sm:px-5 sm:py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <AlarmClock className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`text-base ${t.heading}`}>Past checkout — confirm</h3>
              <p className={`text-xs ${t.muted}`}>
                Keep each guest in house — on their advance, on credit, or on a payment — or check them out.
              </p>
            </div>
          </div>
          <button type="button" onClick={onSnooze} aria-label="Remind me in 30 minutes" title="Remind me in 30 minutes" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <ul className="max-h-[min(26rem,62dvh)] space-y-2 overflow-y-auto px-3 py-3 sm:px-5">
          {list.map((b) => (
            <NagRow
              key={b.id} t={t} me={me} b={b} now={now}
              busy={busy}
              action={actionOf(b)}
              ok={okSet.has(b.id)}
              pay={payOf(b.id)}
              methods={methods}
              settle={settle} refundMethod={refundMethod}
              onAction={onAction} onOk={onOk} onPay={onPay} onConfirm={onConfirm} onOpen={onOpen}
            />
          ))}
          {done.map((rec) => <DoneRow key={`done-${rec.b.id}`} t={t} rec={rec} />)}
        </ul>

        <footer className="space-y-3 border-t border-slate-900/10 px-4 py-4 sm:px-5 dark:border-white/10">
          {list.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[11px]">
              <span className={t.muted}>
                {stayCount} staying · {coCount} checking out{heldTotal > 0 ? ` — ${formatMoney(heldTotal)} held across the list` : ''}
              </span>
              <span className="ml-auto flex items-center gap-1.5">
                <span className={t.muted}>Set all:</span>
                <button type="button" onClick={() => onSetAll('stay')} disabled={busy !== 0} className="font-semibold underline underline-offset-2 hover:opacity-80 disabled:opacity-40">stay</button>
                <button type="button" onClick={() => onSetAll('checkout')} disabled={busy !== 0} className="font-semibold underline underline-offset-2 hover:opacity-80 disabled:opacity-40">check out</button>
              </span>
            </div>
          )}
          {settleNeeded && (
            <span className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className={t.muted}>Excess advance on check-out —</span>
              <select
                value={settle}
                onChange={(e) => onSettle(e.target.value as 'keep' | 'refund')}
                aria-label="What happens to the advance held"
                className={selectCls(t)}
              >
                <option value="keep">house holds it as credit</option>
                <option value="refund">refund it</option>
              </select>
              {settle === 'refund' && (
                <select
                  value={refundMethod}
                  onChange={(e) => onRefundMethod(e.target.value as PaymentMethod)}
                  aria-label="Refund channel"
                  className={selectCls(t)}
                >
                  {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>via {m.label}</option>)}
                </select>
              )}
            </span>
          )}
          {flash && (
            <p className={`flex items-center gap-2 px-3 py-2 text-xs font-semibold text-rose-600 ring-1 ring-rose-500/50 dark:text-rose-400 ${t.radius} bg-rose-500/10`}>
              <AlertTriangle className="size-3.5 shrink-0 animate-pulse" />
              <span className="min-w-0">{flash}</span>
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {list.length === 0 ? (
              <>
                <p className={`text-[11px] ${t.muted}`}>All confirmed — closing…</p>
                <Button t={t} onClick={onSnooze}>Done</Button>
              </>
            ) : (
              <>
                <Button t={t} variant="ghost" onClick={onSnooze} disabled={busy !== 0}>Remind me in 30 min</Button>
                <span className="ml-auto flex flex-wrap justify-end gap-2">
                  <Button t={t} busy={busy === -2} disabled={busy !== 0 || stayCount === 0} onClick={() => onApplyKind('stay')}>
                    <Timer className="size-4" /> Proceed {stayCount}
                  </Button>
                  <Button t={t} busy={busy === -1} disabled={busy !== 0 || coCount === 0} onClick={() => onApplyKind('checkout')}>
                    <LogOut className="size-4" /> Check out {coCount}
                  </Button>
                </span>
              </>
            )}
          </div>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** The desk's overdue-departure nag. Once a stay runs an hour past checkout
 *  without leaving, one popup asks for a confirm on every overdue guest:
 *  each row is set to keep the guest in house — the held advance pays the
 *  nights owed and the deadline moves, the nights accrue on credit when
 *  there's no advance to spend, or a payment collected on the spot buys
 *  the nights — or to check out. A check-out that leaves the guest with a
 *  deficit (still owing) or an excess (advance held), and a stay on
 *  credit, needs its tick confirmed first; the keep/refund settle choice
 *  decides where an excess goes. Per-row buttons apply one guest, the
 *  footer buttons apply every row picked for that action at once. A
 *  confirmed row lists what happened — the popup holds on those results a
 *  few seconds, then closes. Dismissing only snoozes 30 minutes; it
 *  re-pops until every overdue stay is confirmed. */
export function DepartureNags({ t, me }: { t: WorkspaceTheme; me: Employee }) {
  const bookings = useApi(() => bnb.bookings({ status: 'occupied' }))
  const now = useNow(30_000).getTime()
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, PAYMENT_METHODS), [profile])
  const [snoozed, setSnoozed] = useState(0)
  const [busy, setBusy] = useState(0) // booking id confirming, -1 check-outs, -2 stay-ons
  const [flash, setFlash] = useState('')
  const [settle, setSettle] = useState<'keep' | 'refund'>('keep')
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash')
  /** Per-row picked action — rows not in the map default to advance when
   *  their held money covers a night, check-out otherwise. */
  const [action, setAction] = useState<Record<number, NagAction>>({})
  /** Per-row pay-to-proceed entry — seeded when the desk picks 'Pay now'. */
  const [pay, setPay] = useState<Record<number, PayPick>>({})
  /** Rows whose deficit/excess or on-credit stay the desk has ticked confirmed. */
  const [okSet, setOkSet] = useState<ReadonlySet<number>>(new Set())
  const [done, setDone] = useState<DoneRec[]>([])
  /** While set, the popup shows confirmed results instead of closing. */
  const [hold, setHold] = useState(false)
  const rang = useRef(false)

  // Stay fresh — departures and check-ins elsewhere land within a minute.
  useEffect(() => {
    const t = setInterval(bookings.reload, 60_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Every occupied stay past the grace hour. A row confirmed here, or
   *  checked out elsewhere since the fetch, is stale — not due again. */
  const overdue = useMemo(
    () => (bookings.data ?? []).filter(
      (b) => b.status === 'occupied' && new Date(b.end).getTime() + GRACE_MS <= now
    ),
    [bookings.data, now]
  )

  /** The row's effective pick — a stale 'advance' with nothing left to
   *  spend falls back to credit, and any stay pick on a stay that can't
   *  proceed falls back to check-out. */
  const actionOf = (b: Booking): NagAction => {
    const a = action[b.id]
    if (!a) return b.proceed_nights > 0 ? 'advance' : 'checkout'
    if (a !== 'checkout' && !canProceed(b)) return 'checkout'
    if (a === 'advance' && b.proceed_nights === 0) return 'credit'
    return a
  }

  const showing = hold || (overdue.length > 0 && now >= snoozed)

  // A fully-confirmed list holds open on its results for a beat —
  // RESULT_MS later the popup closes.
  useEffect(() => {
    if (hold || !done.length) return
    if (overdue.length === 0) setHold(true)
  }, [hold, done, overdue])

  useEffect(() => {
    if (!hold) return
    const id = setTimeout(() => { setHold(false); setDone([]) }, RESULT_MS)
    return () => clearTimeout(id)
  }, [hold])

  // Ring once each time the nag pops (re-pops included), never while hidden.
  useEffect(() => {
    if (showing && !rang.current) { rang.current = true; chime(2) }
    if (!showing) rang.current = false
  }, [showing])

  const apply = (next: Booking) =>
    bookings.setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)

  const checkoutBody = (): CheckoutRequest =>
    ({ settle, ...(settle === 'refund' ? { method: refundMethod } : {}) })

  /** A pay row's picked channel, pinned to a channel the branch still has on. */
  const payMethodOf = (id: number) =>
    validMethod(methods, pay[id]?.method ?? '', 'cash') as PaymentMethod
  /** Whether a pay row carries everything the confirm needs. */
  const payReady = (b: Booking) => {
    const p = pay[b.id]
    return !!p && Number(p.amount) > 0 && (!needsRef(payMethodOf(b.id)) || !!p.ref.trim())
  }

  /** Drop a finished row's picked action, payment entry and tick. */
  const prune = (id: number) => {
    setAction((a) => { const n = { ...a }; delete n[id]; return n })
    setPay((p) => { const n = { ...p }; delete n[id]; return n })
    setOkSet((s) => { const n = new Set(s); n.delete(id); return n })
  }

  async function run(b: Booking): Promise<DoneRec | string> {
    const kind = actionOf(b)
    try {
      let next: Booking
      if (kind === 'checkout') {
        next = await bnb.checkoutBooking(b.id, checkoutBody())
      } else if (kind === 'pay') {
        const p = pay[b.id]
        const r = await bnb.payBooking(b.id, {
          amount: Number(p.amount),
          method: payMethodOf(b.id),
          reference: p.ref.trim() || undefined,
          extend_nights: boundaryNights(b, now),
        })
        next = r.booking
      } else {
        next = await bnb.proceedBooking(b.id, kind === 'credit' ? { credit: true } : undefined)
      }
      apply(next)
      prune(b.id)
      return { b: next, text: resultText(kind, b, next, settle, refundMethod, pay[b.id]) }
    } catch (err) {
      // A refusal usually means the row was stale — already confirmed or
      // checked out elsewhere; resync so it drops instead of nagging again.
      return `${b.guest_name}: ${parseApiError(err).message}`
    }
  }

  async function confirm(b: Booking) {
    if (busy !== 0) return
    setBusy(b.id)
    setFlash('')
    const res = await run(b)
    if (typeof res === 'string') { setFlash(res); bookings.reload() }
    else setDone((d) => [...d, res])
    setBusy(0)
  }

  /** Apply one action across every row picked for it — rows that fail stay
   *  listed with their error. A check-out with an unticked deficit or
   *  excess, an unticked stay on credit, or a pay row missing its amount,
   *  method or reference, blocks the batch until the desk confirms it. */
  async function applyKind(kind: 'stay' | 'checkout') {
    const list = overdue.filter((b) => (kind === 'checkout' ? actionOf(b) === 'checkout' : isStay(actionOf(b))))
    if (!list.length) return
    if (kind === 'stay') {
      const unticked = list.filter((b) => actionOf(b) === 'credit' && !okSet.has(b.id))
      if (unticked.length) {
        setFlash(`${unticked.map((b) => b.guest_name).join(', ')} — tick the on-credit stay confirm first.`)
        return
      }
      const unready = list.filter((b) => actionOf(b) === 'pay' && !payReady(b))
      if (unready.length) {
        setFlash(`${unready.map((b) => b.guest_name).join(', ')} — enter the amount and payment method first.`)
        return
      }
    } else {
      const unsure = list.filter((b) => gap(b) !== null && !okSet.has(b.id))
      if (unsure.length) {
        setFlash(`${unsure.map((b) => b.guest_name).join(', ')} — tick the deficit / excess confirm first.`)
        return
      }
    }
    setBusy(kind === 'checkout' ? -1 : -2)
    setFlash('')
    let firstErr = ''
    const recs: DoneRec[] = []
    for (const b of list) {
      const res = await run(b)
      if (typeof res === 'string') firstErr ||= res
      else recs.push(res)
    }
    if (recs.length) setDone((d) => [...d, ...recs])
    // Failures usually mean stale rows — resync so they drop off the list.
    if (firstErr) bookings.reload()
    setFlash(firstErr)
    setBusy(0)
  }

  /** Hide the popup — a results hold or a 30-minute snooze for pending rows. */
  function dismiss() {
    if (overdue.length) setSnoozed(Date.now() + RENAG_MS)
    setHold(false)
    setDone([])
  }

  return (
    <AnimatePresence>
      {showing && (
        <NagDialog
          t={t} me={me} now={now} list={overdue} done={done}
          busy={busy} flash={flash}
          actionOf={actionOf} okSet={okSet}
          payOf={(id) => pay[id]}
          methods={methods}
          settle={settle} refundMethod={refundMethod}
          onSnooze={dismiss}
          onAction={(id, a) => {
            setAction((s) => ({ ...s, [id]: a }))
            // Picking 'Pay now' seeds the entry — the owed bill plus the
            // nights it buys — so the desk only edits what differs.
            if (a === 'pay') {
              const b = overdue.find((x) => x.id === id)
              if (b) setPay((s) => s[id] ?? { ...s, [id]: { amount: String(paySuggestion(b, now) || ''), method: methods[0]?.value ?? 'cash', ref: '' } })
            }
          }}
          onOk={(id, v) => setOkSet((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n })}
          onPay={(id, patch) => setPay((s) => ({ ...s, [id]: { ...(s[id] ?? { amount: '', method: 'cash' as PaymentMethod, ref: '' }), ...patch } }))}
          onConfirm={(b) => void confirm(b)}
          onSetAll={(a) => setAction((s) => {
            const n = { ...s }
            for (const b of overdue) {
              if (a === 'checkout') n[b.id] = 'checkout'
              else if (canProceed(b)) n[b.id] = b.proceed_nights > 0 ? 'advance' : 'credit'
            }
            return n
          })}
          onApplyKind={(k) => void applyKind(k)}
          onSettle={setSettle}
          onRefundMethod={setRefundMethod}
          onOpen={dismiss}
        />
      )}
    </AnimatePresence>
  )
}
