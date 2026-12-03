import { AnimatePresence, motion } from 'framer-motion'
import { AlarmClock, AlertTriangle, CheckCircle2, LogOut, Timer, X } from 'lucide-react'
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
 *  to settle a departure before the nag popup starts asking whether each
 *  guest left or is staying on their advance. */
const GRACE_MS = 60 * 60_000
/** How often a dismissed nag comes back — until every overdue stay is confirmed. */
const RENAG_MS = 30 * 60_000
/** How long confirmed results stay up before the popup closes itself. */
const RESULT_MS = 4_000

/** What the desk picks per row — 'advance' spends the held money on the
 *  nights owed, or keeps the guest in house on credit when there's none,
 *  and pushes the deadline out; 'checkout' closes the stay. */
type NagAction = 'advance' | 'checkout'
/** A confirmed row — the updated booking plus the outcome line the popup shows. */
type DoneRec = { b: Booking; text: string }

const methodLabel = (m: PaymentMethod) => PAYMENT_METHODS.find((x) => x.value === m)?.label ?? m

const selectCls = (t: WorkspaceTheme) =>
  `h-8 bg-transparent px-2 text-xs outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`

/** The outcome line a confirmed row shows — what the confirm actually did. */
function resultText(kind: NagAction, before: Booking, after: Booking, settle: 'keep' | 'refund', refundMethod: PaymentMethod): string {
  if (kind === 'advance') {
    const n = Math.round((new Date(after.end).getTime() - new Date(before.end).getTime()) / 86_400_000)
    const left = Number(after.held)
    const owed = Number(after.due)
    const tail = left > 0 ? ` · ${formatMoney(left)} still held` : owed > 0 ? ` · ${formatMoney(owed)} due on the account` : ''
    return `Proceeds to ${formatDate(after.end)} ${fmtTime(after.end)} — ${n} ${n === 1 ? 'night' : 'nights'} ${before.proceed_nights > 0 ? 'on the advance' : 'on credit'}${tail}`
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

const overdueFor = (end: string, now: number) => {
  const ms = now - new Date(end).getTime()
  const h = Math.floor(ms / 3_600_000)
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h overdue` : h >= 1 ? `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m overdue` : `${Math.floor(ms / 60_000)} min overdue`
}

/** One overdue guest in the nag popup — a bold room badge and the guest's
 *  name linked to their portal, how overdue they are, what their money
 *  looks like, the stay-on/check-out choice, and the confirm button. A
 *  check-out that leaves a deficit or an excess, and a stay-on the held
 *  money can't cover, needs the tick first. */
function NagRow({ t, me, b, now, busy, action, ok, settle, refundMethod, onAction, onOk, onConfirm }: {
  t: WorkspaceTheme
  me: Employee
  b: Booking
  now: number
  busy: number
  action: NagAction
  ok: boolean
  settle: 'keep' | 'refund'
  refundMethod: PaymentMethod
  onAction: (id: number, a: NagAction) => void
  onOk: (id: number, v: boolean) => void
  onConfirm: (b: Booking) => void
}) {
  const portal = `${clientPath(me.role)}/${encodeURIComponent(clientKey(b))}`
  const covers = b.proceed_nights
  const onCredit = action === 'advance' && covers === 0 && canProceed(b)
  const g = gap(b)
  const needsOk = (action === 'checkout' && g !== null) || onCredit
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1 py-2.5">
      <Link
        to={portal} title={`Open ${b.guest_name}'s portal`}
        className={`grid h-10 min-w-10 shrink-0 place-items-center px-2 text-sm font-bold ${t.radius} ${t.iconBox}`}
      >
        {b.room_name ?? '—'}
      </Link>
      <Link to={portal} title={`Open ${b.guest_name}'s portal`} className="group min-w-0 flex-1 basis-36">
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
      <div className="flex min-w-0 items-center gap-2 max-sm:w-full sm:ml-auto">
        {canProceed(b) && (
          <select
            value={action}
            onChange={(e) => onAction(b.id, e.target.value as NagAction)}
            disabled={busy !== 0}
            aria-label={`${b.guest_name} — keep them in house or check out`}
            className={`min-w-0 flex-1 sm:flex-none ${selectCls(t)}`}
          >
            <option value="advance">
              {covers > 0
                ? `Advance ${covers} ${covers === 1 ? 'night' : 'nights'}`
                : `Proceed ${boundaryNights(b, now)} ${boundaryNights(b, now) === 1 ? 'night' : 'nights'} on credit`}
            </option>
            <option value="checkout">Check out</option>
          </select>
        )}
        <Button
          t={t} busy={busy === b.id} disabled={busy !== 0 || (needsOk && !ok)}
          title={needsOk && !ok ? (onCredit ? 'Confirm the on-credit stay first' : 'Confirm the deficit or excess first') : undefined}
          onClick={() => onConfirm(b)} className="h-8 shrink-0 px-2.5"
        >
          {action === 'advance' ? <><Timer className="size-3.5" /> Proceed</> : <><LogOut className="size-3.5" /> Check out</>}
        </Button>
      </div>
      {needsOk && (
        <label className="flex w-full cursor-pointer items-center gap-2">
          <input
            type="checkbox" checked={ok} disabled={busy !== 0}
            onChange={(e) => onOk(b.id, e.target.checked)}
            className="size-3.5 shrink-0 accent-rose-500"
          />
          <span className={`text-[11px] font-medium ${onCredit || g?.kind === 'deficit' ? 'text-rose-500' : 'text-sky-600 dark:text-sky-300'}`}>
            {onCredit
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

/** The nag popup itself — every overdue stay in one list. Closing it only
 *  snoozes for `RENAG_MS`; it comes back until every row is confirmed. */
function NagDialog({ t, me, now, list, done, busy, flash, actionOf, okSet, settle, refundMethod, onSnooze, onAction, onOk, onConfirm, onSetAll, onApplyKind, onSettle, onRefundMethod }: {
  t: WorkspaceTheme
  me: Employee
  now: number
  list: Booking[]
  done: DoneRec[]
  busy: number
  flash: string
  actionOf: (b: Booking) => NagAction
  okSet: ReadonlySet<number>
  settle: 'keep' | 'refund'
  refundMethod: PaymentMethod
  onSnooze: () => void
  onAction: (id: number, a: NagAction) => void
  onOk: (id: number, v: boolean) => void
  onConfirm: (b: Booking) => void
  onSetAll: (a: NagAction) => void
  onApplyKind: (a: NagAction) => void
  onSettle: (v: 'keep' | 'refund') => void
  onRefundMethod: (v: PaymentMethod) => void
}) {
  const advCount = list.filter((b) => actionOf(b) === 'advance').length
  const coCount = list.length - advCount
  const heldTotal = list.reduce((s, b) => s + Number(b.held), 0)
  /** Any row being checked out with money held needs the settle choice. */
  const settleNeeded = list.some((b) => actionOf(b) === 'checkout' && Number(b.held) > 0)
  return (
    <motion.div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <button type="button" aria-label="Remind me in 30 minutes" onClick={onSnooze} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true"
        aria-label="Guests past checkout — advance or check out"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-2xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <AlarmClock className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`text-base ${t.heading}`}>Past checkout — confirm</h3>
              <p className={`text-xs ${t.muted}`}>
                Keep each guest in house — on their advance or on credit — or check them out.
              </p>
            </div>
          </div>
          <button type="button" onClick={onSnooze} aria-label="Remind me in 30 minutes" title="Remind me in 30 minutes" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <ul className="max-h-[min(20rem,55dvh)] divide-y divide-slate-900/10 overflow-y-auto px-5 py-1 dark:divide-white/10">
          {list.map((b) => (
            <NagRow
              key={b.id} t={t} me={me} b={b} now={now}
              busy={busy}
              action={actionOf(b)}
              ok={okSet.has(b.id)}
              settle={settle} refundMethod={refundMethod}
              onAction={onAction} onOk={onOk} onConfirm={onConfirm}
            />
          ))}
          {done.map((rec) => <DoneRow key={`done-${rec.b.id}`} t={t} rec={rec} />)}
        </ul>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 dark:border-white/10">
          {list.length > 0 && (
            <>
              <p className={`text-[11px] ${t.muted}`}>
                {advCount} to advance · {coCount} to check out{heldTotal > 0 ? ` — ${formatMoney(heldTotal)} held across the list` : ''}
                <span className="mx-1.5">·</span>
                <span>Set all:</span>
                <button type="button" onClick={() => onSetAll('advance')} disabled={busy !== 0} className="mx-1 font-semibold underline underline-offset-2 hover:opacity-80 disabled:opacity-40">advance</button>
                <button type="button" onClick={() => onSetAll('checkout')} disabled={busy !== 0} className="font-semibold underline underline-offset-2 hover:opacity-80 disabled:opacity-40">check out</button>
              </p>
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
            </>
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
                  <Button t={t} busy={busy === -2} disabled={busy !== 0 || advCount === 0} onClick={() => onApplyKind('advance')}>
                    <Timer className="size-4" /> Advance {advCount}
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
 *  nights owed and the deadline moves, or the nights accrue on credit
 *  when there's no advance to spend — or to check out. A check-out that
 *  leaves the guest with a deficit (still owing) or an excess (advance
 *  held), and a stay-on-credit, needs its tick confirmed first; the
 *  keep/refund settle choice decides where an excess goes. Per-row
 *  buttons apply one guest, the footer buttons apply every row picked
 *  for that action at once. A confirmed row lists what happened — the
 *  popup holds on those results a few seconds, then closes. Dismissing
 *  only snoozes 30 minutes; it re-pops until every overdue stay is
 *  confirmed. */
export function DepartureNags({ t, me }: { t: WorkspaceTheme; me: Employee }) {
  const bookings = useApi(() => bnb.bookings({ status: 'occupied' }))
  const now = useNow(30_000).getTime()
  const [snoozed, setSnoozed] = useState(0)
  const [busy, setBusy] = useState(0) // booking id confirming, -1 check-outs, -2 advances
  const [flash, setFlash] = useState('')
  const [settle, setSettle] = useState<'keep' | 'refund'>('keep')
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash')
  /** Per-row picked action — rows not in the map default to advance when
   *  their held money covers a night, check-out otherwise. */
  const [action, setAction] = useState<Record<number, NagAction>>({})
  /** Rows whose deficit/excess the desk has ticked confirmed. */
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

  const actionOf = (b: Booking): NagAction => action[b.id] ?? (b.proceed_nights > 0 ? 'advance' : 'checkout')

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

  /** Drop a finished row's picked action and tick. */
  const prune = (id: number) => {
    setAction((a) => { const n = { ...a }; delete n[id]; return n })
    setOkSet((s) => { const n = new Set(s); n.delete(id); return n })
  }

  async function run(b: Booking): Promise<DoneRec | string> {
    const kind = actionOf(b)
    try {
      const next = kind === 'advance'
        ? await bnb.proceedBooking(b.id, b.proceed_nights > 0 ? undefined : { credit: true })
        : await bnb.checkoutBooking(b.id, checkoutBody())
      apply(next)
      prune(b.id)
      return { b: next, text: resultText(kind, b, next, settle, refundMethod) }
    } catch (err) {
      // A refusal usually means the row was stale — already confirmed or
      // checked out elsewhere; resync so it drops instead of nagging again.
      return `${b.guest_name}: ${parseApiError(err).message}`
    }
  }

  async function confirm(b: Booking) {
    setBusy(b.id)
    setFlash('')
    const res = await run(b)
    if (typeof res === 'string') { setFlash(res); bookings.reload() }
    else setDone((d) => [...d, res])
    setBusy(0)
  }

  /** Apply one action across every row picked for it — rows that fail stay
   *  listed with their error. A check-out with an unticked deficit or
   *  excess, or an unticked stay-on-credit, blocks the batch until the
   *  desk confirms it. */
  async function applyKind(kind: NagAction) {
    const list = overdue.filter((b) => actionOf(b) === kind)
    if (!list.length) return
    const unsure = list.filter(
      (b) => (kind === 'checkout' ? gap(b) !== null : b.proceed_nights === 0) && !okSet.has(b.id))
    if (unsure.length) {
      setFlash(
        `${unsure.map((b) => b.guest_name).join(', ')} — tick the ${
          kind === 'checkout' ? 'deficit / excess' : 'on-credit stay'} confirm first.`)
      return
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
          settle={settle} refundMethod={refundMethod}
          onSnooze={dismiss}
          onAction={(id, a) => setAction((s) => ({ ...s, [id]: a }))}
          onOk={(id, v) => setOkSet((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n })}
          onConfirm={(b) => void confirm(b)}
          onSetAll={(a) => setAction((s) => {
            const n = { ...s }
            for (const b of overdue) if (a === 'checkout' || canProceed(b)) n[b.id] = a
            return n
          })}
          onApplyKind={(k) => void applyKind(k)}
          onSettle={setSettle}
          onRefundMethod={setRefundMethod}
        />
      )}
    </AnimatePresence>
  )
}
