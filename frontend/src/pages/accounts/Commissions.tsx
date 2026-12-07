import { AnimatePresence } from 'framer-motion'
import { Award, Banknote, CheckCircle2, Gift, Hourglass, Users, Wallet } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Button, Empty, ErrorNote, Flash, Input, Loading, Panel, Pill, Select, Stat, type Tone } from '../../components/hr/ui'
import { parseApiError, type FieldErrors } from '../../lib/api'
import { bnb, enabledMethods, PAYMENT_METHODS, useBranchProfile, validMethod, type ExpenseMethod, type Referral, type ReferralMaturity } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import { Dialog, DialogFooter, TillGateDialog } from './Dialog'
import type { AccountPageProps } from './types'

const MATURITY_TONE: Record<ReferralMaturity, Tone> = { partial: 'amber', matured: 'blue', void: 'red' }

const fmtDT = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Commission still payable on a voucher — matured minus what's been paid out. */
const outstanding = (r: Referral) => Math.max(0, Number(r.matured) - Number(r.paid_out))

export default function Commissions({ t, me }: AccountPageProps) {
  const { data, error, loading, reload, setData } = useApi(() => bnb.referrals({ limit: 500 }))
  const tills = useApi(bnb.currentTill)
  const [payFor, setPayFor] = useState<Referral | null>(null)
  const [gate, setGate] = useState(false)
  const [flash, setFlash] = useState({ text: '', bad: false })

  const rows = data ?? []
  const totals = {
    matured: rows.filter((r) => r.maturity === 'matured').length,
    redeemed: rows.filter((r) => r.redeemed_at).length,
    earned: rows.reduce((s, r) => s + Number(r.matured), 0),
    paidOut: rows.reduce((s, r) => s + Number(r.paid_out), 0),
    outstanding: rows.reduce((s, r) => s + outstanding(r), 0),
  }

  /** Payouts land in the open till — receptionists can only pay from their own session. */
  const open = tills.data
  const mine = !!open && (me.role !== 'branch_receptionist' || open.opened_by === me.id)

  function openPay(r: Referral) {
    setFlash({ text: '', bad: false })
    if (!tills.resolved) return
    if (mine) setPayFor(r)
    else setGate(true)
  }

  function paid(next: Referral, amount: number) {
    setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
    setPayFor(null)
    setFlash({ text: `${formatMoney(amount)} paid to ${next.referrer_name} — ${formatMoney(outstanding(next))} still outstanding on ${next.voucher_code}.`, bad: false })
  }

  const thCls = `px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider ${t.muted}`

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-4">
        <Stat t={t} i={0} icon={Award} label="Commission matured" value={data ? formatMoney(totals.earned) : '—'} hint="earned from client payments" />
        <Stat t={t} i={1} icon={Wallet} label="Paid out" value={data ? formatMoney(totals.paidOut) : '—'} hint="handed to referrers" />
        <Stat t={t} i={2} icon={Hourglass} label="Outstanding" value={data ? formatMoney(totals.outstanding) : '—'} hint="matured, still owed" />
        <Stat t={t} i={3} icon={CheckCircle2} label="Gifts redeemed" value={data ? totals.redeemed : '—'} />
      </div>

      <Panel t={t} title="Commissions & gifts — generated automatically" actions={<Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />}>
        {error ? (
          <ErrorNote t={t} message={error} onRetry={reload} />
        ) : loading ? (
          <Loading t={t} />
        ) : !rows.length ? (
          <Empty
            t={t}
            icon={Users}
            title="No commissions or gifts yet"
            text="When a new client names a referrer, a gift voucher is generated here automatically — its commission matures as the client pays."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[58rem] text-left text-xs">
              <thead>
                <tr>
                  <th className={thCls}>Voucher</th>
                  <th className={`${thCls} text-right`}>Gift value</th>
                  <th className={thCls}>Earned by (referrer)</th>
                  <th className={thCls}>Referred client</th>
                  <th className={thCls}>Created</th>
                  <th className={`${thCls} text-right`}>Client paid</th>
                  <th className={thCls}>Maturity</th>
                  <th className={`${thCls} text-right`}>Matured</th>
                  <th className={`${thCls} text-right`}>Paid out</th>
                  <th className={`${thCls} text-right`}>Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const due = outstanding(r)
                  return (
                    <tr key={r.id} className="border-t border-slate-900/5 dark:border-white/5">
                      <td className="px-3 py-2.5 font-mono font-medium">{r.voucher_code}</td>
                      <td className="px-3 py-2.5 text-right font-medium">{formatMoney(r.commission)}</td>
                      <td className="px-3 py-2.5">
                        <span className="block text-sm font-medium">{r.referrer_name}</span>
                        <span className={t.muted}>{r.referrer_phone}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="block">{r.guest_name}</span>
                        <span className={t.muted}>{r.room_name ?? '—'} · {r.booking_status_label}</span>
                      </td>
                      <td className={`px-3 py-2.5 ${t.muted}`}>{formatDate(r.created_at)}</td>
                      <td className="px-3 py-2.5 text-right">
                        <span className="block font-medium">{formatMoney(r.paid)}</span>
                        <span className={t.muted}>of {formatMoney(r.billed)}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        <Pill tone={MATURITY_TONE[r.maturity]}>{r.maturity_label}</Pill>
                        {r.maturity !== 'void' && (
                          <span className={`mt-1 block ${t.muted}`}>{Number(r.days_matured)} of {r.days_total} days</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold text-fuchsia-600 dark:text-fuchsia-300">{formatMoney(r.matured)}</td>
                      <td className="px-3 py-2.5 text-right">
                        <span className="block font-medium">{formatMoney(r.paid_out)}</span>
                        {r.redeemed_at && <span className={t.muted}>voucher redeemed {fmtDT(r.redeemed_at)}</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {due > 0 ? (
                          <Button t={t} className="h-7 px-2.5 text-[11px]" onClick={() => openPay(r)}>
                            <Banknote className="size-3.5" /> Pay {formatMoney(due)}
                          </Button>
                        ) : (
                          <Pill tone={r.maturity === 'void' ? 'red' : Number(r.matured) > 0 ? 'green' : 'slate'}>
                            {r.maturity === 'void' ? 'Void' : Number(r.matured) > 0 ? 'Settled' : 'Not matured'}
                          </Pill>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && (
          <p className={`mt-3 text-[11px] ${t.muted}`}>
            Commission matures as the client pays for the room while they're in house — paying for one day matures one day's commission — and stops earning at checkout. Pay the referrer from here; each payout is recorded as an expense on the open till.
          </p>
        )}
      </Panel>

      <AnimatePresence>
        {payFor && (
          <PayDialog t={t} referral={payFor} onClose={() => setPayFor(null)} onPaid={paid} />
        )}
        {gate && (
          <TillGateDialog t={t} onClose={() => setGate(false)} owner={open && me.role === 'branch_receptionist' ? open.opened_by_name : null} />
        )}
      </AnimatePresence>
    </>
  )
}

/** The payout popup — pick the channel, type the amount (up to the outstanding
 *  matured commission), hand the referrer their money. */
function PayDialog({ t, referral: r, onClose, onPaid }: {
  t: AccountPageProps['t']
  referral: Referral
  onClose: () => void
  onPaid: (next: Referral, amount: number) => void
}) {
  const due = outstanding(r)
  const [method, setMethod] = useState<ExpenseMethod>('cash')
  /** Payout channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker and can't be paid out through it.
   *  Withdrawal is a collection channel only — payouts can't leave through it. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, PAYMENT_METHODS).filter((m) => m.value !== 'withdrawal'), [profile])
  const picked = validMethod(methods, method) as ExpenseMethod
  const [amount, setAmount] = useState(due.toFixed(2))
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setErrors({})
    const amt = Number(amount)
    if (!(amt > 0)) return setMessage('Enter an amount more than zero.')
    if (amt > due) return setMessage(`Only ${formatMoney(due)} has matured and is still unpaid.`)
    setBusy(true)
    setMessage('')
    try {
      const next = await bnb.payReferral(r.id, { amount: amt, method: picked })
      onPaid(next, amt)
    } catch (err) {
      const p = parseApiError(err)
      setErrors(p.fields)
      setMessage(p.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      t={t} icon={Gift} title={`Pay commission · ${r.voucher_code}`}
      text={`${r.referrer_name} — ${formatMoney(r.matured)} matured, ${formatMoney(due)} outstanding`}
      onClose={onClose} onSubmit={(e) => void submit(e)}
      footer={<DialogFooter t={t} message={message} onClose={onClose} busy={busy} submitLabel="Pay commission" />}
    >
      <div className="flex flex-col gap-3 overflow-y-auto px-5 py-5">
        <Select t={t} label="Payment method" value={picked} onChange={(e) => setMethod(e.target.value as ExpenseMethod)} error={errors.method}>
          {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </Select>
        <Input
          t={t} label="Amount" type="number" min="0.01" max={due} step="0.01" required autoFocus
          value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" error={errors.amount}
        />
        <p className={`text-[11px] leading-snug ${t.muted}`}>
          {formatMoney(due)} is payable now — the voucher matures further as {r.guest_name} keeps paying
          ({Number(r.days_matured)} of {r.days_total} days matured). The payout is recorded as a commission expense on the open till.
        </p>
      </div>
    </Dialog>
  )
}
