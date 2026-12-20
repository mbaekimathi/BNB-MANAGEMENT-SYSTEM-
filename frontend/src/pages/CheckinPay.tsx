import { motion } from 'framer-motion'
import { AlertTriangle, CreditCard, Lock, LogIn, Ticket, Wallet, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Flash, Input, Select } from '../components/hr/ui'
import { parseApiError } from '../lib/api'
import { bnb, CHECKIN_METHODS, clientKey, enabledMethods, methodNeedsRef, stayLength, useBranchProfile, type Booking, type CheckinRequest, type PaymentMethod, type TillSession, type TillStatus } from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import type { WorkspaceTheme } from '../lib/workspaces'

/** `datetime-local` value for a Date, in the browser's timezone. */
const localDT = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
const fmtD = (iso: string) => new Date(iso).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
const fmtDT = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const needsRef = methodNeedsRef

/** What the desk captures when checking in a reservation — the method, what
 *  was received, its transaction code and when it moved. `split` adds a
 *  second channel for a guest paying two ways at once (M-Pesa plus cash). */
export interface CheckinPayState {
  method: PaymentMethod | ''
  amount: string
  reference: string
  split: boolean
  method2: PaymentMethod | ''
  amount2: string
  reference2: string
  note: string
  paid_at: string
  /** Till session the money files into — the session covering Time paid when
   *  one exists, else the till open now (the open session's own id names it
   *  explicitly). Unset/'' lets the server file it. */
  till?: string
}

/** The payment row defaults to settling the whole balance now. */
export const blankCheckinPay = (due: number): CheckinPayState => ({
  method: '', amount: due > 0 ? String(due) : '', reference: '',
  split: false, method2: '', amount2: '', reference2: '',
  note: '', paid_at: localDT(new Date()),
})

/** The check-in request a filled pay state builds — `null` when the state
 *  isn't submittable: no method picked, a non-positive amount, or a channel
 *  that leaves a transaction code without one recorded. A 'later' pick sends
 *  just the marker — it carries no money. A split sends both legs. */
export function checkinPayRequest(pay: CheckinPayState): CheckinRequest | null {
  if (!pay.method) return null
  if (pay.method === 'later') return { method: 'later', note: pay.note.trim() }
  const note = pay.note.trim()
  const paid_at = pay.paid_at ? new Date(pay.paid_at).toISOString() : null
  const till = pay.till ? Number(pay.till) : undefined
  if (pay.split) {
    if (!pay.method2 || pay.method2 === 'later') return null
    const a1 = Number(pay.amount), a2 = Number(pay.amount2)
    if (!(a1 > 0) || !(a2 > 0)) return null
    const r1 = pay.reference.trim(), r2 = pay.reference2.trim()
    if ((needsRef(pay.method) && !r1) || (needsRef(pay.method2) && !r2)) return null
    return {
      payments: [
        { amount: a1, method: pay.method, reference: r1 },
        { amount: a2, method: pay.method2, reference: r2 },
      ],
      note, paid_at, till,
    }
  }
  const amount = Number(pay.amount)
  if (!(amount > 0)) return null
  const reference = pay.reference.trim()
  if (needsRef(pay.method) && !reference) return null
  return { amount, method: pay.method, reference, note, paid_at, till }
}

/** The till sessions a payment can be filed into — the open one plus the
 *  branch's recent closed ones, fetched around the paid-at time so a backdated
 *  payment offers the sessions that were running then. */
export function useTillPicks(paidAt: string | null | undefined) {
  const openQ = useApi(bnb.currentTill)
  const paidMs = paidAt ? new Date(paidAt).getTime() : NaN
  // Sessions overlapping the paid-at time — the window floored to a day so a
  // ticking "now" default doesn't refire the query every render.
  const from = new Date(Math.floor(Math.min(Number.isFinite(paidMs) ? paidMs : Date.now(), Date.now()) / 86_400_000) * 86_400_000 - 2 * 86_400_000).toISOString()
  const histQ = useApi(() => bnb.tills({ from }), [from])
  const open = openQ.data
  const sessions = (histQ.data ?? []).filter((s) => s.id !== open?.id)
  return { open, sessions, loading: !openQ.resolved || !histQ.resolved }
}

