import { ArrowDownToLine, ArrowLeftRight, Banknote, Eye, EyeOff, HandCoins, Scale, TrendingUp, Wallet } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat, StatGroup, type Tone } from '../../components/hr/ui'
import { bnb, DRAWING_LABEL, methodOn, withdrawalAsCash, type Expense, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import { isBranchRole } from '../../lib/roles'
import {
  BAND, CH_HUE, CorrectionsPanel, GRID, RangePanel, SheetBoundary, TD, ListTable, TH, TXT,
  advanceUsed, downloadCsv, esc, fileTime, fmtDT, money, moneyIn, refundLeg, sum, taxShare, useReportRange, type Hue,
} from './reportTools'
import type { AccountPageProps } from './types'

const PAY_TONE: Record<string, Tone> = { paid: 'green', pending: 'amber' }
const OUT_HUE: Record<string, Hue> = { Expense: 'rose', Commission: 'fuchsia', Stock: 'violet', Drawing: 'slate', Kiosk: 'indigo', Refund: 'teal' }
/** Kiosk deliveries can be part-paid — green once settled, amber part, red unpaid. */
const KIOSK_PAY_TONE: Record<string, Tone> = { paid: 'green', partial: 'amber', unpaid: 'red' }

/** A labelled row of the channel matrix — `null` cells draw a dash. Advances is
 *  a memo column: that money already sits inside the channel columns. Tax is a
 *  memo too — the VAT share of the money, display only, never in row totals.
 *  Kiosk holds its own takings — its column is real money, just never in the till. */
type MatrixRow = { label: string; cash: number | null; mpesa: number | null; visa: number | null; bank: number | null; withdrawal: number | null; credits: number | null; advances: number | null; tax: number | null; kiosk: number | null }

export default function MoneyFlowReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <MoneyFlowBody {...props} />
    </SheetBoundary>
  )
}

function MoneyFlowBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, overlaps, rangeText, profile, tillsApi: tills } = useReportRange(me, branch)
  // Every list is bounded server-side by the period — the page filters the
  // returned rows by the same window, so results match at a fraction of the
  // payload.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch, activity_from: fromISO, activity_to: toISO }), [branch, fromISO, toISO])
  const expenses = useApi(() => bnb.expenses({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const purchases = useApi(() => bnb.purchases({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  /** Till sessions come with the range hook — no second fetch here. */
  const referrals = useApi(() => bnb.referrals({ limit: 500, branch, redeemed_from: fromISO, redeemed_to: toISO }), [branch, fromISO, toISO])
  const corrections = useApi(() => bnb.paymentCorrections({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  /** The kiosk keeps its own money outside the reception till. Company roles
   *  can't read its endpoints, so the lists only load where the API serves them. */
  const kioskOk = isBranchRole(me.role) || me.role === 'admin' || me.role === 'it_support'
  const kioskSales = useApi(() => (kioskOk ? bnb.kioskReceipts({ branch, from: fromISO, to: toISO }) : Promise.resolve([])), [kioskOk, branch, fromISO, toISO])
  const kioskBuys = useApi(() => (kioskOk ? bnb.kioskPurchases({ branch, from: fromISO, to: toISO }) : Promise.resolve([])), [kioskOk, branch, fromISO, toISO])

  /** Withdrawals folded into cash — the branch's "count withdrawals as cash"
   *  switch. Off, the channel keeps its own matrix column below. */
  const wdCash = withdrawalAsCash(profile)
  /** The Tax column is a memo — the eye toggle drops it without touching the maths. */
  const [showTax, setShowTax] = useState(true)

  const report = useMemo(() => {
    const all = bookings.data ?? []
    const live = all.filter((b) => b.status !== 'cancelled')
    const stays = live.filter((b) => overlaps(b.start, b.end))
    /** Guest receipts inside the period — the actual money coming in. The
     *  same legs the till counts: any booking status (a cancelled booking's
     *  receipt really entered the drawer), live payments only, bucketed on
     *  their filing stamp (`created_at`) so the channel totals always agree
     *  with a session's `*_in` figures. */
    const payments = all.flatMap((b) => (b.payments ?? []).map((p) => ({ b, p }))).filter(({ p }) => moneyIn(p) && inRange(fileTime(p)))
      .sort((a, b) => fileTime(a.p).localeCompare(fileTime(b.p)))
    /** Refunds handed back in the period — negative legs, money out of the
     *  till like a drawing. */
    const refunds = all.flatMap((b) => (b.payments ?? []).map((p) => ({ b, p }))).filter(({ p }) => refundLeg(p) && inRange(fileTime(p)))
    const by = (...ms: PaymentMethod[]) => sum(payments.filter(({ p }) => ms.includes(p.method)).map(({ p }) => Number(p.amount)))
    /** Branch spending inside the period. */
    const exp = (expenses.data ?? []).filter((e) => inRange(e.created_at))
    const pur = (purchases.data ?? []).filter((p) => inRange(p.created_at))
    /** Kiosk takings in the period — held at the kiosk, never in the till. */
    const kiosk = (kioskSales.data ?? []).filter((r) => inRange(r.created_at))
    /** Kiosk stock deliveries — `amount_paid` is what actually left the branch. */
    const kPur = (kioskBuys.data ?? []).filter((p) => inRange(p.created_at))
    /** Money pulled out of the till mid-session, per channel. The session
     *  filter's own list already applies the membership rule (a picked day
     *  counts every session touching it; wider windows claim a session where
     *  it ended — a 30th–1st till is the next month's). A picked session
     *  narrows the figures to it alone. */
    const sessions = sessionFilter.selected == null
      ? sessionFilter.sessions
      : sessionFilter.sessions.filter((s) => s.id === sessionFilter.selected)
    const drawings = sessions.flatMap((s) => s.drawings.map((d) => ({ s, d }))).filter(({ d }) => inRange(d.created_at))
    /** Unified money-out ledger — expenses, stock buys and till drawings, oldest first. */
    const out = [
      ...exp.map((e) => ({
        id: `e${e.id}`, at: e.created_at, kind: e.category === 'commission' ? 'Commission' : 'Expense', branch: e.branch_name,
        detail: `${e.category_label} — ${e.name}`, payee: e.supplier_name || '—',
        status: e.payment_status_label, tone: PAY_TONE[e.payment_status] ?? 'slate' as Tone,
        amount: Number(e.amount), counted: e.payment_status === 'paid',
      })),
      ...pur.map((p) => ({
        id: `p${p.id}`, at: p.created_at, kind: 'Stock', branch: p.branch_name,
        detail: `${p.item} ×${p.quantity}`, payee: p.supplier_name || '—',
        status: p.payment_status_label, tone: PAY_TONE[p.payment_status] ?? 'slate' as Tone,
        amount: Number(p.total), counted: p.payment_status === 'paid',
      })),
      ...drawings.map(({ s, d }) => ({
        id: `d${d.id}`, at: d.created_at, kind: 'Drawing', branch: s.branch_name,
        detail: d.reason || 'Till drawing', payee: d.given_to || '—',
        status: DRAWING_LABEL[d.method], tone: 'blue' as Tone,
        amount: Number(d.amount), counted: true,
      })),
      ...kPur.map((p) => ({
        id: `k${p.id}`, at: p.created_at, kind: 'Kiosk', branch: p.branch_name,
        detail: `${p.number} — ${p.lines.map((l) => `${l.item_name} ×${l.quantity}`).join(', ')}${p.payment_status === 'partial' ? ` · paid ${p.amount_paid}` : ''}`,
        payee: p.supplier_name || '—',
        status: p.payment_status_label, tone: KIOSK_PAY_TONE[p.payment_status] ?? 'slate' as Tone,
        amount: Number(p.total), counted: p.payment_status === 'paid',
      })),
      ...refunds.map(({ b, p }) => ({
        id: `r${p.id}`, at: fileTime(p), kind: 'Refund', branch: b.branch_name,
        detail: p.reference || 'Guest refund', payee: b.guest_name || '—',
        status: p.method_label, tone: 'teal' as Tone,
        amount: -Number(p.amount), counted: true,
      })),
    ].sort((a, b) => a.at.localeCompare(b.at))
    return {
      stays,
      payments,
      /** Advance money taken on reservations — the prepaid slice of `payments`. */
      prepaid: sum(payments.filter(({ p }) => p.prepayment).map(({ p }) => Number(p.amount))),
      /** Legacy deposits recorded inside the period — the other half of advances in. */
      depIn: sum(all.filter((b) => Number(b.deposit) > 0 && inRange(b.created_at)).map((b) => Number(b.deposit))),
      /** Advance money still held at period end — everything collected on
       *  reservations yet to arrive, plus overpayments owed back to guests. */
      advHeld: sum(live.map((b) => {
        const money = Number(b.deposit ?? 0) + sum((b.payments ?? []).filter((p) => !p.voided_at).map((p) => Number(p.amount)))
        return b.status === 'reserved' ? money : Math.max(0, -Number(b.balance))
      })),
      /** Advance utilised — earlier collections earned by this period's
       *  nights. Not a new sale; the money counted when it moved. */
      advUsed: sum(stays.map((b) => advanceUsed(b, from, to))),
      deposits: sum(stays.map((b) => Number(b.deposit ?? 0))),
      /** VAT share of the period's collections — a memo figure: of the money
       *  in, how much is invoiced VAT on tax-referenced bookings. */
      taxIn: sum(payments.map(({ b, p }) => taxShare(b, Number(p.amount)))) +
        sum(all.filter((b) => Number(b.deposit) > 0 && inRange(b.created_at)).map((b) => taxShare(b, Number(b.deposit)))),
      /** VAT share handed back with the period's refunds — a negative memo. */
      taxRef: sum(refunds.map(({ b, p }) => taxShare(b, Number(p.amount)))),
      cashIn: by('cash', ...(wdCash ? (['withdrawal'] as PaymentMethod[]) : [])),
      withdrawalIn: by('withdrawal'),
      mpesaIn: by('mpesa'),
      visaIn: by('visa'),
      bankIn: by('bank'),
      otherIn: by('other'),
      /** Extra packages billed inside the period — part of guest payments. */
      shop: live.flatMap((b) => (b.packages ?? []).filter((pk) => inRange(pk.created_at))),
      exp,
      expPaid: sum(exp.filter((e) => e.payment_status === 'paid').map((e) => Number(e.amount))),
      expPending: sum(exp.filter((e) => e.payment_status === 'pending').map((e) => Number(e.amount))),
      /** Referral commission payouts — the commission-category slice of `exp`,
       *  shown separately from ordinary spending. */
      commPaid: sum(exp.filter((e) => e.category === 'commission' && e.payment_status === 'paid').map((e) => Number(e.amount))),
      commPending: sum(exp.filter((e) => e.category === 'commission' && e.payment_status === 'pending').map((e) => Number(e.amount))),
      pur,
      purPaid: sum(pur.filter((p) => p.payment_status === 'paid').map((p) => Number(p.total))),
      purPending: sum(pur.filter((p) => p.payment_status === 'pending').map((p) => Number(p.total))),
      sessions,
      drawings,
      drawCash: sum(drawings.filter(({ d }) => d.method === 'cash').map(({ d }) => Number(d.amount))),
      drawMpesa: sum(drawings.filter(({ d }) => d.method === 'mpesa').map(({ d }) => Number(d.amount))),
      drawCard: sum(drawings.filter(({ d }) => d.method === 'visa').map(({ d }) => Number(d.amount))),
      refunds,
      /** Refunds handed back per channel — positive figures, money-out. */
      refundCash: sum(refunds.filter(({ p }) => p.method === 'cash' || (wdCash && p.method === 'withdrawal')).map(({ p }) => -Number(p.amount))),
      /** Folded withdrawals already sit inside refundCash — the column sum
       *  stays zero then so nothing counts twice. */
      refundWd: wdCash ? 0 : sum(refunds.filter(({ p }) => p.method === 'withdrawal').map(({ p }) => -Number(p.amount))),
      refundMpesa: sum(refunds.filter(({ p }) => p.method === 'mpesa').map(({ p }) => -Number(p.amount))),
      refundCard: sum(refunds.filter(({ p }) => p.method === 'visa').map(({ p }) => -Number(p.amount))),
      out,
      kiosk,
      kioskIn: sum(kiosk.map((r) => Number(r.total))),
      kPur,
      /** Money actually handed over for kiosk stock in the period. */
      kPurPaid: sum(kPur.map((p) => Number(p.amount_paid))),
      /** Still owed to kiosk suppliers — part-paid & unpaid deliveries. */
      kPurOwed: sum(kPur.map((p) => Number(p.balance))),
      /** Billed but not yet collected on stays overlapping the period. */
      owed: sum(stays.map((b) => Math.max(0, Number(b.balance)))),
      /** Credit vouchers issued by room changes inside the period. */
      credits: sum(live.flatMap((b) => (b.vouchers ?? []).filter((v) => inRange(v.created_at))).map((v) => Number(v.amount))),
      /** Referral gift vouchers redeemed inside the period. */
      gifts: (referrals.data ?? []).filter((r) => r.redeemed_at && inRange(r.redeemed_at)),
      giftTotal: sum((referrals.data ?? []).filter((r) => r.redeemed_at && inRange(r.redeemed_at)).map((r) => Number(r.commission))),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, expenses.data, purchases.data, tills.data, referrals.data, kioskSales.data, kioskBuys.data, fromD, toD, wdCash])

  /** Spending has no recorded channel — like the shift report, it's paid out of the
   *  cash drawer — unless the expense names the channel it left through (e.g. a
   *  commission payout); 'other'-method payouts fall into the credits column. */
  const expBy = (ms: (Expense['method'] | null)[], commission: boolean) =>
    sum(report.exp.filter((e) => (e.category === 'commission') === commission && e.payment_status === 'paid' && ms.includes(e.method)).map((e) => Number(e.amount)))
  const expCash = expBy(['cash', null], false)
  const expMpesa = expBy(['mpesa'], false)
  const expVisa = expBy(['visa'], false)
  const expBank = expBy(['bank'], false)
  const expOther = report.expPaid - report.commPaid - expCash - expMpesa - expVisa - expBank
  const commCash = expBy(['cash', null], true)
  const commMpesa = expBy(['mpesa'], true)
  const commVisa = expBy(['visa'], true)
  const commBank = expBy(['bank'], true)
  const commOther = report.commPaid - commCash - commMpesa - commVisa - commBank
  const spending = report.expPaid + report.purPaid
  /** Till floats of the sessions overlapping the period — the opening row. */
  const openBal = {
    cash: sum(report.sessions.map((s) => Number(s.opening_float))),
    mpesa: sum(report.sessions.map((s) => Number(s.opening_mpesa))),
    visa: sum(report.sessions.map((s) => Number(s.opening_card))),
  }
  /** Counted close when a session is closed, its expected balance while still open. */
  const closeBal = {
    cash: sum(report.sessions.map((s) => Number(s.closing_count ?? s.expected))),
    mpesa: sum(report.sessions.map((s) => Number(s.closing_mpesa ?? s.expected_mpesa))),
    visa: sum(report.sessions.map((s) => Number(s.closing_card ?? s.expected_card))),
  }
  /** A still-open till hasn't been counted — its row reads "Expected closing
   *  balance" and no variance exists for it yet. */
  const tillOpen = report.sessions.some((s) => s.status === 'open')
  /** Variance — counted minus expected per channel. Only closed sessions carry
   *  a count, so a channel with no closed sessions shows a dash. */
  const chVar = (key: 'over_short' | 'over_short_mpesa' | 'over_short_card') => {
    const vs = report.sessions.map((s) => s[key]).filter((v): v is string => v != null)
    return vs.length ? sum(vs.map(Number)) : null
  }
  const variance = { cash: chVar('over_short'), mpesa: chVar('over_short_mpesa'), visa: chVar('over_short_card') }
  /** Credits column — unpaid supplier bills (commissions ride their own row), and
   *  guest balances + vouchers still owed. */
  const creditOut = report.expPending - report.commPending + report.purPending + report.kPurOwed
  const creditBal = report.owed + report.credits
  /** Advances column — prepayments and deposits collected in the period, and
   *  the advance money still held for guests at period end. It's a memo: the
   *  money itself already sits inside the channel columns. */
  const advIn = report.prepaid + report.depIn
  const matrix: MatrixRow[] = [
    { label: 'Opening balance', cash: openBal.cash, mpesa: openBal.mpesa, visa: openBal.visa, bank: null, withdrawal: null, credits: null, advances: null, tax: null, kiosk: null },
    { label: 'Sales', cash: report.cashIn, mpesa: report.mpesaIn, visa: report.visaIn, bank: report.bankIn, withdrawal: report.withdrawalIn, credits: null, advances: advIn, tax: report.taxIn, kiosk: report.kioskIn },
    { label: 'Advance utilised', cash: null, mpesa: null, visa: null, bank: null, withdrawal: null, credits: null, advances: -report.advUsed, tax: null, kiosk: null },
    { label: 'Drawings', cash: report.drawCash, mpesa: report.drawMpesa, visa: report.drawCard, bank: null, withdrawal: null, credits: null, advances: null, tax: null, kiosk: null },
    { label: 'Refunds', cash: report.refundCash, mpesa: report.refundMpesa, visa: report.refundCard, bank: null, withdrawal: report.refundWd, credits: null, advances: null, tax: report.taxRef, kiosk: null },
    { label: 'Expenses & stock', cash: report.purPaid + expCash + report.kPurPaid, mpesa: expMpesa, visa: expVisa, bank: expBank, withdrawal: null, credits: creditOut + expOther, advances: null, tax: null, kiosk: null },
    { label: 'Commissions', cash: commCash, mpesa: commMpesa, visa: commVisa, bank: commBank, withdrawal: null, credits: report.commPending + commOther, advances: null, tax: null, kiosk: null },
    { label: tillOpen ? 'Expected closing balance' : 'Closing balance', cash: closeBal.cash, mpesa: closeBal.mpesa, visa: closeBal.visa, bank: null, withdrawal: null, credits: creditBal, advances: report.advHeld, tax: null, kiosk: null },
    ...(variance.cash != null || variance.mpesa != null || variance.visa != null
      ? [{ label: 'Variance', cash: variance.cash, mpesa: variance.mpesa, visa: variance.visa, bank: null, withdrawal: null, credits: null, advances: null, tax: null, kiosk: null }]
      : []),
  ]
  /** Net change per channel — the till holds no bank or withdrawal float, so
   *  they have no opening/closing to diff. */
  const netCh: Record<string, number | null> = { cash: closeBal.cash - openBal.cash, mpesa: closeBal.mpesa - openBal.mpesa, visa: closeBal.visa - openBal.visa, bank: null, withdrawal: null }
  /** Channel columns — a money channel switched off in branch settings drops
   *  out of the matrix; credits and advances are channel-less, they always
   *  show. Withdrawal holds a column only while it stands on its own — folded
   *  into cash it's inside the cash figures already. */
  const chans = ([
    { key: 'cash' as const, label: 'Cash', hue: CH_HUE.cash },
    { key: 'mpesa' as const, label: 'M-Pesa', hue: CH_HUE.mpesa },
    { key: 'visa' as const, label: 'Visa', hue: CH_HUE.visa },
    { key: 'bank' as const, label: 'Bank', hue: CH_HUE.bank },
    { key: 'withdrawal' as const, label: 'Withdrawal', hue: CH_HUE.withdrawal },
  ]).filter((c) => c.key === 'withdrawal' ? methodOn(profile, 'withdrawal') && !wdCash : methodOn(profile, c.key) || (c.key === 'cash' && wdCash))
  /** Row totals skip advances — that money is already counted in its channel.
   *  Kiosk sales count — the kiosk's takings never touch the till channels. */
  const rowTotal = (r: MatrixRow) => sum([...chans.map((c) => r[c.key]), r.credits, r.kiosk].filter((c): c is number => c != null))
  const dash = <span className="text-slate-300 dark:text-slate-600">—</span>
  const cell = (v: number | null, hue: Hue) => (v == null ? dash : money(v, hue))
  const totalIn = report.payments.reduce((s, { p }) => s + Number(p.amount), 0) + report.deposits + report.kioskIn
  const totalOut = spending + report.drawCash + report.drawMpesa + report.drawCard + report.refundCash + report.refundWd + report.refundMpesa + report.refundCard + report.kPurPaid
  const net = totalIn - totalOut
  const committed = report.expPending + report.purPending + report.kPurOwed + report.owed
  const branchName = scope ?? report.stays[0]?.branch_name ?? report.sessions[0]?.branch_name ?? report.exp[0]?.branch_name ?? 'Branch'
  /** Company-wide view — ledger rows name their branch. */
  const multi = scope === 'All branches'
  const ready = Boolean(bookings.data && expenses.data && purchases.data && tills.data && referrals.data && kioskSales.data && kioskBuys.data)
  const error = bookings.error || expenses.error || purchases.error || tills.error || referrals.error || kioskSales.error || kioskBuys.error
  const loading = (bookings.loading || expenses.loading || purchases.loading || tills.loading || referrals.loading || kioskSales.loading || kioskBuys.loading) && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`General money flow report,${esc(fromD)} to ${esc(toD)}`)
    lines.push('')
    lines.push('MONEY FLOW BY CHANNEL')
    lines.push(['', ...chans.map((c) => c.label), 'Credits', 'Advances', 'Tax', 'Kiosk', 'Total'].map(esc).join(','))
    const csvNum = (n: number | null) => (n == null ? '' : n.toFixed(2))
    matrix.forEach((r) => lines.push([r.label, ...chans.map((c) => csvNum(r[c.key])), csvNum(r.credits), csvNum(r.advances), csvNum(r.tax), csvNum(r.kiosk), rowTotal(r).toFixed(2)].map(esc).join(',')))
    lines.push(['Net change', ...chans.map((c) => netCh[c.key]?.toFixed(2) ?? ''), '', '', '', '', chans.reduce((n, c) => n + (netCh[c.key] ?? 0), 0).toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push('SALES')
    lines.push('Date,Guest,Room,Receipt#,Method,Prepayment,Amount')
    report.payments.forEach(({ b, p }) => lines.push([fileTime(p), b.guest_name, b.room_name ?? '', p.receipt_number, p.method_label, p.prepayment ? 'Yes' : '', p.amount].map(esc).join(',')))
    lines.push(`Booking deposits (unallocated),${report.deposits.toFixed(2)}`)
    lines.push('')
    lines.push('KIOSK SALES')
    lines.push('Date,Receipt,Method,Items,Served by,Total')
    report.kiosk.forEach((r) => lines.push([r.created_at, r.number, r.method_label, r.lines.map((l) => `${l.item_name} x${l.quantity}`).join('; '), r.created_by_name ?? '', r.total].map(esc).join(',')))
    lines.push(`Kiosk sales total,${report.kioskIn.toFixed(2)}`)
    lines.push('')
    lines.push('EXPENSES')
    lines.push('Date,Type,Detail,Paid to,Status,Amount')
    report.out.forEach((r) => lines.push([r.at, r.kind, r.detail, r.payee, r.status, r.amount.toFixed(2)].map(esc).join(',')))
    lines.push(`of which referral commissions paid,${report.commPaid.toFixed(2)}`)
    lines.push('')
    lines.push('COMMITMENTS, CREDITS & ADVANCES')
    lines.push(`Pending expenses,${report.expPending.toFixed(2)}`)
    lines.push(`Pending commission payouts,${report.commPending.toFixed(2)}`)
    lines.push(`Pending stock purchases,${report.purPending.toFixed(2)}`)
    lines.push(`Kiosk stock still owed to suppliers,${report.kPurOwed.toFixed(2)}`)
    lines.push(`Outstanding guest balances,${report.owed.toFixed(2)}`)
    lines.push(`Credit vouchers issued,${report.credits.toFixed(2)}`)
    lines.push(`Advances collected this period,${advIn.toFixed(2)}`)
    lines.push(`Advance money still held,${report.advHeld.toFixed(2)}`)
    lines.push(`Gift vouchers redeemed,${report.gifts.length},${report.giftTotal.toFixed(2)}`)

    downloadCsv(`money-flow-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} onRefresh={() => { bookings.reload(); expenses.reload(); purchases.reload(); tills.reload(); referrals.reload(); corrections.reload(); kioskSales.reload(); kioskBuys.reload() }} ready={ready} title="General money flow report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { bookings.reload(); expenses.reload(); purchases.reload(); tills.reload(); referrals.reload(); kioskSales.reload(); kioskBuys.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-5">
            <Stat t={t} i={0} icon={TrendingUp} label="Sales" value={formatMoney(totalIn)} hint={`${report.payments.length} guest payments + deposits${report.kiosk.length ? ` · ${report.kiosk.length} kiosk sales` : ''}`} />
            <Stat t={t} i={1} icon={ArrowDownToLine} label="Expenses" value={formatMoney(totalOut)} hint="spending, commissions, stock & drawings" />
            <Stat t={t} i={2} icon={HandCoins} label="Commissions paid" value={formatMoney(report.commPaid)} hint={report.commPending ? `${formatMoney(report.commPending)} still pending` : 'within expenses'} />
            <Stat t={t} i={3} icon={Scale} label="Banking" value={formatMoney(net)} hint={net < 0 ? 'more went out than came in' : undefined} />
            <Stat t={t} i={4} icon={Wallet} label="Credits" value={formatMoney(committed)} hint="pending spend + guest balances" />
          </StatGroup>

          <section data-report-sheet className={`overflow-hidden ${t.radius} ${t.card}`}>
            <div data-sheet-head className="flex flex-wrap items-center justify-between gap-3 bg-slate-800 px-4 py-3.5 text-white sm:px-5 dark:bg-slate-900">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-white/10">
                  <ArrowLeftRight className="size-5" />
                </span>
                <div className="min-w-0">
                  <h2 className="break-words text-sm font-bold uppercase tracking-wider sm:text-base">General money flow report</h2>
                  <p className="break-words text-[11px] text-white/60">{branchName} · {rangeText}</p>
                </div>
              </div>
              <span className="text-[11px] text-white/80">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>
            </div>

            {/* ---- Money flow by channel — column view ---- */}
            <p className={`flex items-center justify-between gap-2 border-b px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.sky} ${TXT.sky}`}>
              Money flow by channel
              <button
                type="button"
                onClick={() => setShowTax((v) => !v)}
                title={showTax ? 'Hide the tax column' : 'Show the tax column'}
                className="grid size-5 shrink-0 place-items-center rounded hover:bg-sky-500/20"
              >
                {showTax ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </button>
            </p>
            <ListTable>
              <table className="sticky-col w-full min-w-[40rem] border-collapse text-left text-[11px]">
                <thead>
                  <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                    <th className={`${TH} ${t.muted}`}> </th>
                    {chans.map((c) => (
                      <th key={c.key} className={`${TH} text-right ${TXT[c.hue]}`}>{c.label}</th>
                    ))}
                    <th className={`${TH} text-right ${TXT.teal}`}>Credits</th>
                    <th className={`${TH} text-right ${TXT.violet}`}>Advances</th>
                    {showTax && <th className={`${TH} text-right ${TXT.amber}`} title="VAT share of the period's collections — a memo column, never added into totals">Tax</th>}
                    <th className={`${TH} text-right ${TXT.indigo}`}>Kiosk</th>
                    <th className={`${TH} text-right ${t.muted}`}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {matrix.map((r) => (
                    <tr key={r.label} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                      <td className={`${TD} text-xs font-semibold`}>{r.label}</td>
                      {chans.map((c) => (
                        <td key={c.key} className={`${TD} text-right`}>{cell(r[c.key], c.hue)}</td>
                      ))}
                      <td className={`${TD} text-right`}>{cell(r.credits, 'teal')}</td>
                      <td className={`${TD} text-right`}>{cell(r.advances, 'violet')}</td>
                      {showTax && <td className={`${TD} text-right`}>{cell(r.tax, 'amber')}</td>}
                      <td className={`${TD} text-right`}>{cell(r.kiosk, 'indigo')}</td>
                      <td className={`${TD} text-right font-semibold`}>{rowTotal(r) ? formatMoney(rowTotal(r)) : dash}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                    <td className={`border-r ${GRID} px-2 py-2.5`}>Net change</td>
                    {chans.map((c) => (
                      <td key={c.key} className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[c.hue]}`}>{netCh[c.key] != null ? formatMoney(netCh[c.key]!) : dash}</td>
                    ))}
                    <td className={`border-r ${GRID} px-2 py-2.5 text-right`}><span className="text-slate-400 dark:text-white/30">—</span></td>
                    <td className={`border-r ${GRID} px-2 py-2.5 text-right`}><span className="text-slate-400 dark:text-white/30">—</span></td>
                    {showTax && <td className={`border-r ${GRID} px-2 py-2.5 text-right`}><span className="text-slate-400 dark:text-white/30">—</span></td>}
                    <td className={`border-r ${GRID} px-2 py-2.5 text-right`}><span className="text-slate-400 dark:text-white/30">—</span></td>
                    <td className="px-2 py-2.5 text-right">{formatMoney(chans.reduce((n, c) => n + (netCh[c.key] ?? 0), 0))}</td>
                  </tr>
                </tfoot>
              </table>
            </ListTable>
            <p className={`px-4 py-2 text-[10px] leading-relaxed ${t.muted}`}>
              Opening &amp; closing come from the till sessions in this period — a still-open till reads "Expected closing balance", and the variance row appears once its counted close is entered.
              Credits = unpaid supplier bills plus guest balances &amp; credit vouchers still owed.
              Advances = prepayments &amp; deposits collected on reservations, and advance money still held — it's already inside the channel columns, so it isn't added into row totals.
              Advance utilised = earlier collections earned by this period's nights — not a new sale.
              Tax = the VAT share of the period's collections on bookings carrying a tax reference — a memo column, never added into row totals.
              Kiosk = sales taken at the kiosk — its takings don't pass through the reception till; kiosk stock buys pay out like cash expenses.
              Bank transfers ride their own column — the till holds no bank float, so its opening, closing and drawings show a dash.
              {methodOn(profile, 'withdrawal') ? (wdCash ? ' Withdrawal collections count as cash — the branch folds them into the cash column.' : ' Withdrawals ride their own column — the till holds no withdrawal float, so its opening, closing and drawings show a dash.') : ''}
              {report.otherIn ? ` Other-method collections this period: ${formatMoney(report.otherIn)}.` : ''}
            </p>

            {/* ---- Expenses ledger ---- */}
            <p className={`border-b px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.rose} ${TXT.rose}`}>Money out — spending, commissions, stock, drawings &amp; refunds</p>
            {!report.out.length ? (
              <div className="p-5">
                <Empty t={t} icon={Banknote} title="Nothing went out in this period" text="Paid expenses, commission payouts, stock purchases, kiosk stock, till drawings and refunds in the selected dates appear here." />
              </div>
            ) : (
              <ListTable>
                <table className="sticky-col-2 w-full min-w-[44rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      <th className={`${TH} ${t.muted}`}>Date</th>
                      <th className={`${TH} ${t.muted}`}>Type</th>
                      <th className={`${TH} ${t.muted}`}>Details</th>
                      <th className={`${TH} ${t.muted}`}>Paid to</th>
                      <th className={`${TH} ${t.muted}`}>Status</th>
                      <th className={`${TH} text-right ${TXT.rose}`}>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.out.map((r, i) => (
                      <tr key={r.id} className={`odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04] ${r.counted ? '' : 'opacity-60'}`}>
                        <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                        <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(r.at)}</td>
                        <td className={`${TD} font-semibold ${TXT[OUT_HUE[r.kind] ?? 'slate']}`}>{r.kind}</td>
                        <td className={`${TD} font-medium`}>
                          {r.detail}
                          {multi && r.branch && <span className={`block text-[10px] ${t.muted}`}>{r.branch}</span>}
                        </td>
                        <td className={TD}>{r.payee}</td>
                        <td className={TD}><Pill tone={r.tone}>{r.status}</Pill></td>
                        <td className={`${TD} text-right font-semibold ${TXT.rose}`}>{formatMoney(r.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={6}>Total expenses</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(totalOut)}</td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
            <CorrectionsPanel t={t} me={me} rows={corrections.data ?? []} multi={multi} />
          </section>
        </>
      )}
    </>
  )
}
