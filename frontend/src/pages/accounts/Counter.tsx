import axios from 'axios'
import { AnimatePresence, motion } from 'framer-motion'
import {
  ArrowDownToLine, ArrowUpFromLine, Calculator, ChevronDown,
  CreditCard, DoorClosed, DoorOpen, HandCoins, Lock, Pencil, Scale, Smartphone, Store, Wallet,
} from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Empty, ErrorNote, Flash, Input, Loading, Panel, Pill, PinField, Stat, Textarea } from '../../components/hr/ui'
import { parseApiError, type Employee, type FieldErrors } from '../../lib/api'
import { bnb, DRAWING_LABEL, EXPENSE_CATEGORIES, methodOn, useBranchProfile, type DrawingMethod, type PaymentMethod, type TillSession } from '../../lib/bnb'
import { formatMoney, useApi } from '../../lib/hr'
import type { WorkspaceTheme } from '../../lib/workspaces'
import { Dialog, DialogFooter, TillGateDialog } from './Dialog'
import type { AccountPageProps } from './types'

const fmtDT = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const fmtT = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** The kind a commission payout lists under in a session's spend — the
 *  'commission' expense category's display label. */
const COMM_KIND = EXPENSE_CATEGORIES.find((c) => c.value === 'commission')?.label ?? 'Referral commission'

/** Referral payouts that left through one channel of a session's spend. */
const commOut = (s: TillSession, method: PaymentMethod) =>
  s.spend.filter((e) => e.kind === COMM_KIND && e.method === method).reduce((a, e) => a + Number(e.amount), 0)



