import { ArrowDownToLine, ArrowLeftRight, Banknote, Eye, EyeOff, HandCoins, Scale, TrendingUp, Wallet } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat, StatGroup, type Tone } from '../../components/hr/ui'
import { bnb, clientKeyOf, DRAWING_LABEL, methodOn, withdrawalAsCash, type Expense, type PaymentMethod, type TillSession } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import { isBranchRole } from '../../lib/roles'
import {
  BAND, CH_HUE, CellLink, CorrectionsPanel, GRID, RangePanel, SheetBoundary, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, fileTime, fmtDT, money, moneyIn, payTime, referralDest, refundLeg, roomDest, sum, taxShare, useReportRange, type Hue,
} from './reportTools'
import type { AccountPageProps } from './types'

const PAY_TONE: Record<string, Tone> = { paid: 'green', pending: 'amber' }
const OUT_HUE: Record<string, Hue> = { Expense: 'rose', Commission: 'fuchsia', Stock: 'violet', Drawing: 'slate', Kiosk: 'indigo', Refund: 'teal' }
/** Kiosk deliveries can be part-paid — green once settled, amber part, red unpaid. */
const KIOSK_PAY_TONE: Record<string, Tone> = { paid: 'green', partial: 'amber', unpaid: 'red' }

/** A labelled row of the channel matrix — `null` cells draw a dash. Advances is
 *  a memo column: that money already sits inside the channel columns. Tax is a
 *  memo too — the VAT share of the money, display only, never in row totals.
 *  `memo` marks a row whose Credits figure is the same kind — settled money
 *  already inside the channels, so it stays out of the row total.
 *  Kiosk holds its own takings — its column is real money, just never in the till. */
type MatrixRow = { label: string; cash: number | null; mpesa: number | null; visa: number | null; bank: number | null; withdrawal: number | null; credits: number | null; advances: number | null; tax: number | null; kiosk: number | null; memo?: boolean; /** Channel cells drawn red — marks money settling a previous credit. */ danger?: boolean }

export default function MoneyFlowReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <MoneyFlowBody {...props} />
    </SheetBoundary>
  )
}

function MoneyFlowBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, sessionLabel, sessionFilter, staffFilter, forStaff, from, to, inRange, overlaps, rangeText, profile, tillsApi: tills } = useReportRange(me, branch)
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
    const live = all.filter((b) => b.status !== 'cancelled' && forStaff(b.created_by))
    const stays = live.filter((b) => overlaps(b.start, b.end))
    /** The period's till sessions — a till belongs to the day it opened, so
     *  the filter's list already claims the ones this period owns. A picked
     *  session narrows the figures to it alone. */
    const sessions = sessionFilter.selected == null
      ? sessionFilter.sessions
      : sessionFilter.sessions.filter((s) => s.id === sessionFilter.selected)
    const sessionIds = new Set(sessions.map((s) => s.id))
    /** Money only moves inside a till window — the desk can't collect or
     *  spend with the till closed, and a `till` pick re-stamps the record
     *  into the named session. So the flow rows count records stamped inside
     *  a listed session's window, full span: money filed into a till that
     *  opened before the period belongs to that session's own day — it
     *  mustn't pad these sales while its balances stay outside the matrix.
     *  The window isn't clipped to the period because the session's
     *  expected/closing figures cover it whole — one set of books on both
     *  sides is what lets a channel column foot to its closing balance. */
    const inSession = (iso: string) => {
      const d = new Date(iso)
      return sessions.some((s) => d >= new Date(s.opened_at) && d < new Date(s.closed_at ?? Date.now()))
    }
    /** Session-owned records — expenses & stock buys carry the session id
     *  straight, so it decides when recorded; a legacy row without one falls
     *  back to the window test. */
    const belongs = (sid: number | null | undefined, iso: string) => (sid != null ? sessionIds.has(sid) : inSession(iso))
    /** Which listed session a filing stamp lands in — a refund's operator is
     *  whoever held that till. */
    const sessionOf = (iso: string) => {
      const d = new Date(iso)
      return sessions.find((s) => d >= new Date(s.opened_at) && d < new Date(s.closed_at ?? Date.now()))
    }
    /** Guest receipts filed inside the period's sessions — the actual money
     *  coming in. The same legs the till counts: any booking status (a
     *  cancelled booking's receipt really entered the drawer), live payments
     *  only, bucketed on their filing stamp (`created_at`) so the channel
     *  totals always agree with a session's `*_in` figures. Marker and
     *  settlement legs are out — a 'later'/'balance' mark moves no money and
     *  a 'voucher' leg spends held client credit, so none of them pass
     *  through a till channel (voucher credit that settles a left-owing
     *  balance still shows — under Credits paid). */
    const SETTLE_METHODS: PaymentMethod[] = ['voucher', 'later', 'balance']
    const payments = all.flatMap((b) => (b.payments ?? []).map((p) => ({ b, p }))).filter(({ p }) => moneyIn(p) && !SETTLE_METHODS.includes(p.method) && inSession(fileTime(p)) && forStaff(p.created_by))
      .sort((a, b) => fileTime(a.p).localeCompare(fileTime(b.p)))
    /** Refunds handed back through the period's sessions — negative legs,
     *  money out of the till like a drawing. */
    const refunds = all.flatMap((b) => (b.payments ?? []).map((p) => ({ b, p }))).filter(({ p }) => refundLeg(p) && inSession(fileTime(p)) && forStaff(p.created_by))
    const by = (...ms: PaymentMethod[]) => sum(payments.filter(({ p }) => ms.includes(p.method)).map(({ p }) => Number(p.amount)))
    /** Credit-settling legs inside the period's collections — live money
     *  recorded after the stay's real checkout, the same rule the till's
     *  `credit_paid` counts. Split per channel for the Credits paid row. */
    const creditLegs = payments.filter(({ b, p }) => b.actual_end != null && payTime(p) > b.actual_end)
    const creditBy = (...ms: PaymentMethod[]) => sum(creditLegs.filter(({ p }) => ms.includes(p.method)).map(({ p }) => Number(p.amount)))
    /** Branch spending filed under the period's sessions. */
    const exp = (expenses.data ?? []).filter((e) => belongs(e.session, e.created_at) && forStaff(e.created_by))
    const pur = (purchases.data ?? []).filter((p) => belongs(p.session, p.created_at) && forStaff(p.created_by))
    /** Kiosk takings in the period — held at the kiosk, never in the till;
     *  the kiosk needs no session, so its money keeps the calendar window. */
    const kiosk = (kioskSales.data ?? []).filter((r) => inRange(r.created_at) && forStaff(r.created_by))
    /** Kiosk stock deliveries — `amount_paid` is what actually left the branch. */
    const kPur = (kioskBuys.data ?? []).filter((p) => inRange(p.created_at) && forStaff(p.created_by))
    /** Money pulled out of the till mid-session, per channel — a drawing's
     *  stamp sits inside its own session's window by construction. */
    const drawings = sessions.flatMap((s) => s.drawings.map((d) => ({ s, d }))).filter(({ d }) => forStaff(d.created_by))
    /** Unified money-out ledger — expenses, stock buys and till drawings, oldest
     *  first. Commission rows carry their voucher (`ref`) so they can list the
     *  referred client, the house and the receipt in their own columns. */
    const out = [
      ...exp.map((e) => ({
        id: `e${e.id}`, at: e.created_at, kind: e.category === 'commission' ? 'Commission' : 'Expense', branch: e.branch_name,
        detail: `${e.category_label} — ${e.name}`, payee: e.supplier_name || '—', payeePhone: e.supplier_phone || '',
        status: e.payment_status_label, tone: PAY_TONE[e.payment_status] ?? 'slate' as Tone,
        amount: Number(e.amount), counted: e.payment_status === 'paid',
        refId: e.referral, ref: e.referral_detail,
        session: e.session, by: e.created_by_name,
      })),
      ...pur.map((p) => ({
        id: `p${p.id}`, at: p.created_at, kind: 'Stock', branch: p.branch_name,
        detail: `${p.item} ×${p.quantity}`, payee: p.supplier_name || '—', payeePhone: p.supplier_phone || '',
        status: p.payment_status_label, tone: PAY_TONE[p.payment_status] ?? 'slate' as Tone,
        amount: Number(p.total), counted: p.payment_status === 'paid',
        refId: null as number | null, ref: null as Expense['referral_detail'],
        session: p.session, by: p.created_by_name,
      })),
      ...drawings.map(({ s, d }) => ({
        id: `d${d.id}`, at: d.created_at, kind: 'Drawing', branch: s.branch_name,
        detail: d.reason || 'Till drawing', payee: d.given_to || '—', payeePhone: '',
        status: DRAWING_LABEL[d.method], tone: 'blue' as Tone,
        amount: Number(d.amount), counted: true,
        refId: null as number | null, ref: null as Expense['referral_detail'],
        session: s.id, by: d.created_by_name,
      })),
      ...kPur.map((p) => ({
        id: `k${p.id}`, at: p.created_at, kind: 'Kiosk', branch: p.branch_name,
        detail: `${p.number} — ${p.lines.map((l) => `${l.item_name} ×${l.quantity}`).join(', ')}${p.payment_status === 'partial' ? ` · paid ${p.amount_paid}` : ''}`,
        payee: p.supplier_name || '—', payeePhone: p.supplier_phone || '',
        status: p.payment_status_label, tone: KIOSK_PAY_TONE[p.payment_status] ?? 'slate' as Tone,
        amount: Number(p.total), counted: p.payment_status === 'paid',
        refId: null as number | null, ref: null as Expense['referral_detail'],
        session: null as number | null, by: p.created_by_name,
      })),
      ...refunds.map(({ b, p }) => ({
        id: `r${p.id}`, at: fileTime(p), kind: 'Refund', branch: b.branch_name,
        detail: p.reference || 'Guest refund', payee: b.guest_name || '—', payeePhone: b.guest_phone || '',
        status: p.method_label, tone: 'teal' as Tone,
        amount: -Number(p.amount), counted: true,
        refId: null as number | null, ref: null as Expense['referral_detail'],
        session: null as number | null, by: p.created_by_name ?? ((s) => s ? s.opened_by_name : null)(sessionOf(fileTime(p))) ?? null,
      })),
    ].sort((a, b) => a.at.localeCompare(b.at))
    return {
      stays,
      payments,
      /** Advance money taken on reservations — the prepaid slice of `payments`. */
      prepaid: sum(payments.filter(({ p }) => p.prepayment).map(({ p }) => Number(p.amount))),
      /** Legacy deposits recorded inside the period's sessions — the other
       *  half of advances in. A deposit can't be collected with the till
       *  closed, so its stamp always lands inside a session window. */
      depIn: sum(all.filter((b) => Number(b.deposit) > 0 && inSession(b.created_at) && forStaff(b.created_by)).map((b) => Number(b.deposit))),
      /** Advance money still held at period end — everything collected on
       *  reservations yet to arrive, plus overpayments owed back to guests. */
      advHeld: sum(live.map((b) => {
        const money = Number(b.deposit ?? 0) + sum((b.payments ?? []).filter((p) => !p.voided_at).map((p) => Number(p.amount)))
        return b.status === 'reserved' ? money : Math.max(0, -Number(b.balance))
      })),
      /** Advance utilised — earlier collections earned by this period's
       *  nights. Not a new sale; the money counted when it moved. */
      advUsed: sum(stays.map((b) => advanceUsed(b, from, to))),
      /** Client credit settled inside the period's sessions — money recorded
       *  after a stay's checkout, on any channel or a redeemed voucher. A memo
       *  like advances: the money already sits inside the channel columns. */
      creditPaid: sum(sessions.map((s) => Number(s.credit_paid))),
      /** That settlement split by the channel that collected it — the slice
       *  of each Sales channel figure that was paying off a previous credit.
       *  Voucher/balance and 'other' legs carry no channel; they stay lumped
       *  under the row's Credits cell. */
      creditCh: {
        cash: creditBy('cash', ...(wdCash ? (['withdrawal'] as PaymentMethod[]) : [])),
        mpesa: creditBy('mpesa'),
        visa: creditBy('visa'),
        bank: creditBy('bank'),
        withdrawal: creditBy('withdrawal'),
      },
      /** VAT share of the period's collections — a memo figure: of the money
       *  in, how much is invoiced VAT on tax-referenced bookings. */
      taxIn: sum(payments.map(({ b, p }) => taxShare(b, Number(p.amount)))) +
        sum(all.filter((b) => Number(b.deposit) > 0 && inSession(b.created_at) && forStaff(b.created_by)).map((b) => taxShare(b, Number(b.deposit)))),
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
      /** The money-out ledger split — referral payouts ride their own table
       *  with client, house and receipt columns; everything else keeps the
       *  plain spending ledger. */
      comms: out.filter((r) => r.kind === 'Commission'),
      spends: out.filter((r) => r.kind !== 'Commission'),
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
      gifts: (referrals.data ?? []).filter((r) => r.redeemed_at && inRange(r.redeemed_at) && forStaff(r.redeemed_by)),
      giftTotal: sum((referrals.data ?? []).filter((r) => r.redeemed_at && inRange(r.redeemed_at) && forStaff(r.redeemed_by)).map((r) => Number(r.commission))),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, expenses.data, purchases.data, tills.data, referrals.data, kioskSales.data, kioskBuys.data, fromD, toD, sessionFilter.selected, staffFilter.selected, wdCash])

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
  /** Till floats of the period's sessions — the opening row. */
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
  /** Zero draws a dash — a channel that settled no credit stays blank. */
  const nz = (v: number) => (v ? v : null)
  const matrix: MatrixRow[] = [
    { label: 'Opening balance', cash: openBal.cash, mpesa: openBal.mpesa, visa: openBal.visa, bank: null, withdrawal: null, credits: null, advances: null, tax: null, kiosk: null },
    { label: 'Sales', cash: report.cashIn, mpesa: report.mpesaIn, visa: report.visaIn, bank: report.bankIn, withdrawal: report.withdrawalIn, credits: null, advances: advIn, tax: report.taxIn, kiosk: report.kioskIn },
    { label: 'Advance utilised', cash: null, mpesa: null, visa: null, bank: null, withdrawal: null, credits: null, advances: -report.advUsed, tax: null, kiosk: null },
    ...(report.creditPaid
      ? [{
          label: 'Credits paid',
          cash: nz(report.creditCh.cash), mpesa: nz(report.creditCh.mpesa), visa: nz(report.creditCh.visa),
          bank: nz(report.creditCh.bank), withdrawal: nz(report.creditCh.withdrawal),
          /** Channel-less settlement — voucher/balance & 'other' legs. */
          credits: nz(report.creditPaid - sum(Object.values(report.creditCh))),
          advances: null, tax: null, kiosk: null, memo: true, danger: true,
        }]
      : []),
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
  /** Row totals skip advances — that money is already counted in its channel —
   *  and a memo row's credits, the same money already inside them.
   *  Kiosk sales count — the kiosk's takings never touch the till channels. */
  const rowTotal = (r: MatrixRow) => sum([...chans.map((c) => r[c.key]), ...(r.memo ? [] : [r.credits]), r.kiosk].filter((c): c is number => c != null))
  const dash = <span className="text-slate-300 dark:text-slate-600">—</span>
  const cell = (v: number | null, hue: Hue) => (v == null ? dash : money(v, hue))
  const totalIn = report.payments.reduce((s, { p }) => s + Number(p.amount), 0) + report.depIn + report.kioskIn
  const totalOut = spending + report.drawCash + report.drawMpesa + report.drawCard + report.refundCash + report.refundWd + report.refundMpesa + report.refundCard + report.kPurPaid
  const net = totalIn - totalOut
  const committed = report.expPending + report.purPending + report.kPurOwed + report.owed
  const branchName = scope ?? report.stays[0]?.branch_name ?? report.sessions[0]?.branch_name ?? report.exp[0]?.branch_name ?? 'Branch'
  /** Company-wide view — ledger rows name their branch. */
  const multi = scope === 'All branches'
  const ready = Boolean(bookings.data && expenses.data && purchases.data && tills.data && referrals.data && kioskSales.data && kioskBuys.data)
  const error = bookings.error || expenses.error || purchases.error || tills.error || referrals.error || kioskSales.error || kioskBuys.error
  const loading = (bookings.loading || expenses.loading || purchases.loading || tills.loading || referrals.loading || kioskSales.loading || kioskBuys.loading) && !ready

  /** "6 Dec, 09:19 → 7 Dec, 00:08" — a running session ends at "now". */
  const sessionSpan = (s: TillSession) => {
    const dmy = (d: Date) => d.toLocaleDateString([], { day: 'numeric', month: 'short' })
    const hm = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    const a = new Date(s.opened_at)
    return `${dmy(a)}, ${hm(a)} → ${s.closed_at ? `${dmy(new Date(s.closed_at))}, ${hm(new Date(s.closed_at))}` : 'now'}`
  }
  const sessionById = new Map(sessionFilter.sessions.map((s) => [s.id, s]))
  /** The commission ledger laid out on the user-session timeline — each block
   *  is the till session that paid the vouchers under it, so the sheet reads
   *  who held the till when the money went out, then who received it. `comms`
   *  is already chronological, so groups fall out in timeline order. */
  const commGroups = (() => {
    const groups = new Map<string, { label: string; at: string; rows: typeof report.comms; total: number }>()
    for (const r of report.comms) {
      const s = r.session != null ? sessionById.get(r.session) : undefined
      const key = s ? `s${s.id}` : r.session != null ? `x${r.session}` : 'none'
      const label = s
        ? `${s.opened_by_name ?? 'Day session'} · ${sessionSpan(s)}`
        : r.session != null
          ? `Session #${r.session}${r.by ? ` · ${r.by}` : ''}`
          : r.by ? `Recorded by ${r.by}` : 'No till session'
      const g = groups.get(key) ?? { label, at: s?.opened_at ?? r.at, rows: [], total: 0 }
      g.rows.push(r)
      if (r.counted) g.total += r.amount
      groups.set(key, g)
    }
    return [...groups.entries()].map(([key, g]) => ({ key, ...g })).sort((a, b) => a.at.localeCompare(b.at))
  })()

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} onRefresh={() => { bookings.reload(); expenses.reload(); purchases.reload(); tills.reload(); referrals.reload(); corrections.reload(); kioskSales.reload(); kioskBuys.reload() }} ready={ready} title="General money flow report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} staffFilter={staffFilter} rangeText={rangeText} />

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
                        <td key={c.key} className={`${TD} text-right`}>{cell(r[c.key], r.danger ? 'rose' : c.hue)}</td>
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
              A till belongs to the day it opened, so the sales, spending and refund rows count the money filed inside these sessions' windows — anything stamped into a till that opened earlier stays on that session's own day.
              Credits = unpaid supplier bills plus guest balances &amp; credit vouchers still owed.
              Credits paid = client credit settled inside the period's sessions, listed in red under the channel that collected it — the money already sits inside the Sales channel columns, so it's a memo row that isn't added into the totals (credit settled by voucher or house balance stays under Credits).
              Advances = prepayments &amp; deposits collected on reservations, and advance money still held — it's already inside the channel columns, so it isn't added into row totals.
              Advance utilised = earlier collections earned by this period's nights — not a new sale.
              Tax = the VAT share of the period's collections on bookings carrying a tax reference — a memo column, never added into row totals.
              Kiosk = sales taken at the kiosk — its takings don't pass through the reception till; kiosk stock buys pay out like cash expenses.
              Bank transfers ride their own column — the till holds no bank float, so its opening, closing and drawings show a dash.
              {methodOn(profile, 'withdrawal') ? (wdCash ? ' Withdrawal collections count as cash — the branch folds them into the cash column.' : ' Withdrawals ride their own column — the till holds no withdrawal float, so its opening, closing and drawings show a dash.') : ''}
              {report.otherIn ? ` Other-method collections this period: ${formatMoney(report.otherIn)}.` : ''}
            </p>

            {/* ---- Money out — commissions and expenses ledgers ---- */}
            <p className={`border-b px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.rose} ${TXT.rose}`}>Money out — spending, commissions, stock, drawings &amp; refunds</p>
            {!report.out.length ? (
              <div className="p-5">
                <Empty t={t} icon={Banknote} title="Nothing went out in this period" text="Paid expenses, commission payouts, stock purchases, kiosk stock, till drawings and refunds in the selected dates appear here." />
              </div>
            ) : (
              <>
                {commGroups.map((g) => (
                  <Fragment key={g.key}>
                    {/* One block per till session — the header names who held the
                        till (the user session timeline); the rows name who was paid. */}
                    <p className={`border-b px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.fuchsia} ${TXT.fuchsia}`}>
                      Referral commissions · {g.label}
                    </p>
                    <ListTable>
                      <table className="sticky-col-2 w-full min-w-[56rem] border-collapse text-left text-[11px]">
                        <thead>
                          <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                            <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                            <th className={`${TH} ${t.muted}`}>Date</th>
                            <th className={`${TH} ${t.muted}`}>Receipt</th>
                            <th className={`${TH} ${t.muted}`}>Client details</th>
                            <th className={`${TH} ${t.muted}`}>House</th>
                            <th className={`${TH} ${t.muted}`}>Paid to</th>
                            <th className={`${TH} ${t.muted}`}>Status</th>
                            <th className={`${TH} ${t.muted}`}>By</th>
                            <th className={`${TH} text-right ${TXT.fuchsia}`}>Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.rows.map((r, i) => (
                            <tr key={r.id} className={`odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04] ${r.counted ? '' : 'opacity-60'}`}>
                              <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                              <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(r.at)}</td>
                              <td className={`${TD} font-mono font-semibold ${TXT.fuchsia}`}>
                                {r.ref ? (
                                  <>
                                    <CellLink to={referralDest(me, r.refId)} title="Open voucher">{r.ref.voucher_code}</CellLink>
                                    <span className={`block font-sans text-[10px] font-normal ${t.muted}`}>Booking #{r.ref.booking}</span>
                                    {multi && r.branch && <span className={`block font-sans text-[10px] font-normal ${t.muted}`}>{r.branch}</span>}
                                  </>
                                ) : dash}
                              </td>
                              <td className={TD}>
                                {r.ref ? (
                                  <>
                                    <CellLink
                                      to={clientDest(me, clientKeyOf({ name: r.ref.guest_name, phone: r.ref.guest_phone, email: '', id_number: '' }))}
                                      title="Open client portal"
                                      className="block font-medium"
                                    >
                                      {r.ref.guest_name}
                                    </CellLink>
                                    <span className={t.muted}>{r.ref.guest_phone}</span>
                                  </>
                                ) : <span className={t.muted}>{r.detail}</span>}
                              </td>
                              <td className={`${TD} font-medium`}>
                                {r.ref ? <CellLink to={roomDest(me, r.ref.room)} title="Open room">{r.ref.room_name ?? dash}</CellLink> : dash}
                              </td>
                              <td className={TD}>
                                {r.payee}
                                {r.payeePhone && <span className={`block text-[10px] ${t.muted}`}>{r.payeePhone}</span>}
                              </td>
                              <td className={TD}><Pill tone={r.tone}>{r.status}</Pill></td>
                              <td className={`${TD} ${t.muted}`}>{r.by ?? dash}</td>
                              <td className={`${TD} text-right font-semibold ${TXT.fuchsia}`}>{formatMoney(r.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                            <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={8}>Session total — {g.rows.length} {g.rows.length === 1 ? 'payout' : 'payouts'}</td>
                            <td className={`px-2 py-2.5 text-right ${TXT.fuchsia}`}>{formatMoney(g.total)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </ListTable>
                  </Fragment>
                ))}
                {commGroups.length > 1 && (
                  <p className={`border-b px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.fuchsia} ${TXT.fuchsia}`}>
                    Total commissions — {formatMoney(report.commPaid)}
                  </p>
                )}
                {report.spends.length > 0 && (
                  <>
                    <p className={`${report.comms.length ? `border-t ${GRID} ` : ''}border-b px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.rose} ${TXT.rose}`}>Expenses — spending, stock, drawings &amp; refunds</p>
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
                            <th className={`${TH} ${t.muted}`}>By</th>
                            <th className={`${TH} text-right ${TXT.rose}`}>Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {report.spends.map((r, i) => (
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
                              <td className={`${TD} ${t.muted}`}>{r.by ?? dash}</td>
                              <td className={`${TD} text-right font-semibold ${TXT.rose}`}>{formatMoney(r.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                            <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={7}>Total expenses</td>
                            <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(totalOut - report.commPaid)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </ListTable>
                  </>
                )}
              </>
            )}
            <CorrectionsPanel t={t} me={me} rows={(corrections.data ?? []).filter((c) => forStaff(c.corrected_by))} multi={multi} />
          </section>
        </>
      )}
    </>
  )
}