/** The session a paid-at time suggests — the one whose window held the money
 *  takes it, even while today's till is open: money dated earlier was held by
 *  that day's session, so it counts in that session's report, not today's.
 *  `''` (no pick) means the open till — also the answer when the paid time
 *  sits inside the open session's own window or between sessions. */
export function suggestTill(open: TillStatus | null, sessions: TillSession[], paidAt: string): string {
  const ms = paidAt ? new Date(paidAt).getTime() : NaN
  if (!ms || !Number.isFinite(ms)) return ''
  const hit = sessions.find(
    (s) => s.id !== open?.id && s.closed_at && ms >= new Date(s.opened_at).getTime() && ms < new Date(s.closed_at).getTime(),
  )
  return hit ? String(hit.id) : ''
}

/** Whether a paid-at time is backdated past the open till's start — the cue to
 *  offer the receptionist's-till pick (always offered while no till is open). */
export const backdated = (open: TillStatus | null, paidAt: string): boolean =>
  !open || (!!paidAt && new Date(paidAt).getTime() < new Date(open.opened_at).getTime())

/** The record stamp a payment carries when filed into `s` — the paid time
 *  clamped to just inside the session's window (mirrors the model's
 *  `TillSession.stamp_inside`, which the till report buckets on). */
export function stampInside(s: { opened_at: string; closed_at: string | null }, when: Date): Date {
  const end = s.closed_at ? new Date(s.closed_at).getTime() : Date.now()
  return new Date(Math.min(Math.max(when.getTime(), new Date(s.opened_at).getTime()), end - 1))
}

/** The till a payment files into — offered when its paid-at is backdated past
 *  the open till's start. The session that held the money is the default, so
 *  the payment counts on the day it was collected; "Current day session"
 *  stays an explicit pick (its own id) for money that genuinely sits in
 *  today's drawer. Only sessions that ran on the paid-at day are listed. */
export function TillPick({ t, open, sessions, value, onChange, required, dayIso }: {
  t: WorkspaceTheme
  /** The session open now — its option reads "Current till". */
  open: TillStatus | null
  /** Past sessions to offer — the receptionist named on each held that till. */
  sessions: TillSession[]
  value: string
  onChange: (v: string) => void
  /** No open till — a pick is compulsory only while the paid time can't file
   *  anywhere: a past time no session covered gets its day's session
   *  re-created on save, so the pick stays optional there. */
  required?: boolean
  /** The paid-at time — the list narrows to sessions running that day. */
  dayIso?: string | null
}) {
  const day = dayIso ? new Date(dayIso) : null
  const ms = day && Number.isFinite(day.getTime()) ? day.getTime() : NaN
  let shown = Number.isFinite(ms)
    ? sessions.filter((s) => {
        const d0 = new Date(day!.getFullYear(), day!.getMonth(), day!.getDate())
        const d1 = d0.getTime() + 86_400_000
        return new Date(s.opened_at).getTime() < d1
          && (s.closed_at ? new Date(s.closed_at).getTime() > d0.getTime() : true)
      })
    : sessions
  // A pick outside the day stays listed — Time paid may have moved after it.
  const picked = sessions.find((s) => String(s.id) === value)
  if (picked && !shown.includes(picked)) shown = [...shown, picked]
  const inside = (s: { opened_at: string; closed_at: string | null }) =>
    Number.isFinite(ms) && ms >= new Date(s.opened_at).getTime()
    && (s.closed_at ? ms < new Date(s.closed_at).getTime() : true)
  // No session held the paid time — a past one gets its day session
  // re-created on save, so the pick is a preference, not a requirement.
  const recreatable = !(open && inside(open)) && !sessions.some(inside) && ms <= Date.now()
  return (
    <div>
      <Select
        t={t} label="Received into" required={required && !recreatable} value={value} onChange={(e) => onChange(e.target.value)}
      >
        {open ? (
          <option value={open.id}>Current day session · {open.opened_by_name ?? 'open now'} · {fmtDT(open.opened_at)} – now</option>
        ) : (
          <option value="" disabled>Pick the receptionist's till</option>
        )}
        {shown.map((s) => (
          <option key={s.id} value={s.id}>
            {s.opened_by_name ?? 'Day session'} · {fmtDT(s.opened_at)}{s.closed_at ? ` – ${fmtDT(s.closed_at)}` : ' – now'}
          </option>
        ))}
      </Select>
      {picked && (
        <p className={`mt-1.5 px-1 text-[11px] ${t.muted}`}>
          Files into that closed till — the payment counts in its report, not the current till's.
        </p>
      )}
      {recreatable && !picked && (!open || value !== String(open.id)) && (
        <p className={`mt-1.5 px-1 text-[11px] ${t.muted}`}>
          No till ran over that time — recording re-creates the day's session and files the payment there.
        </p>
      )}
    </div>
  )
}