export default function Counter({ t, me, view }: AccountPageProps) {
  const { data, error, loading, reload } = useApi(() => bnb.tills({ limit: 500 }))
  const [dialog, setDialog] = useState<'' | 'open' | 'drawing' | 'close' | 'edit'>('')
  const [params, setParams] = useSearchParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [flash, setFlash] = useState({ text: '', bad: false })
  const [open, setOpen] = useState<Set<number>>(new Set())

  const sessions = data ?? []
  /** One shared day session per branch — any receptionist works on it, and
   *  the full registered-session history lists below. */
  const current = sessions.find((s) => s.status === 'open')
  const history = sessions.filter((s) => s.status === 'closed')

  /** The sidebar's action links route here as sub-slugs — 'drawing' and
   *  'edit' pop their dialogs over this page; closing returns to the till's
   *  own URL. On the till route (`view` set) those actions live in the
   *  sidebar, so the page keeps only the lifecycle buttons. */
  const basePath = pathname.replace(/\/(drawing|edit)$/, '')
  const viewAction = view === 'drawing' || view === 'edit' ? view : ''

  /** Pick a dialog — always drops the ?open param so it can't retrigger, and
   *  leaves any action sub-route so its dialog doesn't retrigger either. */
  const pick = (d: typeof dialog) => {
    setDialog(d)
    if (params.has('open')) setParams({}, { replace: true })
    if (pathname !== basePath) navigate(basePath)
  }

  // ?open in the URL (e.g. the "open the till" gate link) pops the dialog once
  // sessions have loaded — but not when a till is already open.
  const effDialog =
    dialog ||
    (data && current && viewAction ? viewAction : '') ||
    (data && !current && params.has('open') ? 'open' as const : '' as const)

  const toggle = (id: number) =>
    setOpen((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  /** After any till action, reload so the server recomputes the report numbers. */
  function saved(message: string) {
    pick('')
    setFlash({ text: message, bad: false })
    reload()
  }

  return (
    <>
      {/* Till status + actions */}
      <Panel t={t} actions={
        <div className="flex flex-wrap gap-2">
          {!current && (
            <Button t={t} onClick={() => pick('open')} disabled={!data}>
              <DoorOpen className="size-3.5" /> Start the day
            </Button>
          )}
          {current && (
            <>
              {view === undefined && (
                <Button t={t} variant="ghost" onClick={() => pick('drawing')}>
                  <ArrowDownToLine className="size-3.5" /> Register drawing
                </Button>
              )}
              <Button t={t} variant="danger" onClick={() => pick('close')}>
                <DoorClosed className="size-3.5" /> End the day
              </Button>
            </>
          )}
        </div>
      }>
        <div className="flex flex-wrap items-center gap-3">
          <span className={`grid size-11 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
            {current ? <DoorOpen className="size-5" /> : <Lock className="size-5" />}
          </span>
          <div className="min-w-0 flex-1">
            {current ? (
              <>
                <p className={`text-sm font-semibold`}>Day session open — since {fmtDT(current.opened_at)}</p>
                <p className={`text-xs ${t.muted}`}>
                  Opened by {current.opened_by_name ?? 'the desk'}{current.note ? ` · “${current.note}”` : ''}
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold">No day session</p>
                <p className={`text-xs ${t.muted}`}>Start the day to open the branch's shared session and take cash at the counter.</p>
              </>
            )}
          </div>
          <Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />
        </div>
      </Panel>

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={reload} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          {current && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-5">
                <Stat t={t} i={0} icon={Wallet} label="Opening" value={formatMoney(Number(current.opening_float) + Number(current.opening_mpesa) + Number(current.opening_card))} hint="cash + M-Pesa + Visa" />
                <Stat t={t} i={1} icon={ArrowUpFromLine} label="Received" value={formatMoney(Number(current.cash_in) + Number(current.mpesa_in) + Number(current.card_in))} hint={`${current.cash_in_count + current.mpesa_in_count + current.card_in_count} ${current.cash_in_count + current.mpesa_in_count + current.card_in_count === 1 ? 'payment' : 'payments'} on bookings`} />
                <Stat t={t} i={2} icon={ArrowDownToLine} label="Money out" value={formatMoney(Number(current.drawings_total) + Number(current.expenses_total) + Number(current.stock_out))} hint={`${current.drawings.length} ${current.drawings.length === 1 ? 'drawing' : 'drawings'} + expenses & stock`} />
                <Stat t={t} i={3} icon={HandCoins} label="Commissions" value={formatMoney(commOut(current, 'cash') + commOut(current, 'mpesa') + commOut(current, 'visa'))} hint="referral payouts · within money out" />
                <Stat t={t} i={4} icon={Scale} label="Expected" value={formatMoney(Number(current.expected) + Number(current.expected_mpesa) + Number(current.expected_card))} hint="across all channels" />
              </div>
              <TillReport t={t} s={current} title="Today's session" />
            </>
          )}

          <Panel t={t} title="Day sessions">
            {!history.length ? (
              <Empty
                t={t}
                icon={Calculator}
                title="No day sessions yet"
                text="Every day session the branch has opened and closed is listed here with its full report."
              />
            ) : (
              <ul className="space-y-2">
                {history.map((s, i) => (
                  <HistoryRow key={s.id} t={t} s={s} i={i} open={open.has(s.id)} onToggle={() => toggle(s.id)} />
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}

      <AnimatePresence>
        {effDialog === 'open' && <OpenTillDialog t={t} me={me} onClose={() => pick('')} onSaved={saved} />}
        {effDialog === 'drawing' && current && <DrawingDialog t={t} session={current} onClose={() => pick('')} onSaved={saved} />}
        {effDialog === 'edit' && current && <EditTillDialog t={t} session={current} onClose={() => pick('')} onSaved={saved} />}
        {effDialog === 'close' && current && <CloseTillDialog t={t} me={me} session={current} onClose={() => pick('')} onSaved={saved} />}
        {data && viewAction && !current && <TillGateDialog t={t} onClose={() => pick('')} />}
      </AnimatePresence>
    </>
  )
}

/* ---------------- A session's report — money per channel, one row per stage ---------------- */

/** One row of the till matrix — a stage of the session, split per channel. */
interface TillRow {
  label: string
  hint?: string
  mpesa: number | null
  cash: number | null
  visa: number | null
  /** Client credit the session left unpaid — money owed, outside the drawer. */
  credit?: number | null
  /** Credit balances settled in the window — a memo: the money already sits
   *  inside the channel totals. */
  creditPaid?: number | null
  /** The credit-settled slice of each channel's received figure — listed red
   *  under its channel, a memo like `creditPaid`. */
  creditCh?: { mpesa: number | null; cash: number | null; visa: number | null }
  /** Advance money collected — a memo: it already sits inside the channels. */
  advance?: number | null
  /** Kiosk takings in the window — real money, but held at the kiosk. */
  kiosk?: number | null
  /** `in` adds a green +, `out` a red −, `diff` colours over/short. */
  sign?: 'in' | 'out' | 'diff'
  strong?: boolean
}

export function TillReport({ t, s, title }: { t: WorkspaceTheme; s: TillSession; title?: string }) {
  const profile = useBranchProfile().data
  /** Channel columns — a money channel switched off in branch settings drops
   *  out of the till matrix; credits and advances always show. */
  const chans = ([
    { key: 'mpesa' as const, label: 'M-Pesa', icon: Smartphone },
    { key: 'cash' as const, label: 'Cash', icon: Wallet },
    { key: 'visa' as const, label: 'Visa', icon: CreditCard },
  ]).filter((c) => methodOn(profile, c.key))
  /** `null` on missing or unparseable figures — a gap renders as a dash
   *  instead of NaN leaking into cells and row totals. */
  const num = (v: string | null | undefined) => {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  const payCount = s.cash_in_count + s.mpesa_in_count + s.card_in_count
  const rows: TillRow[] = [
    {
      label: 'Opening',
      hint: `${s.opened_by_name ?? 'the desk'} · ${fmtDT(s.opened_at)}`,
      mpesa: num(s.opening_mpesa), cash: num(s.opening_float), visa: num(s.opening_card),
    },
    {
      label: 'Received',
      hint: `${payCount} ${payCount === 1 ? 'payment' : 'payments'} on bookings`,
      mpesa: num(s.mpesa_in), cash: num(s.cash_in), visa: num(s.card_in), advance: num(s.advance_in), creditPaid: num(s.credit_paid), kiosk: num(s.kiosk_in), sign: 'in',
      creditCh: { mpesa: num(s.credit_paid_mpesa), cash: num(s.credit_paid_cash), visa: num(s.credit_paid_card) },
    },
    {
      label: 'Drawings',
      hint: `${s.drawings.length} ${s.drawings.length === 1 ? 'drawing' : 'drawings'}`,
      mpesa: num(s.drawings_mpesa), cash: num(s.drawings_cash), visa: num(s.drawings_card), sign: 'out',
    },
    {
      label: 'Expenses & stock',
      hint: 'paid spend out of the till',
      mpesa: (num(s.expenses_mpesa) ?? 0) - commOut(s, 'mpesa'), cash: (num(s.expenses_cash) ?? 0) + (num(s.stock_out) ?? 0) - commOut(s, 'cash'), visa: (num(s.expenses_card) ?? 0) - commOut(s, 'visa'), sign: 'out',
    },
    {
      label: 'Commissions',
      hint: 'referral payouts out of the till',
      mpesa: commOut(s, 'mpesa'), cash: commOut(s, 'cash'), visa: commOut(s, 'visa'), sign: 'out',
    },
    {
      label: 'Expected',
      hint: 'drawer · plus client credit still owed',
      mpesa: num(s.expected_mpesa), cash: num(s.expected), visa: num(s.expected_card), credit: num(s.credit_due), strong: true,
    },
  ]
  if (s.closed_at) {
    rows.push(
      {
        label: 'Counted',
        hint: `${s.closed_by_name ?? 'staff'} · ${fmtDT(s.closed_at)}`,
        mpesa: num(s.closing_mpesa), cash: num(s.closing_count), visa: num(s.closing_card), strong: true,
      },
      {
        label: 'Over / short',
        mpesa: num(s.over_short_mpesa), cash: num(s.over_short), visa: num(s.over_short_card), sign: 'diff',
      },
    )
  }
  const dash = <span className="text-slate-300 dark:text-slate-600">—</span>
  const cell = (v: number | null, sign?: TillRow['sign']) => {
    if (v === null) return dash
    if (sign === 'in') return <span className="text-emerald-600 dark:text-emerald-300">+{formatMoney(Math.abs(v))}</span>
    if (sign === 'out') return <span className="text-rose-600 dark:text-rose-300">−{formatMoney(Math.abs(v))}</span>
    if (sign === 'diff')
      return (
        <span className={v === 0 ? t.muted : v > 0 ? 'text-sky-600 dark:text-sky-300' : 'text-rose-600 dark:text-rose-300'}>
          {v === 0 ? formatMoney(0) : `${v > 0 ? '+' : '−'}${formatMoney(Math.abs(v))}`}
        </span>
      )
    return <>{formatMoney(v)}</>
  }
  /** Row totals take the credit owed too — advances and settled credit stay
   *  out: that money is already counted in its channel. Kiosk sales count —
   *  its takings never touch the till channels. */
  const rowTotal = (r: TillRow) => chans.reduce((n, c) => n + (r[c.key] ?? 0), 0) + (r.credit ?? 0) + (r.kiosk ?? 0)
  const th = 'px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider'
  const td = 'border-t border-slate-900/10 px-3 py-2.5 text-right text-sm dark:border-white/10'
  return (
    <Panel t={t} title={title}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] border-collapse">
          <thead>
            <tr className={t.muted}>
              <th className={`${th} text-left`}> </th>
              {chans.map((c) => (
                <th key={c.key} className={th}>
                  <span className="inline-flex items-center gap-1.5"><c.icon className="size-3.5" /> {c.label}</span>
                </th>
              ))}
              <th className={th}>
                <span className="inline-flex items-center gap-1.5"><HandCoins className="size-3.5" /> Credits paid</span>
              </th>
              <th className={th}>
                <span className="inline-flex items-center gap-1.5"><ArrowUpFromLine className="size-3.5" /> Advances received</span>
              </th>
              <th className={th}>
                <span className="inline-flex items-center gap-1.5"><Store className="size-3.5" /> Kiosk</span>
              </th>
              <th className={th}>Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={r.strong ? 'font-semibold' : ''}>
                <td className={`${td} text-left`}>
                  <span className="font-medium">{r.label}</span>
                  {r.hint && <span className={`block text-[11px] font-normal ${t.muted}`}>{r.hint}</span>}
                </td>
                {chans.map((c) => (
                  <td key={c.key} className={td}>
                    {cell(r[c.key], r.sign)}
                    {r.creditCh?.[c.key] ? (
                      <span className="block text-[10px] font-normal text-rose-600 dark:text-rose-400" title="Settled a previous credit">
                        credit {formatMoney(r.creditCh[c.key]!)}
                      </span>
                    ) : null}
                  </td>
                ))}
                <td className={td}>{(r.creditPaid ?? r.credit) ? <span className="text-teal-700 dark:text-teal-300">{formatMoney((r.creditPaid ?? r.credit)!)}</span> : dash}</td>
                <td className={td}>{r.advance ? <span className="text-violet-700 dark:text-violet-300">{formatMoney(r.advance)}</span> : dash}</td>
                <td className={td}>{r.kiosk ? <span className="text-indigo-700 dark:text-indigo-300">{formatMoney(r.kiosk)}</span> : dash}</td>
                <td className={td}>{cell(rowTotal(r), r.sign)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {s.drawings.filter((d) => methodOn(profile, d.method)).length > 0 && (
        <ul className="mt-2 divide-y divide-slate-900/5 border-t border-slate-900/10 dark:divide-white/5 dark:border-white/10">
          {s.drawings.filter((d) => methodOn(profile, d.method)).map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
              <span className={`min-w-0 truncate ${t.muted}`}>
                {fmtT(d.created_at)} · {DRAWING_LABEL[d.method]} · {d.reason || 'Drawing'}{d.given_to ? ` — ${d.given_to}` : ''}{d.created_by_name ? ` (${d.created_by_name})` : ''}
              </span>
              <span className="shrink-0 font-medium text-rose-600 dark:text-rose-300">−{formatMoney(d.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {s.spend.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-900/5 border-t border-slate-900/10 dark:divide-white/5 dark:border-white/10">
          {s.spend.map((e) => (
            <li key={`${e.kind}-${e.id}`} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
              <span className={`min-w-0 truncate ${t.muted}`}>
                {fmtT(e.created_at)} · {e.kind} · {e.name}{e.supplier_name ? ` — ${e.supplier_name}` : ''}{e.created_by_name ? ` (${e.created_by_name})` : ''}
              </span>
              <span className="shrink-0 font-medium text-rose-600 dark:text-rose-300">−{formatMoney(e.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {s.closing_note && (
        <p className={`px-3 py-2 text-xs ${t.muted}`}>Closing note — “{s.closing_note}”</p>
      )}
    </Panel>
  )
}

/* ---------------- Past sessions — expandable rows, each with its report ---------------- */

export function HistoryRow({ t, s, i, open, onToggle, showOwner = false, onEdit }: { t: WorkspaceTheme; s: TillSession; i: number; open: boolean; onToggle: () => void; showOwner?: boolean; onEdit?: (s: TillSession) => void }) {
  const profile = useBranchProfile().data
  /** The summary line names only the channels still switched on. */
  const chanBits = ([
    { key: 'cash', txt: `float ${formatMoney(s.opening_float)}` },
    { key: 'mpesa', txt: `mpesa ${formatMoney(s.opening_mpesa)}` },
    { key: 'visa', txt: `card ${formatMoney(s.opening_card)}` },
    { key: 'cash', txt: `cash in ${formatMoney(s.cash_in)}` },
  ]).filter((c) => methodOn(profile, c.key))
  const overShort = s.over_short === null ? null : Number(s.over_short)
  return (
    <motion.li
      initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3) }}
      className={`overflow-hidden ${t.radius} ${t.card}`}
    >
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 p-3 text-left">
        <span className={`grid size-11 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
          <Calculator className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {fmtDT(s.opened_at)} <span className={`font-normal ${t.muted}`}>→ {s.closed_at ? fmtDT(s.closed_at) : 'open now'}</span>
          </p>
          <p className={`truncate text-xs ${t.muted}`}>
            {showOwner && s.opened_by_name ? `${s.opened_by_name} · ` : ''}
            {chanBits.map((c) => c.txt).join(' · ')}{chanBits.length ? ' · ' : ''}out {formatMoney(Number(s.drawings_total) + Number(s.expenses_total) + Number(s.stock_out))}
            {s.closed_by_name ? ` · closed by ${s.closed_by_name}` : ''}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {s.status === 'open' ? (
            <Pill tone="green">Open</Pill>
          ) : overShort !== null && (
            <Pill tone={overShort === 0 ? 'green' : overShort > 0 ? 'blue' : 'red'}>
              {overShort === 0 ? 'Balanced' : overShort > 0 ? 'Over' : 'Short'}
            </Pill>
          )}
          <ChevronDown className={`size-4 transition-transform ${t.muted} ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22 }}
          >
            <div className="border-t border-slate-900/10 pb-3 dark:border-white/10">
              {onEdit && (
                <div className="flex justify-end px-3 pt-3">
                  <Button t={t} variant="ghost" onClick={() => onEdit(s)}>
                    <Pencil className="size-3.5" /> Edit details
                  </Button>
                </div>
              )}
              <TillReport t={t} s={s} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  )
}

/* ---------------- The three popups ---------------- */

/** Starting the day opens the branch's shared session — the balances come
 *  first, then a front-desk user confirms with their 6-digit staff code. */
export function OpenTillDialog({ t, me, onClose, onSaved }: { t: WorkspaceTheme; me: Employee; onClose: () => void; onSaved: (msg: string) => void }) {
  const profile = useBranchProfile().data
  /** Front-desk users (a personal receptionist or a shared desk login) clock
   *  in with their code; other roles open without one. */
  const needsCode = me.role === 'branch_receptionist' || me.reception_of !== null
  const [step, setStep] = useState(1)
  const onCodeStep = needsCode && step === 2
  const [cash, setCash] = useState('')
  const [mpesa, setMpesa] = useState('')
  const [card, setCard] = useState('')
  const [note, setNote] = useState('')
  const [code, setCode] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(staffCode: string) {
    if (busy) return
    setBusy(true)
    setErrors({})
    setMessage('')
    try {
      await bnb.openTill({
        opening_float: Number(cash) || 0,
        opening_mpesa: Number(mpesa) || 0,
        opening_card: Number(card) || 0,
        note: note.trim(),
        ...(needsCode && { staff_code: staffCode }),
      })
      onSaved(`Day started — ${me.first_name} clocked in · cash ${formatMoney(Number(cash) || 0)} · M-Pesa ${formatMoney(Number(mpesa) || 0)} · card ${formatMoney(Number(card) || 0)}.`)
    } catch (err) {
      const p = parseApiError(err)
      setErrors(p.fields)
      setMessage(p.message)
      if (p.fields.staff_code) setStep(2)
    } finally {
      setBusy(false)
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (needsCode && step === 1) {
      setStep(2)
      return
    }
    void save(code)
  }

  return (
    <Dialog t={t}
      title={onCodeStep ? 'Clock in' : 'Start the day'}
      text={onCodeStep
        ? 'Confirm with your staff code — this opens the day session and starts your shift.'
        : 'Open the shared day session with the opening balances on hand.'}
      icon={DoorOpen} onClose={onClose} onSubmit={submit}
      footer={<DialogFooter t={t} message={message} onClose={onClose} busy={busy}
        submitLabel={needsCode && step === 1 ? 'Continue' : needsCode ? 'Clock in & start the day' : 'Start the day'} />}>
      {!onCodeStep ? (
        <div className="flex flex-col gap-3 overflow-y-auto px-5 py-5">
          <div className={`flex items-center justify-between gap-3 px-3 py-2.5 text-sm ${t.radius} ${t.chip}`}>
            <span className={t.muted}>
              Today — {new Date().toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}
            </span>
            <span className="font-semibold tabular-nums">
              {profile === undefined ? '… → …'
                : profile?.opens_at || profile?.closes_at
                  ? `${profile.opens_at?.slice(0, 5) ?? '—'} → ${profile.closes_at?.slice(0, 5) ?? '—'}`
                  : 'hours not set'}
            </span>
          </div>
          <p className={`text-xs font-semibold uppercase tracking-wide ${t.muted}`}>Opening balances</p>
          {methodOn(profile, 'cash') && (
            <Input t={t} label="Cash" type="number" min="0" step="0.01" required autoFocus
              placeholder="Cash in the drawer to start with"
              value={cash} onChange={(e) => setCash(e.target.value)} error={errors.opening_float} />
          )}
          {methodOn(profile, 'mpesa') && (
            <Input t={t} label="M-Pesa" type="number" min="0" step="0.01" autoFocus={!methodOn(profile, 'cash')}
              placeholder="M-Pesa balance to start with"
              value={mpesa} onChange={(e) => setMpesa(e.target.value)} error={errors.opening_mpesa} />
          )}
          {methodOn(profile, 'visa') && (
            <Input t={t} label="Credit card" type="number" min="0" step="0.01" autoFocus={!methodOn(profile, 'cash') && !methodOn(profile, 'mpesa')}
              placeholder="Card balance to start with"
              value={card} onChange={(e) => setCard(e.target.value)} error={errors.opening_card} />
          )}
          <Textarea t={t} label="Note (optional)" placeholder="Anything the next shift should know."
            value={note} onChange={(e) => setNote(e.target.value)} error={errors.note} />
        </div>
      ) : (
        <div className="flex flex-col gap-3 overflow-y-auto px-5 py-8">
          <PinField t={t} value={code} onChange={setCode} onComplete={(c) => void save(c)} error={errors.staff_code} />
        </div>
      )}
    </Dialog>
  )
}

export function DrawingDialog({ t, session, onClose, onSaved }: { t: WorkspaceTheme; session: TillSession; onClose: () => void; onSaved: (msg: string) => void }) {
  const profile = useBranchProfile().data
  const [cash, setCash] = useState('')
  const [mpesa, setMpesa] = useState('')
  const [card, setCard] = useState('')
  const [reason, setReason] = useState('')
  const [givenTo, setGivenTo] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  /** One drawing entry per enabled channel that has an amount — sent as a batch. */
  const entries = ([
    ['cash', cash],
    ['mpesa', mpesa],
    ['visa', card],
  ] as [DrawingMethod, string][])
    .filter(([m, v]) => methodOn(profile, m) && v.trim() !== '')
    .map(([method, v]) => ({ method, amount: Number(v) }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    setErrors({})
    if (!entries.length) {
      setMessage('Enter an amount for at least one channel.')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const saved = await bnb.registerDrawings(session.id, entries.map((en) => ({
        ...en,
        reason: reason.trim(),
        given_to: givenTo.trim(),
      })))
      const summary = saved.map((d) => `${DRAWING_LABEL[d.method]} ${formatMoney(d.amount)}`).join(' · ')
      onSaved(`${saved.length === 1 ? 'Drawing' : 'Drawings'} registered — ${summary}${givenTo.trim() ? ` — ${givenTo.trim()}` : ''}.`)
    } catch (err) {
      if (axios.isAxiosError(err) && Array.isArray(err.response?.data)) {
        // Batch errors come back as a list — one object per submitted entry,
        // so each maps back to its channel's field.
        const fields: FieldErrors = {}
        err.response.data.forEach((item, i) => {
          const first = item && typeof item === 'object' ? Object.values(item)[0] : null
          if (entries[i] && first) fields[entries[i].method] = String(Array.isArray(first) ? first[0] : first)
        })
        setErrors(fields)
        setMessage('Please fix the highlighted fields.')
      } else {
        const p = parseApiError(err)
        setErrors(p.fields)
        setMessage(p.message)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog t={t} title="Register drawing" text="Record money taken out of the till — the report updates automatically." icon={ArrowDownToLine} onClose={onClose} onSubmit={submit}
      footer={<DialogFooter t={t} message={message} onClose={onClose} busy={busy} submitLabel="Register drawing" />}>
      <div className="flex flex-col gap-3 overflow-y-auto px-5 py-5">
        <p className={`text-xs font-semibold uppercase tracking-wide ${t.muted}`}>Amount drawn per channel</p>
        {methodOn(profile, 'cash') && (
          <Input t={t} label="Cash" type="number" min="0.01" step="0.01" autoFocus
            placeholder="Drawn from the drawer"
            value={cash} onChange={(e) => setCash(e.target.value)} error={errors.cash} />
        )}
        {methodOn(profile, 'mpesa') && (
          <Input t={t} label="M-Pesa" type="number" min="0.01" step="0.01" autoFocus={!methodOn(profile, 'cash')}
            placeholder="Drawn from the M-Pesa line"
            value={mpesa} onChange={(e) => setMpesa(e.target.value)} error={errors.mpesa} />
        )}
        {methodOn(profile, 'visa') && (
          <Input t={t} label="Visa card" type="number" min="0.01" step="0.01" autoFocus={!methodOn(profile, 'cash') && !methodOn(profile, 'mpesa')}
            placeholder="Drawn from the card account"
            value={card} onChange={(e) => setCard(e.target.value)} error={errors.visa} />
        )}
        <Input t={t} label="Reason" placeholder="e.g. Change for a guest, banking drop"
          value={reason} onChange={(e) => setReason(e.target.value)} error={errors.reason} />
        <Input t={t} label="Given to" placeholder="Who received the money"
          value={givenTo} onChange={(e) => setGivenTo(e.target.value)} error={errors.given_to} />
      </div>
    </Dialog>
  )
}

/** Ending the day closes the branch's shared session — count each channel,
 *  register any closing drawings, then confirm with a 6-digit staff code. */
export function CloseTillDialog({ t, me, session, onClose, onSaved }: { t: WorkspaceTheme; me?: Employee; session: TillSession; onClose: () => void; onSaved: (msg: string) => void }) {
  const profile = useBranchProfile().data
  /** Front-desk users (a personal receptionist or a shared desk login) clock
   *  out with their code; other roles close without one. */
  const needsCode = !!me && (me.role === 'branch_receptionist' || me.reception_of !== null)
  const [step, setStep] = useState(1)
  const onCodeStep = needsCode && step === 2
  const [cash, setCash] = useState('')
  const [mpesa, setMpesa] = useState('')
  const [card, setCard] = useState('')
  const [note, setNote] = useState('')
  const [dCash, setDCash] = useState('')
  const [dMpesa, setDMpesa] = useState('')
  const [dCard, setDCard] = useState('')
  const [dReason, setDReason] = useState('')
  const [dGivenTo, setDGivenTo] = useState('')
  const [code, setCode] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  /** Per-channel count state, each compared against its expected total —
   *  channels switched off in branch settings aren't counted. */
  const channels = [
    { key: 'cash', label: 'Cash', value: cash, expected: Number(session.expected) },
    { key: 'mpesa', label: 'M-Pesa', value: mpesa, expected: Number(session.expected_mpesa) },
    { key: 'visa', label: 'Visa', value: card, expected: Number(session.expected_card) },
  ].filter((c) => methodOn(profile, c.key))
  const diffs = channels
    .filter((c) => c.value !== '')
    .map((c) => ({ label: c.label, diff: Number(c.value) - c.expected }))
  const balanced = diffs.length > 0 && diffs.every((d) => d.diff === 0)

  /** Closing drawings — one entry per enabled channel that has an amount. */
  const drawingEntries = ([
    ['cash', dCash],
    ['mpesa', dMpesa],
    ['visa', dCard],
  ] as [DrawingMethod, string][])
    .filter(([m, v]) => methodOn(profile, m) && v.trim() !== '')
    .map(([method, v]) => ({ method, amount: Number(v) }))

  async function save(staffCode: string) {
    if (busy) return
    setBusy(true)
    setErrors({})
    setMessage('')
    try {
      if (drawingEntries.length) {
        await bnb.registerDrawings(session.id, drawingEntries.map((en) => ({
          ...en,
          reason: dReason.trim(),
          given_to: dGivenTo.trim(),
          ...(needsCode && { staff_code: staffCode }),
        })))
      }
      await bnb.closeTill(session.id, {
        closing_count: methodOn(profile, 'cash') ? Number(cash) : Number(session.expected),
        closing_mpesa: methodOn(profile, 'mpesa') ? (mpesa === '' ? null : Number(mpesa)) : null,
        closing_card: methodOn(profile, 'visa') ? (card === '' ? null : Number(card)) : null,
        closing_note: note.trim(),
        ...(needsCode && { staff_code: staffCode }),
      })
      onSaved('Day ended — the session report is saved in the history.')
    } catch (err) {
      const p = parseApiError(err)
      setErrors(p.fields)
      setMessage(p.message)
      if (p.fields.staff_code) setStep(2)
    } finally {
      setBusy(false)
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (needsCode && step === 1) {
      setStep(2)
      return
    }
    void save(code)
  }

  return (
    <Dialog t={t}
      title={onCodeStep ? 'Clock out' : 'End the day'}
      text={onCodeStep
        ? 'Confirm with your staff code — this closes the day session and ends your shift.'
        : 'Count each channel and register closing drawings — the report compares every count against what it should hold.'}
      icon={DoorClosed} onClose={onClose} onSubmit={submit}
      footer={<DialogFooter t={t} message={message} onClose={onClose} busy={busy}
        submitLabel={needsCode && step === 1 ? 'Continue' : needsCode ? 'Clock out & end the day' : 'End the day'} />}>
      {!onCodeStep ? (
        <div className="flex flex-col gap-3 overflow-y-auto px-5 py-5">
          <div className={`space-y-1 px-3 py-2.5 text-sm ${t.radius} ${t.chip}`}>
            {methodOn(profile, 'cash') && (
              <div className="flex items-center justify-between gap-3">
                <span className={t.muted}>Expected — cash</span>
                <span className="font-semibold">{formatMoney(session.expected)}</span>
              </div>
            )}
            {methodOn(profile, 'mpesa') && (
              <div className="flex items-center justify-between gap-3">
                <span className={t.muted}>Expected — M-Pesa</span>
                <span className="font-semibold">{formatMoney(session.expected_mpesa)}</span>
              </div>
            )}
            {methodOn(profile, 'visa') && (
              <div className="flex items-center justify-between gap-3">
                <span className={t.muted}>Expected — Visa card</span>
                <span className="font-semibold">{formatMoney(session.expected_card)}</span>
              </div>
            )}
          </div>
          {methodOn(profile, 'cash') && (
            <Input t={t} label="Cash counted" type="number" min="0" step="0.01" required autoFocus
              placeholder="Cash counted in the drawer"
              value={cash} onChange={(e) => setCash(e.target.value)} error={errors.closing_count} />
          )}
          {methodOn(profile, 'mpesa') && (
            <Input t={t} label="M-Pesa counted" type="number" min="0" step="0.01" autoFocus={!methodOn(profile, 'cash')}
              placeholder="M-Pesa balance at close"
              value={mpesa} onChange={(e) => setMpesa(e.target.value)} error={errors.closing_mpesa} />
          )}
          {methodOn(profile, 'visa') && (
            <Input t={t} label="Visa card counted" type="number" min="0" step="0.01" autoFocus={!methodOn(profile, 'cash') && !methodOn(profile, 'mpesa')}
              placeholder="Card balance at close"
              value={card} onChange={(e) => setCard(e.target.value)} error={errors.closing_card} />
          )}
          {diffs.length > 0 && (
            <p className={`text-xs ${balanced ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>
              {balanced
                ? 'Balanced — every count matches its expected total.'
                : diffs.map((d) => d.diff === 0
                    ? `${d.label} balanced`
                    : `${d.label} ${formatMoney(Math.abs(d.diff))} ${d.diff > 0 ? 'over' : 'short'}`).join(' · ')}
            </p>
          )}
          <p className={`mt-1 text-xs font-semibold uppercase tracking-wide ${t.muted}`}>Drawings at close (optional)</p>
          {methodOn(profile, 'cash') && (
            <Input t={t} label="Cash drawn" type="number" min="0.01" step="0.01"
              placeholder="Drawn from the drawer at close"
              value={dCash} onChange={(e) => setDCash(e.target.value)} error={errors.cash} />
          )}
          {methodOn(profile, 'mpesa') && (
            <Input t={t} label="M-Pesa drawn" type="number" min="0.01" step="0.01"
              placeholder="Drawn from the M-Pesa line at close"
              value={dMpesa} onChange={(e) => setDMpesa(e.target.value)} error={errors.mpesa} />
          )}
          {methodOn(profile, 'visa') && (
            <Input t={t} label="Visa drawn" type="number" min="0.01" step="0.01"
              placeholder="Drawn from the card account at close"
              value={dCard} onChange={(e) => setDCard(e.target.value)} error={errors.visa} />
          )}
          {drawingEntries.length > 0 && (
            <>
              <Input t={t} label="Reason" placeholder="e.g. Banking drop, petty cash"
                value={dReason} onChange={(e) => setDReason(e.target.value)} error={errors.reason} />
              <Input t={t} label="Given to" placeholder="Who received the money"
                value={dGivenTo} onChange={(e) => setDGivenTo(e.target.value)} error={errors.given_to} />
            </>
          )}
          <Textarea t={t} label="Closing note (optional)" placeholder="Handover notes for the next shift."
            value={note} onChange={(e) => setNote(e.target.value)} error={errors.closing_note} />
        </div>
      ) : (
        <div className="flex flex-col gap-3 overflow-y-auto px-5 py-8">
          <PinField t={t} value={code} onChange={setCode} onComplete={(c) => void save(c)} error={errors.staff_code} />
        </div>
      )}
    </Dialog>
  )
}

/** Correct a session's typed-in figures — opening balances and note on any
 *  session, closing counts and note once it's closed. The computed report
 *  (received, expected, over/short) re-derives from these, so it isn't
 *  editable here. */
export function EditTillDialog({ t, session, onClose, onSaved }: { t: WorkspaceTheme; session: TillSession; onClose: () => void; onSaved: (msg: string) => void }) {
  const profile = useBranchProfile().data
  const closed = session.closed_at !== null
  const [cash, setCash] = useState(session.opening_float)
  const [mpesa, setMpesa] = useState(session.opening_mpesa)
  const [card, setCard] = useState(session.opening_card)
  const [note, setNote] = useState(session.note)
  const [cCash, setCCash] = useState(session.closing_count ?? '')
  const [cMpesa, setCMpesa] = useState(session.closing_mpesa ?? '')
  const [cCard, setCCard] = useState(session.closing_card ?? '')
  const [cNote, setCNote] = useState(session.closing_note)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErrors({})
    setMessage('')
    try {
      await bnb.editTill(session.id, {
        opening_float: Number(cash) || 0,
        opening_mpesa: Number(mpesa) || 0,
        opening_card: Number(card) || 0,
        note: note.trim(),
        ...(closed && {
          closing_count: cCash === '' ? null : Number(cCash),
          closing_mpesa: cMpesa === '' ? null : Number(cMpesa),
          closing_card: cCard === '' ? null : Number(cCard),
          closing_note: cNote.trim(),
        }),
      })
      onSaved(`Session of ${fmtDT(session.opened_at)} updated — the report recomputes from the new figures.`)
    } catch (err) {
      const p = parseApiError(err)
      setErrors(p.fields)
      setMessage(p.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog t={t} title="Edit till session" text={`Opened ${fmtDT(session.opened_at)}${session.opened_by_name ? ` by ${session.opened_by_name}` : ''} — correct the entered figures.`} icon={Pencil} onClose={onClose} onSubmit={submit}
      footer={<DialogFooter t={t} message={message} onClose={onClose} busy={busy} submitLabel="Save changes" />}>
      <div className="flex flex-col gap-3 overflow-y-auto px-5 py-5">
        <p className={`text-xs font-semibold uppercase tracking-wide ${t.muted}`}>Opening balances</p>
        {methodOn(profile, 'cash') && (
          <Input t={t} label="Cash" type="number" min="0" step="0.01" required autoFocus
            value={cash} onChange={(e) => setCash(e.target.value)} error={errors.opening_float} />
        )}
        {methodOn(profile, 'mpesa') && (
          <Input t={t} label="M-Pesa" type="number" min="0" step="0.01" autoFocus={!methodOn(profile, 'cash')}
            value={mpesa} onChange={(e) => setMpesa(e.target.value)} error={errors.opening_mpesa} />
        )}
        {methodOn(profile, 'visa') && (
          <Input t={t} label="Credit card" type="number" min="0" step="0.01" autoFocus={!methodOn(profile, 'cash') && !methodOn(profile, 'mpesa')}
            value={card} onChange={(e) => setCard(e.target.value)} error={errors.opening_card} />
        )}
        <Textarea t={t} label="Opening note (optional)"
          value={note} onChange={(e) => setNote(e.target.value)} error={errors.note} />
        {closed && (
          <>
            <p className={`mt-1 text-xs font-semibold uppercase tracking-wide ${t.muted}`}>Counted at close</p>
            <div className={`space-y-1 px-3 py-2.5 text-sm ${t.radius} ${t.chip}`}>
              {methodOn(profile, 'cash') && (
                <div className="flex items-center justify-between gap-3">
                  <span className={t.muted}>Expected — cash</span>
                  <span className="font-semibold">{formatMoney(session.expected)}</span>
                </div>
              )}
              {methodOn(profile, 'mpesa') && (
                <div className="flex items-center justify-between gap-3">
                  <span className={t.muted}>Expected — M-Pesa</span>
                  <span className="font-semibold">{formatMoney(session.expected_mpesa)}</span>
                </div>
              )}
              {methodOn(profile, 'visa') && (
                <div className="flex items-center justify-between gap-3">
                  <span className={t.muted}>Expected — Visa card</span>
                  <span className="font-semibold">{formatMoney(session.expected_card)}</span>
                </div>
              )}
            </div>
            {methodOn(profile, 'cash') && (
              <Input t={t} label="Cash counted" type="number" min="0" step="0.01"
                value={cCash} onChange={(e) => setCCash(e.target.value)} error={errors.closing_count} />
            )}
            {methodOn(profile, 'mpesa') && (
              <Input t={t} label="M-Pesa counted" type="number" min="0" step="0.01"
                value={cMpesa} onChange={(e) => setCMpesa(e.target.value)} error={errors.closing_mpesa} />
            )}
            {methodOn(profile, 'visa') && (
              <Input t={t} label="Visa card counted" type="number" min="0" step="0.01"
                value={cCard} onChange={(e) => setCCard(e.target.value)} error={errors.closing_card} />
            )}
            <Textarea t={t} label="Closing note (optional)"
              value={cNote} onChange={(e) => setCNote(e.target.value)} error={errors.closing_note} />
          </>
        )}
      </div>
    </Dialog>
  )
}
