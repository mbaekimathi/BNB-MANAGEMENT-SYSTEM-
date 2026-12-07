import { ArrowDownToLine, Banknote, BedDouble, CreditCard, Eye, EyeOff, HandCoins, Landmark, Smartphone, Wallet } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup } from '../../components/hr/ui'
import { bnb, checkoutRelease, clientKey, methodOn, withdrawalAsCash, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  CH_HUE, CellLink, CorrectionsPanel, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, downloadCsv, esc, fileTime, money, moneyIn, referralDest, refundLeg, roomDest, sum, taxShare, useReportRange,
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
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, overlaps, rangeText, profile, tillsApi: tills } = useReportRange(me, branch)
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
  /** The Tax column is a memo — the eye toggle drops it without touching the maths. */
  const [showTax, setShowTax] = useState(true)

  const report = useMemo(() => {
    const all = bookings.data ?? []
    const live = all.filter((b) => b.status !== 'cancelled')
    const stays = live
      .filter((b) => overlaps(b.start, b.end))
      .sort((a, b) => (a.room_name ?? '').localeCompare(b.room_name ?? '', undefined, { numeric: true }) || a.start.localeCompare(b.start))
    /** Bookings outside the stay window whose money still filed into the
     *  period — a future reservation's prepayment or a cancelled booking's
     *  receipt landed in the till, so the ledger lists them too. */
    const stayIds = new Set(stays.map((b) => b.id))
    const moneyed = all.filter(
      (b) => !stayIds.has(b.id) && (b.payments ?? []).some((p) => moneyIn(p) && inRange(fileTime(p))),
    )
    /** Ledger rows — per-booking money split by payment channel. Payments
     *  bucket on their filing stamp (`created_at`), the same rule the till
     *  reports on, so the channel columns always agree with a session's
     *  `*_in` totals. */
    const rows = [...stays, ...moneyed].map((b) => {
      const pays = (b.payments ?? []).filter((p) => inRange(fileTime(p)))
      const by = (...ms: PaymentMethod[]) => sum(pays.filter((p) => moneyIn(p) && ms.includes(p.method)).map((p) => Number(p.amount)))
      const cash = by('cash', ...(wdCash ? (['withdrawal'] as PaymentMethod[]) : []))
      const mpesa = by('mpesa')
      const visa = by('visa')
      const bank = by('bank')
      const withdrawal = by('withdrawal')
      const other = by('other')
      const collected = cash + mpesa + visa + bank + other + (wdCash ? 0 : withdrawal)
      /** Deposit money filed inside the period — channel-less money in. */
      const depIn = Number(b.deposit ?? 0) > 0 && inRange(b.created_at) ? Number(b.deposit) : 0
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
      tax: sum(g.rows.map((r) => r.tax)),
      receipts: g.rows.map((r) => r.receipts).filter(Boolean).join(', '),
      cancelled: g.rows.some((r) => r.b.status === 'cancelled'),
    }))
    /** Money received in the period — the same legs the till counts (any
     *  booking status, live payments only, filed inside the window). */
    const payments = all.flatMap((b) => (b.payments ?? []).map((p) => ({ b, p }))).filter(({ p }) => moneyIn(p) && inRange(fileTime(p)))
    /** Refunds handed back in the period — negative legs, money out of the
     *  till like a drawing. */
    const refunds = all.flatMap((b) => (b.payments ?? [])).filter((p) => refundLeg(p) && inRange(fileTime(p)))
    const exp = (expenses.data ?? []).filter((e) => inRange(e.created_at))
    const pur = (purchases.data ?? []).filter((p) => inRange(p.created_at))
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
    const gifts = (referrals.data ?? []).filter((r) => r.redeemed_at && inRange(r.redeemed_at))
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
  }, [bookings.data, expenses.data, purchases.data, referrals.data, tills.data, fromD, toD, wdCash])

  /** Paid out of the drawer — the form's "PCV (total amount paid for)",
   *  plus cash refunds handed back. */
  const paidOut = report.drawCash + report.expPaid + report.purPaid + report.refundCash
  const netCash = report.cashIn - paidOut
  const mpesaNow = report.prevMpesa + report.mpesaIn - report.drawMpesa
  const mpesaDiff = mpesaNow - report.prevMpesa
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
  const totAdvIn = sum(report.rows.map((r) => r.advIn))
  const totAdvance = sum(report.rows.map((r) => r.advance))
  /** A row's collected total counts the channels on show plus 'other' — all
   *  the money the till counted. */
  const rowCollected = (r: (typeof report.roomRows)[number]) => sum([...chans.map((c) => r[c.key]), r.other])
  const totCollected = sum(report.roomRows.map(rowCollected))
  /** Total VAT share across the ledger — memo only, sits outside the totals. */
  const totTax = sum(report.roomRows.map((g) => g.tax))
  const totUsed = sum(report.rows.map((r) => r.used))
  /** Company-wide view — ledger rows name their branch so same-named rooms don't collide. */
  const multi = scope === 'All branches'
  const ready = Boolean(bookings.data && rooms.data && expenses.data && purchases.data && referrals.data && tills.data)
  const error = bookings.error || rooms.error || expenses.error || purchases.error || referrals.error || tills.error
  const loading = (bookings.loading || rooms.loading || expenses.loading || purchases.loading || referrals.loading || tills.loading) && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Branch report,${esc(fromD)} to ${esc(toD)}`)
    lines.push('')
    lines.push('ROOM LEDGER')
    lines.push(['No', 'Room', 'Room type', 'Branch', 'Stays', 'Nights', 'Rate', ...chans.map((c) => c.label), 'Advance in', 'Advance used', 'Advance held', 'Collected', 'Tax', 'Receipt#', 'Commission voucher', 'Credit vouchers'].map(esc).join(','))
    report.roomRows.forEach((g, i) => {
      const room = g.room != null ? roomById.get(g.room) : undefined
      lines.push([
        i + 1, g.name, room?.type_label ?? '', g.branch ?? '', g.stays, g.nights,
        room ? Number(room.price).toFixed(2) : g.rates.map((n) => n.toFixed(2)).join(' '),
        ...chans.map((c) => g[c.key].toFixed(2)),
        g.advIn.toFixed(2), g.used.toFixed(2), g.advance.toFixed(2), rowCollected(g).toFixed(2), g.tax.toFixed(2), g.receipts,
        g.rows.map((r) => (r.b.referral ? `${r.b.referral.voucher_code} (${r.b.referral.commission})` : '')).filter(Boolean).join(' '),
        g.rows.flatMap((r) => (r.b.vouchers ?? []).map((v) => `${v.code} (${v.amount})`)).join(' '),
      ].map(esc).join(','))
    })
    if (report.shopTotal) lines.push(['', 'Mini shop', '', '', `${report.shop.length} sales`, '', '', ...chans.map(() => ''), '', '', '', `billed ${report.shopTotal.toFixed(2)}`, '', '', '', ''].map(esc).join(','))
    lines.push(['Total', `${report.roomRows.length} rooms`, '', '', report.rows.length, '', '', ...chans.map((c) => totCh[c.key].toFixed(2)), totAdvIn.toFixed(2), totUsed.toFixed(2), totAdvance.toFixed(2), totCollected.toFixed(2), totTax.toFixed(2), '', '', ''].map(esc).join(','))
    lines.push('')
    if (methodOn(profile, 'mpesa')) {
      lines.push('M-PESA SUMMARY')
      lines.push(`Previous balance (before shift),${report.prevMpesa.toFixed(2)}`)
      lines.push(`Current balance (end of shift),${mpesaNow.toFixed(2)}`)
      lines.push(`Difference (float claimable),${mpesaDiff.toFixed(2)}`)
      lines.push(`Total M-Pesa (real sales),${report.mpesaIn.toFixed(2)}`)
      lines.push('')
    }
    if (methodOn(profile, 'cash')) {
      lines.push('CASH SUMMARY')
      lines.push(`Total cash collected,${report.cashIn.toFixed(2)}`)
      lines.push(`Gift vouchers redeemed (commission),${report.gifts.length},${report.giftTotal.toFixed(2)}`)
      lines.push(`Commission payouts paid,${report.commPaid.toFixed(2)}`)
      lines.push(`Cash refunds handed back,${report.refundCash.toFixed(2)}`)
      lines.push(`PCV (total amount paid for),${paidOut.toFixed(2)}`)
      lines.push(`Cash - commission - PCV,${netCash.toFixed(2)}`)
      lines.push(`Short (acknowledged),${report.short.toFixed(2)}`)
      lines.push(`Actual money (banked amount),${report.counted.toFixed(2)}`)
      lines.push(`Credits in my shift,${report.creditTotal.toFixed(2)}`)
      lines.push(`Advances received in my shift,${totAdvIn.toFixed(2)}`)
      lines.push(`Advance utilised in my shift,${totUsed.toFixed(2)}`)
      lines.push('')
    }
    if (methodOn(profile, 'visa')) {
      lines.push('VISA SUMMARY')
      lines.push(`Total Visa collected,${report.visaIn.toFixed(2)}`)
      lines.push(`Card balance (end of shift),${cardNow.toFixed(2)}`)
      lines.push('')
    }
    if (methodOn(profile, 'withdrawal') && !wdCash) {
      lines.push('WITHDRAWAL SUMMARY')
      lines.push(`Total withdrawals collected,${report.withdrawalIn.toFixed(2)}`)
      lines.push('')
    }
    lines.push('EXPENSES')
    lines.push('Date,Category,Expense,Supplier,Phone,Amount,Status')
    for (const e of report.exp)
      lines.push([e.created_at, e.category_label, e.name, e.supplier_name, e.supplier_phone, e.amount, e.payment_status_label].map(esc).join(','))
    lines.push('')
    lines.push('STOCK PURCHASES')
    lines.push('Date,Supplier,Phone,Item,Qty,Price each,Total,Status')
    for (const p of report.pur)
      lines.push([p.created_at, p.supplier_name, p.supplier_phone, p.item, p.quantity, p.unit_price, p.total, p.payment_status_label].map(esc).join(','))

    downloadCsv(`branch-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} onRefresh={() => { bookings.reload(); rooms.reload(); expenses.reload(); purchases.reload(); referrals.reload(); corrections.reload(); tills.reload() }} ready={ready} title="Reception cash summary report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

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
                <Empty t={t} icon={BedDouble} title="No stays in this period" text="Bookings overlapping the selected dates appear here with their payment breakdown." />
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
                            {listedRate != null ? (
                              <>
                                <span className="block font-semibold">{formatMoney(listedRate)}<span className={`font-normal ${t.muted}`}>/night</span></span>
                                {room?.day_rest_price ? <span className={`block text-[10px] ${t.muted}`}>{formatMoney(Number(room.day_rest_price))} day rest</span> : null}
                              </>
                            ) : g.rates.length ? (
                              <span className="block font-semibold">{g.rates.map((n) => formatMoney(n)).join(' · ')}</span>
                            ) : (
                              <span className="text-slate-300 dark:text-slate-600">—</span>
                            )}
                            {billed.length ? <span className={`block text-[10px] ${t.muted}`}>billed {billed.map((n) => formatMoney(n)).join(' · ')}</span> : null}
                          </td>
                          {chans.map((c) => (
                            <td key={c.key} className={`${TD} text-right`}>{money(g[c.key], c.hue)}</td>
                          ))}
                          <td className={`${TD} text-right`}>{money(g.advIn, 'emerald')}</td>
                          <td className={`${TD} text-right`}>{money(g.used, 'violet')}</td>
                          <td className={`${TD} text-right`}>{money(g.advance, 'green')}</td>
                          <td className={`${TD} text-right`}>
                            {money(rowCollected(g), 'emerald')}
                            {g.other ? <span className={`block text-[10px] font-normal ${TXT.violet}`}>incl. other {formatMoney(g.other)}</span> : null}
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
                      <td className={`${TD} text-xs font-semibold italic`} colSpan={7 + chans.length + (showTax ? 1 : 0)}>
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
                        <td key={c.key} className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[c.hue]}`}>{formatMoney(totCh[c.key])}</td>
                      ))}
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(totAdvIn)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(totUsed)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.green}`}>{formatMoney(totAdvance)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(totCollected)}</td>
                      {showTax && <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.amber}`}>{formatMoney(totTax)}</td>}
                      <td className="px-2 py-2.5"></td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
            <CorrectionsPanel t={t} me={me} rows={corrections.data ?? []} multi={multi} />
          </SheetFrame>
        </>
      )}
    </>
  )
}
