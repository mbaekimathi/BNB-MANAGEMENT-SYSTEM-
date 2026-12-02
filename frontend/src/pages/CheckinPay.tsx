import { motion } from 'framer-motion'
import { AlertTriangle, CreditCard, Lock, LogIn, Ticket, Wallet, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, Input, Select } from '../components/hr/ui'
import { parseApiError } from '../lib/api'
import { bnb, CHECKIN_METHODS, clientKey, stayLength, type Booking, type CheckinRequest, type PaymentMethod } from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import type { WorkspaceTheme } from '../lib/workspaces'

/** `datetime-local` value for a Date, in the browser's timezone. */
const localDT = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
const fmtD = (iso: string) => new Date(iso).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })

/** Cash moves no paper trail; card/mobile/bank payments do — their transaction
 *  code is compulsory. 'other' keeps it optional. */
const needsRef = (m: PaymentMethod | '') => m === 'mpesa' || m === 'visa' || m === 'bank'

/** What the desk captures when checking in a reservation — the method, what
 *  was received, its transaction code and when it moved. */
export interface CheckinPayState {
  method: PaymentMethod | ''
  amount: string
  reference: string
  note: string
  paid_at: string
}

/** The payment row defaults to settling the whole balance now. */
export const blankCheckinPay = (due: number): CheckinPayState => ({
  method: '', amount: due > 0 ? String(due) : '', reference: '', note: '', paid_at: localDT(new Date()),
})

/** The check-in request a filled pay state builds — `null` when the state
 *  isn't submittable: no method picked, a non-positive amount, or a channel
 *  that leaves a transaction code without one recorded. A 'later' pick sends
 *  just the marker — it carries no money. */
export function checkinPayRequest(pay: CheckinPayState): CheckinRequest | null {
  if (!pay.method) return null
  if (pay.method === 'later') return { method: 'later', note: pay.note.trim() }
  const amount = Number(pay.amount)
  if (!(amount > 0)) return null
  const reference = pay.reference.trim()
  if (needsRef(pay.method) && !reference) return null
  return {
    amount, method: pay.method, reference, note: pay.note.trim(),
    paid_at: pay.paid_at ? new Date(pay.paid_at).toISOString() : null,
  }
}

/** The shared check-in pay fields — one row: the channel (incl. 'Pay later'),
 *  what was received, the transaction code when the channel leaves one, and
 *  when the money moved. Money channels only list while a till is open. */
export function CheckinPayFields({ t, due, pay, setPay, tillOpen, err }: {
  t: WorkspaceTheme
  /** What's still owed on the booking — shown as the 'Pay later' balance note. */
  due: number
  pay: CheckinPayState
  setPay: (p: CheckinPayState) => void
  tillOpen: boolean
  err?: string
}) {
  return (
    <div>
      {tillOpen ? (
        <div className={`grid gap-3 sm:gap-4 sm:grid-cols-2`}>
          <Select
            t={t} label="Method" value={pay.method} required
            onChange={(e) => {
              const m = e.target.value as PaymentMethod | ''
              if (m === 'later') {
                // Pay later moves no money — the row is a zero marker.
                setPay({ ...pay, method: m, amount: '0', reference: '' })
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
            {CHECKIN_METHODS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Input
            t={t} label="Amount received" type="number" min={0} step="0.01" required={pay.method !== '' && pay.method !== 'later'}
            value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })}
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
                  t={t} label={needsRef(pay.method) ? 'Reference' : 'Reference (optional)'} required={needsRef(pay.method)}
                  value={pay.reference}
                  onChange={(e) => setPay({ ...pay, reference: e.target.value.toUpperCase() })}
                  placeholder="Transaction / M-Pesa code" autoComplete="off"
                />
              )}
              <Input
                t={t} label="Time paid" type="datetime-local"
                value={pay.paid_at} onChange={(e) => setPay({ ...pay, paid_at: e.target.value })}
              />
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
      {err && <p className="mt-2 text-[11px] text-rose-500">{err}</p>}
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
  const tills = useApi(() => bnb.tills({ open: '1' }))
  // The prop wins when the caller already knows the client's credit; the
  // rollup-key lookup fills it in otherwise.
  const creditQ = useApi(() => bnb.clientCredit(clientKey(b)))
  const due = Math.max(0, Number(b.balance))
  const [pay, setPay] = useState<CheckinPayState>(() => blankCheckinPay(due))
  const [applyCredit, setApplyCredit] = useState(true)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const tillOpen = (tills.data ?? []).some((s) => s.status === 'open')
  const creditTotal = credit ?? Number(creditQ.data?.total ?? 0)
  // Flagged on their account — a balance still owed on an earlier stay the
  // client checked out of on credit. The check-in goes ahead; the desk is told.
  const owedTotal = Number(creditQ.data?.owed ?? 0)
  // A settled bill skips the pay form — there's simply nothing to collect.
  const collectable = due > 0
  const ready = !collectable || !tillOpen
    ? true
    : checkinPayRequest(pay) !== null

  async function confirm() {
    if (!ready) return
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
      window.location.reload()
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
              <CheckinPayFields t={t} due={due} pay={pay} setPay={setPay} tillOpen={tillOpen} />
            ) : (
              <p className={`flex items-center gap-2 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                <Wallet className={`size-3.5 shrink-0 ${t.muted}`} />
                Fully settled ahead — nothing left to collect, the guest just takes the room.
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
          {err && <p className={`px-3 py-2.5 text-xs text-rose-500 ${t.radius} ${t.chip}`}>{err}</p>}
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
