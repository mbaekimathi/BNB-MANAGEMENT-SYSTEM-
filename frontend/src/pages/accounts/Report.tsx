import { AnimatePresence } from 'framer-motion'
import { ArrowDownToLine, Banknote, BedDouble, CreditCard, Eye, EyeOff, HandCoins, Landmark, Printer, Smartphone, Wallet } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup } from '../../components/hr/ui'
import { bnb, checkoutRelease, clientKey, methodOn, withdrawalAsCash, type Booking, type BookingPayment, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import type { WorkspaceTheme } from '../../lib/workspaces'
import { printPaymentReceipts, receiptPayment } from '../receiptDoc'
import { Dialog, DialogFooter } from './Dialog'
import {
  CH_HUE, CellLink, CorrectionsPanel, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, earnedAt, fileTime, fmtDT, money, moneyIn, payTime, referralDest, refundLeg, roomDest, sum, taxShare, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

export default function Report(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <ReportBody {...props} />
    </SheetBoundary>
  )
}

function ReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, sessionLabel, sessionFilter, staffFilter, forStaff, from, to, inRange, rangeText, profile, tillsApi: tills } = useReportRange(me, branch)
  // Every list is bounded server-side by the period — the page filters the
  // returned rows by the same window, so results match at a fraction of the
  // payload.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch, activity_from: fromISO, activity_to: toISO }), [branch, fromISO, toISO])
  const rooms = useApi(() => bnb.rooms({ branch }), [branch])
  const expenses = useApi(() => bnb.expenses({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const purchases = useApi(() => bnb.purchases({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const referrals = useApi(() => bnb.referrals({ limit: 500, branch, redeemed_from: fromISO, redeemed_to: toISO }), [branch, fromISO, toISO])
  /** Till sessions come with the range hook — no second fetch here. */
  const corrections = useApi(() => bnb.paymentCorrections({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])

  const roomById = useMemo(() => new Map((rooms.data ?? []).map((r) => [r.id, r])), [rooms.data])
  /** A room's card price — the day-rest flat rate when the stay is one. */
  const listed = (room: number | null | undefined, dayRest = false) => {
    const r = room != null ? roomById.get(room) : undefined
    return r ? Number(dayRest ? (r.day_rest_price ?? r.price) : r.price) : undefined
  }

  /** Withdrawals folded into cash — the branch's "count withdrawals as cash"
   *  switch. Off, the channel keeps its own column below. */
  const wdCash = withdrawalAsCash(profile)
  /** 'Listed prices only' leads the Rate column with the room's card price —
   *  off, only the rates the desk agreed at check-in show. */
  const listedOnly = !!profile?.listed_prices_only
  /** The Tax column is a memo — the eye toggle drops it without touching the maths. */
  const [showTax, setShowTax] = useState(true)

  const report = useMemo(() => {
    const all = bookings.data ?? []
    const live = all.filter((b) => b.status !== 'cancelled' && forStaff(b.created_by))
    /** A stay lists on the day it STARTED — an overnight check-in departing
     *  this morning belongs to the day it opened, like a till session, so a
     *  one-day pick doesn't list the previous evening's entries. A stay that
     *  only moved money inside the window still lists via `moneyed`. */
    const stays = live
      .filter((b) => inRange(b.start))
      .sort((a, b) => (a.room_name ?? '').localeCompare(b.room_name ?? '', undefined, { numeric: true }) || a.start.localeCompare(b.start))
    /** Bookings outside the stay list whose money still filed into the
     *  period — a past stay's checkout settlement, a future reservation's
     *  prepayment or a cancelled booking's receipt landed in the till, so
     *  the ledger lists them too. */
    const stayIds = new Set(stays.map((b) => b.id))
    /** Money filed by the picked member pulls another member's booking into
     *  their view — the row then shows only that member's own legs. */
    const moneyed = all.filter(
      (b) => !stayIds.has(b.id) && (b.payments ?? []).some((p) => moneyIn(p) && inRange(fileTime(p)) && forStaff(p.created_by)),
    )
    /** Ledger rows — per-booking money split by payment channel. Payments
     *  bucket on their filing stamp (`created_at`), the same rule the till
     *  reports on, so the channel columns always agree with a session's
     *  `*_in` totals. */
    const rows = [...stays, ...moneyed].map((b) => {
      const pays = (b.payments ?? []).filter((p) => inRange(fileTime(p)) && forStaff(p.created_by))
      const by = (...ms: PaymentMethod[]) => sum(pays.filter((p) => moneyIn(p) && ms.includes(p.method)).map((p) => Number(p.amount)))
      const cash = by('cash', ...(wdCash ? (['withdrawal'] as PaymentMethod[]) : []))
      const mpesa = by('mpesa')
      const visa = by('visa')
      const bank = by('bank')
      const withdrawal = by('withdrawal')
      const other = by('other')
      const collected = cash + mpesa + visa + bank + other + (wdCash ? 0 : withdrawal)
      /** Credit-settling legs — live money recorded after the stay's real
       *  checkout (a completed stay takes no payments), the same rule the
       *  till's `credit_paid` counts. */
      const settle = (p: BookingPayment) => moneyIn(p) && b.actual_end != null && payTime(p) > b.actual_end
      const creditBy = (...ms: PaymentMethod[]) => sum(pays.filter((p) => settle(p) && ms.includes(p.method)).map((p) => Number(p.amount)))
      /** Deposit money filed inside the period — channel-less money in. */
      const depIn = Number(b.deposit ?? 0) > 0 && inRange(b.created_at) ? Number(b.deposit) : 0
      /** Settled before the period — earlier live payments of any method
       *  plus the deposit when the booking itself predates the window. */
      const payBefore =
        sum((b.payments ?? []).filter((p) => !p.voided_at && new Date(fileTime(p)) < from && forStaff(p.created_by)).map((p) => Number(p.amount))) +
        (new Date(b.created_at) < from ? Number(b.deposit ?? 0) : 0)
      /** Bill balance at period end — the same closing maths the room report
       *  runs: billed-to-date minus everything settled minus refunds (a refund
       *  leg is negative, so it re-opens the debt). Positive = money owed. */
      const closing =
        earnedAt(b, to, listed) - payBefore -
        sum(pays.filter(moneyIn).map((p) => Number(p.amount))) - depIn -
        sum(pays.filter(refundLeg).map((p) => Number(p.amount)))
      return {
        b,
        cash,
        mpesa,
        visa,
        bank,
        withdrawal,
        other,
        collected,
        /** Advances received in the period — prepayments collected plus the
         *  deposit when the booking was created inside it. */
        advIn: sum(pays.filter((p) => p.prepayment && !p.voided_at).map((p) => Number(p.amount))) + depIn,
        /** Client credit settled in the period, per channel — the slice of
         *  each channel figure that was settling a left-owing balance. A memo
         *  like tax: the money already sits inside the channel columns. */
        credit: {
          cash: creditBy('cash', ...(wdCash ? (['withdrawal'] as PaymentMethod[]) : [])),
          mpesa: creditBy('mpesa'),
          visa: creditBy('visa'),
          bank: creditBy('bank'),
          withdrawal: creditBy('withdrawal'),
        },
        /** All credit settled on the row — counts channel-less legs too
         *  (a voucher leg settling a debt moves no till money). */
        creditPaid: sum(pays.filter(settle).map((p) => Number(p.amount))),
        /** Still owed on the bill — the slice of the rate no channel, advance
         *  or credit leg covered; unpaid and out-on-credit stays land here. */
        due: Math.max(0, closing),
        /** House credit applied inside the period — 'voucher'/'balance' legs
         *  settle the bill without moving till money, so no channel counts
         *  them; a memo figure like tax, never added into totals. */
        creditIn: sum(pays.filter((p) => moneyIn(p) && (p.method === 'voucher' || p.method === 'balance')).map((p) => Number(p.amount))),
        /** VAT share of the period's collections — a memo column; the money
         *  itself already sits inside the channel columns. */
        tax: taxShare(b, collected + depIn),
        /** Advance utilised — earlier money earned by this period's nights,
         *  not a fresh sale (it counted when it moved). */
        used: advanceUsed(b, from, to, listed),
        /** Advance still held — settled money ahead of the nights slept. */
        advance: checkoutRelease(b, +to),
        receipts: pays.filter((p) => !p.voided_at).map((p) => (p.reference ? `${p.receipt_number} ${p.reference}` : p.receipt_number)).join(', '),
      }
    })
    /** Per-room rollup — the general report: one line a room, its stay
     *  count (the "stars") and the pooled channel totals across its stays.
     *  Bookings with no room allocated bucket by name under their branch. */
    const roomGroups = new Map<string, { key: string; room: number | null; name: string; branch: string | null; rows: typeof rows }>()
    for (const r of rows) {
      const key = r.b.room != null ? `room-${r.b.room}` : `none-${r.b.branch}-${r.b.room_name ?? ''}`
      const g = roomGroups.get(key) ?? { key, room: r.b.room, name: r.b.room_name ?? '—', branch: r.b.branch_name, rows: [] as typeof rows }
      g.rows.push(r)
      roomGroups.set(key, g)
    }
    const roomRows = [...roomGroups.values()].map((g) => ({
      ...g,
      stays: g.rows.length,
      nights: sum(g.rows.map((r) => r.b.nights)),
      /** The effective rates the room's stays billed at — agreed rate else
       *  the listed price (a day rest's flat charge). */
      rates: [...new Set(g.rows.map((r) => Number(r.b.nightly)).filter((n) => n > 0))],
      cash: sum(g.rows.map((r) => r.cash)),
      mpesa: sum(g.rows.map((r) => r.mpesa)),
      visa: sum(g.rows.map((r) => r.visa)),
      bank: sum(g.rows.map((r) => r.bank)),
      withdrawal: sum(g.rows.map((r) => r.withdrawal)),
      other: sum(g.rows.map((r) => r.other)),
      advIn: sum(g.rows.map((r) => r.advIn)),
      used: sum(g.rows.map((r) => r.used)),
      advance: sum(g.rows.map((r) => r.advance)),
      credit: {
        cash: sum(g.rows.map((r) => r.credit.cash)),
        mpesa: sum(g.rows.map((r) => r.credit.mpesa)),
        visa: sum(g.rows.map((r) => r.credit.visa)),
        bank: sum(g.rows.map((r) => r.credit.bank)),
        withdrawal: sum(g.rows.map((r) => r.credit.withdrawal)),
      },
      creditPaid: sum(g.rows.map((r) => r.creditPaid)),
      due: sum(g.rows.map((r) => r.due)),
      creditIn: sum(g.rows.map((r) => r.creditIn)),
      tax: sum(g.rows.map((r) => r.tax)),
      receipts: g.rows.map((r) => r.receipts).filter(Boolean).join(', '),
      cancelled: g.rows.some((r) => r.b.status === 'cancelled'),
    })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    /** Money received in the period — the same legs the till counts (any
     *  booking status, live payments only, filed inside the window). */
    const payments = all.flatMap((b) => (b.payments ?? []).map((p) => ({ b, p }))).filter(({ p }) => moneyIn(p) && inRange(fileTime(p)) && forStaff(p.created_by))
    /** Refunds handed back in the period — negative legs, money out of the
     *  till like a drawing. */
    const refunds = all.flatMap((b) => (b.payments ?? [])).filter((p) => refundLeg(p) && inRange(fileTime(p)) && forStaff(p.created_by))
    const exp = (expenses.data ?? []).filter((e) => inRange(e.created_at) && forStaff(e.created_by))
    const pur = (purchases.data ?? []).filter((p) => inRange(p.created_at) && forStaff(p.created_by))
    /** Till sessions of the period — the "shifts" on the paper form. The
     *  session filter's own list already applies the membership rule (a
     *  picked day counts every session touching it; wider windows claim a
     *  session where it ended, so a 30th–1st till is the next month's).
     *  A picked session narrows the figures to it alone. */
    const sessions = sessionFilter.selected == null
      ? sessionFilter.sessions
      : sessionFilter.sessions.filter((s) => s.id === sessionFilter.selected)
    const first = sessions[0]
    /** Extra packages sold in range — the "Mini shop" line on the form. */
    const shop = live.flatMap((b) => (b.packages ?? []).map((pk) => ({ b, pk }))).filter(({ pk }) => inRange(pk.created_at))
    /** Credit vouchers issued by room changes inside the period. */
    const credits = live.flatMap((b) => (b.vouchers ?? []).map((v) => ({ b, v }))).filter(({ v }) => inRange(v.created_at))
    /** Referral gift vouchers redeemed inside the period — the "commissions" column. */
    const gifts = (referrals.data ?? []).filter((r) => r.redeemed_at && inRange(r.redeemed_at) && forStaff(r.redeemed_by))
    const giftTotal = sum(gifts.map((r) => Number(r.commission)))
    const byMethod = (...ms: PaymentMethod[]) => sum(payments.filter(({ p }) => ms.includes(p.method)).map(({ p }) => Number(p.amount)))
    return {
      stays,
      rows,
      roomRows,
      payments,
      /** Cash refunds handed back in the period — a positive figure, counted
       *  in the money-out ledger. The till itself never sees refunds. */
      refundCash: sum(refunds.filter((p) => p.method === 'cash' || (wdCash && p.method === 'withdrawal')).map((p) => -Number(p.amount))),
      cashIn: byMethod('cash', ...(wdCash ? (['withdrawal'] as PaymentMethod[]) : [])),
      withdrawalIn: byMethod('withdrawal'),
      mpesaIn: byMethod('mpesa'),
      visaIn: byMethod('visa'),
      bankIn: byMethod('bank'),
      exp,
      expPaid: exp.filter((e) => e.payment_status === 'paid').reduce((s, e) => s + Number(e.amount), 0),
      /** Referral commission payouts — the commission-category slice of `exp`,
       *  reported on its own card out of `expPaid`. */
      commPaid: exp.filter((e) => e.category === 'commission' && e.payment_status === 'paid').reduce((s, e) => s + Number(e.amount), 0),
      pur,
      purPaid: pur.filter((p) => p.payment_status === 'paid').reduce((s, p) => s + Number(p.total), 0),
      shop,
      shopTotal: sum(shop.map(({ pk }) => Number(pk.amount))),
      sessions,
      prevMpesa: Number(first?.opening_mpesa ?? 0),
      prevCard: Number(first?.opening_card ?? 0),
      drawCash: sum(sessions.map((s) => Number(s.drawings_cash))),
      drawMpesa: sum(sessions.map((s) => Number(s.drawings_mpesa))),
      drawCard: sum(sessions.map((s) => Number(s.drawings_card))),
      counted: sum(sessions.filter((s) => s.status === 'closed').map((s) => Number(s.closing_count ?? 0))),
      short: sum(sessions.map((s) => Math.min(0, Number(s.over_short ?? 0)))),
      credits,
      creditTotal: sum(credits.map(({ v }) => Number(v.amount))),
      gifts,
      giftTotal,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, expenses.data, purchases.data, referrals.data, tills.data, fromD, toD, staffFilter.selected, wdCash])

  /** Paid out of the drawer — the form's "PCV (total amount paid for)",
   *  plus cash refunds handed back. */
  const paidOut = report.drawCash + report.expPaid + report.purPaid + report.refundCash
  const netCash = report.cashIn - paidOut
  const mpesaNow = report.prevMpesa + report.mpesaIn - report.drawMpesa
  const cardNow = report.prevCard + report.visaIn - report.drawCard
  const totCash = report.rows.reduce((s, r) => s + r.cash, 0)
  const totMpesa = report.rows.reduce((s, r) => s + r.mpesa, 0)
  const totVisa = report.rows.reduce((s, r) => s + r.visa, 0)
  const totBank = report.rows.reduce((s, r) => s + r.bank, 0)
  const totWd = report.rows.reduce((s, r) => s + r.withdrawal, 0)
  /** Channel columns — only the payment methods activated in branch settings
   *  get a column; 'other'-method money lands inside Collected, the same rule
   *  the room report's Total column follows. Withdrawal keeps its own column
   *  unless the branch folds it into cash — where `cash`/`cashIn` already
   *  include it. */
  const chans = ([
    { key: 'cash' as const, label: 'Cash', hue: CH_HUE.cash, icon: Banknote, in: report.cashIn, hint: '' },
    { key: 'mpesa' as const, label: 'M-Pesa', hue: CH_HUE.mpesa, icon: Smartphone, in: report.mpesaIn, hint: `till ${formatMoney(mpesaNow)}` },
    { key: 'visa' as const, label: 'Visa', hue: CH_HUE.visa, icon: CreditCard, in: report.visaIn, hint: `card ${formatMoney(cardNow)}` },
    { key: 'bank' as const, label: 'Bank', hue: CH_HUE.bank, icon: Landmark, in: report.bankIn, hint: '' },
    { key: 'withdrawal' as const, label: 'Withdrawal', hue: CH_HUE.withdrawal, icon: HandCoins, in: report.withdrawalIn, hint: '' },
  ]).filter((c) => c.key === 'withdrawal' ? methodOn(profile, 'withdrawal') && !wdCash : methodOn(profile, c.key) || (c.key === 'cash' && wdCash))
  const totCh = { cash: totCash, mpesa: totMpesa, visa: totVisa, bank: totBank, withdrawal: totWd }
  /** Per-channel credit settled — the credit slice inside each channel total. */
  const totCredit = {
    cash: sum(report.roomRows.map((g) => g.credit.cash)),
    mpesa: sum(report.roomRows.map((g) => g.credit.mpesa)),
    visa: sum(report.roomRows.map((g) => g.credit.visa)),
    bank: sum(report.roomRows.map((g) => g.credit.bank)),
    withdrawal: sum(report.roomRows.map((g) => g.credit.withdrawal)),
  }
  /** The channel columns a reprint icon sits in — the desk methods that issue
   *  a till receipt. */
  const REPRINT = new Set(['cash', 'mpesa', 'visa'])
  /** Methods folded into each channel column — cash absorbs withdrawals when
   *  the branch counts them as cash, matching the column's own sum. */
  const chanMethods: Record<(typeof chans)[number]['key'], PaymentMethod[]> = {
    cash: ['cash', ...(wdCash ? (['withdrawal'] as PaymentMethod[]) : [])],
    mpesa: ['mpesa'],
    visa: ['visa'],
    bank: ['bank'],
    withdrawal: ['withdrawal'],
  }
  /** The live payments behind a room row's channel figure — the slips its
   *  reprint reissues, filtered by the same in-range/money-in rule the
   *  column sums on. */
  const chanPays = (g: (typeof report.roomRows)[number], key: (typeof chans)[number]['key']) =>
    g.rows.flatMap((r) =>
      (r.b.payments ?? [])
        .filter((p) => moneyIn(p) && inRange(fileTime(p)) && chanMethods[key].includes(p.method))
        .map((p) => ({ b: r.b, p })),
    )
  /** The reprint picker's open cell — the channel's live payments behind it,
   *  listed for the user to tick before one print job runs them all. */
  const [reprintList, setReprintList] = useState<{ label: string; pays: { b: Booking; p: BookingPayment }[] } | null>(null)
  /** Every real receipt the period's till took in — the sheet-head picker's
   *  list, sorted on the filing stamp like the till ledger. */
  const allPays = useMemo(
    () => report.payments.filter(({ p }) => Number(p.amount) > 0).sort((a, b) => fileTime(a.p).localeCompare(fileTime(b.p))),
    [report.payments],
  )
  const totAdvIn = sum(report.rows.map((r) => r.advIn))
  const totAdvance = sum(report.rows.map((r) => r.advance))
  /** A row's collected total counts the channels on show plus 'other' — all
   *  the money the till counted. */
  const rowCollected = (r: (typeof report.roomRows)[number]) => sum([...chans.map((c) => r[c.key]), r.other])
  const totCollected = sum(report.roomRows.map(rowCollected))
  /** Total client credit settled in the period — a memo like tax: the money
   *  already sits inside the channel totals. */
  const totCreditPaid = sum(report.roomRows.map((g) => g.creditPaid))
  /** Total still owed on the period's bills — the gap a rate with empty
   *  channel columns leaves. */
  const totDue = sum(report.roomRows.map((g) => g.due))
  /** House credit applied in the period — voucher/held-balance settlements. */
  const totCreditIn = sum(report.roomRows.map((g) => g.creditIn))
  /** Total VAT share across the ledger — memo only, sits outside the totals. */
  const totTax = sum(report.roomRows.map((g) => g.tax))
  const totUsed = sum(report.rows.map((r) => r.used))
  /** Company-wide view — ledger rows name their branch so same-named rooms don't collide. */
  const multi = scope === 'All branches'
  const ready = Boolean(bookings.data && rooms.data && expenses.data && purchases.data && referrals.data && tills.data)
  const error = bookings.error || rooms.error || expenses.error || purchases.error || referrals.error || tills.error
  const loading = (bookings.loading || rooms.loading || expenses.loading || purchases.loading || referrals.loading || tills.loading) && !ready

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} onRefresh={() => { bookings.reload(); rooms.reload(); expenses.reload(); purchases.reload(); referrals.reload(); corrections.reload(); tills.reload() }} ready={ready} title="Reception cash summary report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} staffFilter={staffFilter} rangeText={rangeText} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { bookings.reload(); rooms.reload(); expenses.reload(); purchases.reload(); referrals.reload(); tills.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-6">
            {chans.map((c, i) => (
              <Stat key={c.key} t={t} i={i} icon={c.icon} label={`${c.label} collected`} value={formatMoney(c.in)} hint={c.hint || undefined} />
            ))}
            <Stat t={t} i={chans.length} icon={ArrowDownToLine} label="Paid out" value={formatMoney(paidOut)} hint="drawings, expenses, stock & refunds" />
            <Stat t={t} i={chans.length + 1} icon={HandCoins} label="Commissions paid" value={formatMoney(report.commPaid)} hint="referral payouts · within paid out" />
            <Stat t={t} i={chans.length + 2} icon={Wallet} label="Net cash" value={formatMoney(netCash)} hint={report.counted ? `banked ${formatMoney(report.counted)}` : 'cash in − paid out'} />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={Banknote}
              title="Reception cash summary"
              sub={`${scope ? `${scope} · ` : ''}${rangeText}`}
              right={
                <span className="flex items-center gap-2 text-[11px] text-white/70">
                  {allPays.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setReprintList({ label: rangeText, pays: allPays })}
                      title="Reprint receipts"
                      aria-label="Reprint receipts"
                      className="grid size-5 place-items-center rounded hover:bg-white/10 hover:text-white"
                    >
                      <Printer className="size-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowTax((v) => !v)}
                    title={showTax ? 'Hide the tax column' : 'Show the tax column'}
                    className="grid size-5 place-items-center rounded hover:bg-white/10 hover:text-white"
                  >
                    {showTax ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </button>
                  Date: <span className="font-semibold text-white">{formatDate(toD)}</span>
                </span>
              }
            />
            {!report.rows.length ? (
              <div className="p-5">
                <Empty t={t} icon={BedDouble} title="No stays in this period" text="Bookings that started inside the selected dates appear here with their payment breakdown." />
              </div>
            ) : (
              <ListTable>
                <table className="sticky-col-2 w-full min-w-[64rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      <th className={`${TH} ${t.muted}`}>Room</th>
                      <th className={`${TH} ${t.muted}`}>Stays</th>
                      <th className={`${TH} text-right ${t.muted}`}>Rate</th>
                      {chans.map((c) => (
                        <th key={c.key} className={`${TH} text-right ${TXT[c.hue]}`}>{c.label}</th>
                      ))}
                      <th className={`${TH} text-right ${TXT.emerald}`}>Adv. in</th>
                      <th className={`${TH} text-right ${TXT.violet}`}>Adv. used</th>
                      <th className={`${TH} text-right ${TXT.green}`}>Advance</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Collected</th>
                      <th className={`${TH} text-right ${TXT.teal}`} title="Client credit settled inside the period — a memo column: the money already sits inside the channel columns, never added into totals">Credit paid</th>
                      <th className={`${TH} text-right ${TXT.rose}`} title="Bill balance still owed at period end — stays unpaid or out on credit land here; 'credit' beneath marks house credit (advance vouchers / held balance) applied inside the period, money no till channel saw">Due</th>
                      {showTax && <th className={`${TH} text-right ${TXT.amber}`} title="VAT share of the period's collections — a memo column, never added into totals">Tax</th>}
                      <th className={`${TH} ${TXT.fuchsia}`}>Voucher</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.roomRows.map((g, i) => {
                      const room = g.room != null ? roomById.get(g.room) : undefined
                      const listedRate = room ? Number(room.price) : undefined
                      /** Rates actually billed when they differ from the card —
                       *  an agreed rate or a day-rest flat charge. */
                      const billed = g.rates.filter((n) => n !== listedRate)
                      return (
                        <tr key={g.key} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                          <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                          <td className={`${TD} whitespace-nowrap`}>
                            <CellLink to={roomDest(me, g.room)} title="Open room" className="block text-xs font-semibold">{g.name}</CellLink>
                            <span className={`text-[10px] ${t.muted}`}>
                              {[room?.type_label, multi ? g.branch : null].filter(Boolean).join(' · ') || '—'}
                            </span>
                          </td>
                          <td className={`${TD} whitespace-nowrap`}>
                            <span className="block font-medium">{g.stays} {g.stays === 1 ? 'stay' : 'stays'}</span>
                            <span className={`text-[10px] ${t.muted}`}>
                              {g.nights} {g.nights === 1 ? 'night' : 'nights'}
                              {g.cancelled ? ' · incl. cancelled' : ''}
                            </span>
                          </td>
                          <td className={`${TD} text-right whitespace-nowrap`}>
                            {listedOnly && listedRate != null ? (
                              <>
                                <span className="block font-semibold">{formatMoney(listedRate)}<span className={`font-normal ${t.muted}`}>/night</span></span>
                                {room?.day_rest_price ? <span className={`block text-[10px] ${t.muted}`}>{formatMoney(Number(room.day_rest_price))} day rest</span> : null}
                              </>
                            ) : g.rates.length ? (
                              <span className="block font-semibold">{g.rates.map((n) => formatMoney(n)).join(' · ')}</span>
                            ) : (
                              <span className="text-slate-300 dark:text-slate-600">—</span>
                            )}
                            {listedOnly && billed.length ? <span className={`block text-[10px] ${t.muted}`}>billed {billed.map((n) => formatMoney(n)).join(' · ')}</span> : null}
                          </td>
                          {chans.map((c) => {
                            const pays = REPRINT.has(c.key) ? chanPays(g, c.key) : []
                            return (
                              <td key={c.key} className={`${TD} text-right whitespace-nowrap`}>
                                <span className="inline-flex items-center justify-end gap-1">
                                  {pays.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => setReprintList({ label: `${c.label} · ${g.name}`, pays })}
                                      title={pays.length === 1 ? `Reprint receipt ${pays[0].p.receipt_number}` : `Reprint ${pays.length} ${c.label} receipts`}
                                      aria-label={pays.length === 1 ? `Reprint receipt ${pays[0].p.receipt_number}` : `Reprint ${pays.length} ${c.label} receipts`}
                                      className={`inline-grid size-5 place-items-center ${t.radius} ${t.iconButton}`}
                                    >
                                      <Printer className="size-3" />
                                    </button>
                                  )}
                                  {money(g[c.key], c.hue)}
                                </span>
                                {g.credit[c.key] ? <span className={`block text-[10px] font-normal ${TXT.rose}`}>credit {formatMoney(g.credit[c.key])}</span> : null}
                              </td>
                            )
                          })}
                          <td className={`${TD} text-right`}>{money(g.advIn, 'emerald')}</td>
                          <td className={`${TD} text-right`}>{money(g.used, 'violet')}</td>
                          <td className={`${TD} text-right`}>{money(g.advance, 'green')}</td>
                          <td className={`${TD} text-right`}>
                            {money(rowCollected(g), 'emerald')}
                            {g.other ? <span className={`block text-[10px] font-normal ${TXT.violet}`}>incl. other {formatMoney(g.other)}</span> : null}
                          </td>
                          <td className={`${TD} text-right`}>{money(g.creditPaid, 'teal')}</td>
                          <td className={`${TD} text-right`}>
                            {money(g.due, 'rose')}
                            {g.creditIn ? <span className={`block text-[10px] font-normal ${TXT.fuchsia}`}>credit {formatMoney(g.creditIn)}</span> : null}
                          </td>
                          {showTax && <td className={`${TD} text-right`}>{money(g.tax, 'amber')}</td>}
                          <td className={TD}>
                            {g.rows.some((r) => r.b.referral || r.b.vouchers?.length) ? (
                              g.rows.map((r) => (
                                <Fragment key={r.b.id}>
                                  {r.b.referral && (
                                    <span className="block whitespace-nowrap font-mono">
                                      <CellLink to={referralDest(me, r.b.referral.id)} title="Open voucher" className={`font-semibold ${TXT.fuchsia}`}>{r.b.referral.voucher_code}</CellLink>
                                      <span className={t.muted}> {formatMoney(r.b.referral.commission)}</span>
                                    </span>
                                  )}
                                  {(r.b.vouchers ?? []).map((v) => (
                                    <span key={v.id} className="block whitespace-nowrap font-mono">
                                      <CellLink to={clientDest(me, clientKey(r.b))} title="Open client portal" className={`font-semibold ${TXT.teal}`}>{v.code}</CellLink>
                                      <span className={t.muted}> {formatMoney(v.amount)}</span>
                                    </span>
                                  ))}
                                </Fragment>
                              ))
                            ) : <span className="text-slate-300 dark:text-slate-600">—</span>}
                          </td>
                        </tr>
                      )
                    })}
                    {/* Mini shop — extra packages sold at the counter */}
                    <tr>
                      <td className={`${TD} text-center ${t.muted}`}></td>
                      <td className={`${TD} text-xs font-semibold italic`} colSpan={9 + chans.length + (showTax ? 1 : 0)}>
                        Mini shop
                        <span className={`ml-2 font-normal not-italic ${t.muted}`}>
                          {report.shop.length
                            ? `${report.shop.length} ${report.shop.length === 1 ? 'sale' : 'sales'} · billed ${formatMoney(report.shopTotal)}`
                            : 'no sales in period'}
                        </span>
                      </td>
                      <td className={TD}></td>
                    </tr>
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={4}>Total — {report.roomRows.length} {report.roomRows.length === 1 ? 'room' : 'rooms'} · {report.rows.length} {report.rows.length === 1 ? 'stay' : 'stays'}</td>
                      {chans.map((c) => (
                        <td key={c.key} className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[c.hue]}`}>
                          {formatMoney(totCh[c.key])}
                          {totCredit[c.key] ? <span className={`block text-[10px] font-normal ${TXT.rose}`}>credit {formatMoney(totCredit[c.key])}</span> : null}
                        </td>
                      ))}
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(totAdvIn)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(totUsed)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.green}`}>{formatMoney(totAdvance)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(totCollected)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(totCreditPaid)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.rose}`}>
                        {formatMoney(totDue)}
                        {totCreditIn ? <span className={`block text-[10px] font-normal ${TXT.fuchsia}`}>credit {formatMoney(totCreditIn)}</span> : null}
                      </td>
                      {showTax && <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.amber}`}>{formatMoney(totTax)}</td>}
                      <td className="px-2 py-2.5"></td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
            <CorrectionsPanel t={t} me={me} rows={(corrections.data ?? []).filter((c) => forStaff(c.corrected_by))} multi={multi} />
          </SheetFrame>
        </>
      )}
      <AnimatePresence>
        {reprintList && (
          <ReprintDialog t={t} label={reprintList.label} pays={reprintList.pays} onClose={() => setReprintList(null)} />
        )}
      </AnimatePresence>
    </>
  )
}

/** The receipt picker a channel cell's print icon opens — every payment slip
 *  behind the cell's figure, ticked and printed in one job. */
function ReprintDialog({ t, label, pays, onClose }: {
  t: WorkspaceTheme
  label: string
  pays: { b: Booking; p: BookingPayment }[]
  onClose: () => void
}) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set(pays.map((x) => x.p.id)))
  const [busy, setBusy] = useState(false)
  const sel = pays.filter((x) => picked.has(x.p.id))
  const all = sel.length === pays.length
  const toggle = (id: number) =>
    setPicked((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  return (
    <Dialog
      t={t}
      icon={Printer}
      title="Reprint receipts"
      text={label}
      onClose={onClose}
      onSubmit={async (e) => {
        e.preventDefault()
        if (!sel.length || busy) return
        setBusy(true)
        try {
          await printPaymentReceipts(sel.map((x) => ({ b: x.b, p: receiptPayment(x.p) })), { reprint: true })
          onClose()
        } finally {
          setBusy(false)
        }
      }}
      footer={<DialogFooter t={t} message="" onClose={onClose} busy={busy} submitLabel={`Print ${sel.length} ${sel.length === 1 ? 'receipt' : 'receipts'}`} />}
    >
      <div className="max-h-80 overflow-y-auto">
        {pays.length > 1 && (
          <label className={`flex cursor-pointer items-center gap-3 border-b ${GRID} px-5 py-2.5 text-xs font-semibold`}>
            <input
              type="checkbox"
              checked={all}
              onChange={() => setPicked(all ? new Set() : new Set(pays.map((x) => x.p.id)))}
              className="size-4 shrink-0 accent-sky-600"
            />
            All receipts
          </label>
        )}
        <ul>
          {pays.map(({ b, p }) => (
            <li key={p.id}>
              <label className="flex cursor-pointer items-center gap-3 px-5 py-2.5 hover:bg-slate-500/5">
                <input
                  type="checkbox"
                  checked={picked.has(p.id)}
                  onChange={() => toggle(p.id)}
                  className="size-4 shrink-0 accent-sky-600"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold">
                    {p.receipt_number || `#${p.id}`} · {p.prepayment ? `${p.method_label} (Prepayment)` : p.method_label}
                  </span>
                  <span className={`block truncate text-[11px] ${t.muted}`}>
                    {[b.room_name || b.guest_name, p.payer, fmtDT(p.paid_at ?? p.created_at)].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className="shrink-0 text-xs font-semibold">{formatMoney(Number(p.amount))}</span>
              </label>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}