/** The shared check-in pay fields — one row: the channel (incl. 'Pay later'),
 *  what was received, the transaction code when the channel leaves one, and
 *  when the money moved. 'Split' adds a second channel row for a guest paying
 *  two ways at once — typing either amount settles the other to the rest of
 *  the due. Money channels only list while a till is open. */
export function CheckinPayFields({ t, due, pay, setPay, tillOpen, err }: {
  t: WorkspaceTheme
  /** What's still owed on the booking — shown as the 'Pay later' balance note. */
  due: number
  pay: CheckinPayState
  setPay: (p: CheckinPayState) => void
  tillOpen: boolean
  err?: string
}) {
  // A leg the desk hasn't typed into keeps auto-filling to the rest of the
  // due — typing either side settles the other to the remainder.
  const l1Touched = useRef(false)
  const l2Touched = useRef(false)
  const rest = (v: string) => String(Math.max(0, Math.round((due - (Number(v) || 0)) * 100) / 100))
  const legLabel = (m: PaymentMethod | '') => CHECKIN_METHODS.find((o) => o.value === m)?.label ?? 'Amount'

  /** Money channels the branch accepts — a method switched off in branch
   *  settings can't be picked here. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, CHECKIN_METHODS), [profile])

  // A pick that lands while a channel is switched off — or a caller seeding a
  // disabled method — can't stay; clear it so nothing disabled is submitted.
  useEffect(() => {
    const bad1 = pay.method !== '' && !methods.some((m) => m.value === pay.method)
    const bad2 = pay.method2 !== '' && !methods.some((m) => m.value === pay.method2)
    if (bad1 || bad2) setPay({ ...pay, method: bad1 ? '' : pay.method, method2: bad2 ? '' : pay.method2 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methods])

  // A shifting due (a top-up repricing under the form) re-balances the leg
  // the desk hasn't overridden.
  useEffect(() => {
    if (!pay.split) return
    if (!l1Touched.current) {
      const a1 = rest(pay.amount2)
      if (a1 !== pay.amount) return setPay({ ...pay, amount: a1 })
    }
    if (!l2Touched.current) {
      const a2 = rest(pay.amount)
      if (a2 !== pay.amount2) setPay({ ...pay, amount2: a2 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [due, pay.amount, pay.amount2, pay.split])

  const splitTotal = (Number(pay.amount) || 0) + (Number(pay.amount2) || 0)

  // Money paid earlier files into the session that held it — the pick shows
  // that session once the paid time falls outside the open till's window,
  // with the current till still pickable for money banked today instead.
  const tillPicks = useTillPicks(pay.method === 'later' ? null : pay.paid_at)
  const tillNeeded = pay.method !== '' && pay.method !== 'later' && backdated(tillPicks.open, pay.paid_at)
  const tillSug = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!tillNeeded) {
      tillSug.current = undefined
      if (pay.till !== undefined) setPay({ ...pay, till: undefined })
      return
    }
    const suggested = suggestTill(tillPicks.open, tillPicks.sessions, pay.paid_at)
    // Keep the desk's own pick — only re-suggest while the field still holds
    // our last suggestion (or hasn't been touched yet).
    if (pay.till === undefined || pay.till === tillSug.current) {
      tillSug.current = suggested
      if (pay.till !== suggested) setPay({ ...pay, till: suggested })
    } else {
      tillSug.current = suggested
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tillNeeded, pay.paid_at, pay.till, tillPicks.open?.id, tillPicks.sessions])

  return (
    <div>
      {tillOpen ? (
        <div className={`grid grid-cols-1 gap-3 sm:gap-4 sm:grid-cols-2`}>
          <Select
            t={t} label={pay.split ? 'Method 1' : 'Method'} value={pay.method} required
            onChange={(e) => {
              const m = e.target.value as PaymentMethod | ''
              if (m === 'later') {
                // Pay later moves no money — the row is a zero marker.
                setPay({ ...pay, method: m, amount: '0', reference: '', split: false, method2: '', amount2: '', reference2: '' })
              } else {
                setPay({
                  ...pay, method: m,
                  // Leaving 'later' restores the full balance as the default.
                  amount: pay.method === 'later' ? String(due) : pay.amount,
                  // Switching to cash drops the reference — cash leaves no code.
                  reference: m === 'cash' ? '' : pay.reference,
                })
              }
            }}
          >
            <option value="" disabled>Pick a method</option>
            {methods.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Input
            t={t} label={pay.split ? `${legLabel(pay.method)} amount` : 'Amount received'} type="number" min={0} step="0.01" required={pay.method !== '' && pay.method !== 'later'}
            value={pay.amount}
            onChange={(e) => {
              l1Touched.current = true
              const next = { ...pay, amount: e.target.value }
              if (pay.split && !l2Touched.current) next.amount2 = rest(e.target.value)
              setPay(next)
            }}
            disabled={pay.method === 'later' || pay.method === ''}
          />
          {pay.method === 'later' ? (
            <p className={`px-3 py-2.5 text-xs sm:col-span-2 ${t.radius} ${t.chip}`}>
              Nothing collected now — the {formatMoney(due)} balance stays on the bill and the guest settles it progressively.
            </p>
          ) : (
            <>
              {pay.method !== '' && pay.method !== 'cash' && (
                <Input
                  t={t} label={needsRef(pay.method) ? (pay.split ? 'Reference 1' : 'Reference') : (pay.split ? 'Reference 1 (optional)' : 'Reference (optional)')} required={needsRef(pay.method)}
                  value={pay.reference}
                  onChange={(e) => setPay({ ...pay, reference: e.target.value.toUpperCase() })}
                  placeholder="Transaction / M-Pesa code" autoComplete="off"
                />
              )}
              <Input
                t={t} label="Time paid" type="datetime-local"
                value={pay.paid_at} onChange={(e) => setPay({ ...pay, paid_at: e.target.value })}
              />
              {tillNeeded && (
                <div className="sm:col-span-2">
                  <TillPick
                    t={t} open={tillPicks.open} sessions={tillPicks.sessions}
                    value={pay.till ?? ''} onChange={(v) => setPay({ ...pay, till: v })}
                    required={!tillPicks.open} dayIso={pay.paid_at}
                  />
                </div>
              )}
            </>
          )}
          {pay.method !== '' && pay.method !== 'later' && (
            <label className={`flex cursor-pointer items-center gap-2.5 px-3 py-2.5 text-xs font-semibold sm:col-span-2 ${t.radius} ${t.chip}`}>
              <input
                type="checkbox" checked={pay.split}
                onChange={(e) => {
                  const split = e.target.checked
                  l2Touched.current = false
                  setPay({
                    ...pay, split,
                    method2: '', reference2: '',
                    amount2: split ? rest(pay.amount) : '',
                  })
                }}
                className="size-4 shrink-0 accent-sky-600"
              />
              Split across two methods — e.g. M-Pesa + cash
            </label>
          )}
          {pay.split && pay.method !== 'later' && (
            <>
              <Select
                t={t} label="Method 2" value={pay.method2} required
                onChange={(e) => {
                  const m = e.target.value as PaymentMethod | ''
                  setPay({ ...pay, method2: m, reference2: m === 'cash' ? '' : pay.reference2 })
                }}
              >
                <option value="" disabled>Pick a method</option>
                {methods.filter((o) => o.value !== 'later').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
              <Input
                t={t} label={`${legLabel(pay.method2)} amount`} type="number" min={0} step="0.01" required
                value={pay.amount2}
                onChange={(e) => {
                  l2Touched.current = true
                  const next = { ...pay, amount2: e.target.value }
                  if (!l1Touched.current) next.amount = rest(e.target.value)
                  setPay(next)
                }}
                disabled={pay.method2 === ''}
              />
              {pay.method2 !== '' && pay.method2 !== 'cash' && (
                <Input
                  t={t} label={needsRef(pay.method2) ? 'Reference 2' : 'Reference 2 (optional)'} required={needsRef(pay.method2)}
                  value={pay.reference2}
                  onChange={(e) => setPay({ ...pay, reference2: e.target.value.toUpperCase() })}
                  placeholder="Transaction / M-Pesa code" autoComplete="off"
                />
              )}
              {splitTotal !== due && (
                <p className={`px-3 py-2.5 text-xs sm:col-span-2 ${t.radius} ${t.chip}`}>
                  {splitTotal < due
                    ? `${formatMoney(splitTotal)} collected now — ${formatMoney(due - splitTotal)} stays on the bill.`
                    : `${formatMoney(splitTotal)} collected — ${formatMoney(splitTotal - due)} over the bill, held as advance.`}
                </p>
              )}
            </>
          )}
          <Input
            t={t} label="Note (optional)"
            value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })}
            placeholder="e.g. paid through a relative" autoComplete="off" maxLength={200}
          />
        </div>
      ) : (
        <p className={`flex items-center gap-2 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
          <Lock className={`size-3.5 shrink-0 ${t.muted}`} />
          The till is closed — no money can be collected. The guest can still check in and settle the {formatMoney(due)} balance later.
        </p>
      )}
      <Flash message={err ?? ''} tone="red" />
    </div>
  )
}

/** Checking in a reservation through the pay form — the desk records what the
 *  guest pays on arrival (or marks the whole bill pay-later) before the room
 *  is theirs. House-held client credit on their account can settle onto the
 *  bill in the same step. */
export function CheckinPayDialog({ t, b, credit, onClose, onDone }: {
  t: WorkspaceTheme
  /** The reserved booking being checked in — a room must be allocated already. */
  b: Booking
  /** The client's outstanding house-held credit — fetched here when not given. */
  credit?: number
  onClose: () => void
  onDone: (next: Booking) => void
}) {
  const tills = useApi(bnb.currentTill)
  // The prop wins when the caller already knows the client's credit; the
  // rollup-key lookup fills it in otherwise.
  const creditQ = useApi(() => bnb.clientCredit(clientKey(b)))
  const due = Math.max(0, Number(b.balance))
  const [applyCredit, setApplyCredit] = useState(true)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const tillOpen = tills.data != null
  const creditTotal = credit ?? Number(creditQ.data?.total ?? 0)
  // Flagged on their account — a balance still owed on an earlier stay the
  // client checked out of on credit. The check-in goes ahead; the desk is told.
  const owedTotal = Number(creditQ.data?.owed ?? 0)
  /** What the arrival collection actually asks for — the bill net of the
   *  credit the desk opted in, which settles first. */
  const collectDue = Math.max(0, due - (applyCredit ? creditTotal : 0))
  const [pay, setPayRaw] = useState<CheckinPayState>(() => blankCheckinPay(collectDue))
  /** The default amount tracks `collectDue` until the desk types over it. */
  const amtTouched = useRef(false)
  const setPay = (p: CheckinPayState) => {
    if (p.amount !== pay.amount) amtTouched.current = true
    setPayRaw(p)
  }
  // The credit lookup lands after mount — the untouched default keeps pace
  // with what still collects once the credit settles.
  useEffect(() => {
    setPayRaw((p) => (amtTouched.current || p.method === 'later' ? p : { ...p, amount: collectDue > 0 ? String(collectDue) : '' }))
  }, [collectDue])
  // A bill the credit covers whole skips the pay form — nothing to collect.
  const collectable = collectDue > 0
  const ready = !collectable || !tillOpen
    ? true
    : checkinPayRequest(pay) !== null

  async function confirm() {
    if (!ready || busy) return
    setBusy(true)
    setErr('')
    try {
      const req = collectable && tillOpen ? checkinPayRequest(pay) : null
      // A closed till can't take money — the check-in goes through pay-later.
      let next = (await bnb.checkinBooking(b.id, req ?? (collectable ? { method: 'later' as PaymentMethod } : {}))).booking
      // Their house-held credit settles onto the bill when the desk opted it in.
      if (applyCredit && creditTotal > 0) {
        try {
          next = (await bnb.redeemCredit(b.id)).booking
        } catch { /* The check-in stands — the credit stays redeemable. */ }
      }
      onDone(next)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Check ${b.guest_name} in`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <LogIn className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Check in</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* The stay as reserved — the bill and what's already settled on it. */}
          <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <span className="font-semibold">{b.room_name ?? 'No room reserved'}</span>
            <span className={t.muted}>{fmtD(b.start)} → {fmtD(b.end)}</span>
            <span className={t.muted}>{stayLength(b)}</span>
            <span className={t.muted}>{b.guests} {b.guests === 1 ? 'guest' : 'guests'}</span>
          </div>
          <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <span className={t.muted}>Bill {formatMoney(b.bill)}</span>
            {Number(b.paid) > 0 && <span className={t.muted}><Wallet className="mr-1 inline size-3" />prepaid {formatMoney(b.paid)}</span>}
            <span className={`font-semibold ${due > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
              {due > 0 ? `Due ${formatMoney(due)}` : 'Settled'}
            </span>
          </div>

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>
              <CreditCard className="mr-1 inline size-3.5" /> Payment — collect on arrival
            </legend>
            {collectable ? (
              <CheckinPayFields t={t} due={collectDue} pay={pay} setPay={setPay} tillOpen={tillOpen} />
            ) : (
              <p className={`flex items-center gap-2 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                <Wallet className={`size-3.5 shrink-0 ${t.muted}`} />
                {due > 0
                  ? 'The credit on their account covers the bill — nothing left to collect, the guest just takes the room.'
                  : 'Fully settled ahead — nothing left to collect, the guest just takes the room.'}
              </p>
            )}
          </section>

          {creditTotal > 0 && (
            <label className={`flex cursor-pointer items-start gap-2.5 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              <input
                type="checkbox" checked={applyCredit} onChange={(e) => setApplyCredit(e.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-sky-600"
              />
              <span>
                <span className="block font-semibold text-sky-700 dark:text-sky-300">
                  <Ticket className="mr-1 inline size-3.5" /> {formatMoney(creditTotal)} advance credit on their account
                </span>
                <span className={`mt-0.5 block ${t.muted}`}>
                  Money the house held from an earlier stay — it settles onto this bill as a voucher payment, no money moves.
                </span>
              </span>
            </label>
          )}
          {owedTotal > 0 && (
            <p className={`flex items-start gap-2.5 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
              <span>
                <span className="block font-semibold text-amber-700 dark:text-amber-300">
                  {b.guest_name.split(' ')[0]} still owes {formatMoney(owedTotal)} — checked out on credit last time
                </span>
                <span className={`mt-0.5 block ${t.muted}`}>
                  The balance stays on their account — collect it from their client portal.
                </span>
              </span>
            </p>
          )}
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Not yet</Button>
          <Button t={t} busy={busy} disabled={!ready || tills.loading} onClick={() => void confirm()}>
            <LogIn className="size-4" /> Check in{pay.method === 'later' || !tillOpen ? ' — pays later' : ''}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}
