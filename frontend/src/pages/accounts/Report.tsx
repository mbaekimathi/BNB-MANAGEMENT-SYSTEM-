import { ArrowDownToLine, Banknote, BedDouble, CreditCard, HandCoins, Landmark, Smartphone, Wallet } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat, StatGroup } from '../../components/hr/ui'
import { bnb, checkoutRelease, clientKey, methodOn, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  CH_HUE, CellLink, CorrectionsPanel, GUEST_HUES, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, SOFT, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, downloadCsv, esc, fileTime, fmtD, fmtDT, initials, money, moneyIn, referralDest, refundLeg, roomDest, sum, useReportRange,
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
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, overlaps, profile } = useReportRange(me, branch)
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
  const tills = useApi(() => bnb.tills({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const corrections = useApi(() => bnb.paymentCorrections({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])

  const roomById = useMemo(() => new Map((rooms.data ?? []).map((r) => [r.id, r])), [rooms.data])
  /** A room's card price — the day-rest flat rate when the stay is one. */
  const listed = (room: number | null | undefined, dayRest = false) => {
    const r = room != null ? roomById.get(room) : undefined
    return r ? Number(dayRest ? (r.day_rest_price ?? r.price) : r.price) : undefined
  }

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
      const cash = by('cash')
      const mpesa = by('mpesa')
      const visa = by('visa')
      const bank = by('bank')
      const other = by('other')
      return {
        b,
        cash,
        mpesa,
        visa,
        bank,
        other,
        collected: cash + mpesa + visa + bank + other,
        /** Advances received in the period — prepayments collected plus the
         *  deposit when the booking was created inside it. */
        advIn: sum(pays.filter((p) => p.prepayment && !p.voided_at).map((p) => Number(p.amount))) +
          (Number(b.deposit ?? 0) > 0 && inRange(b.created_at) ? Number(b.deposit) : 0),
        /** Advance utilised — earlier money earned by this period's nights,
         *  not a fresh sale (it counted when it moved). */
        used: advanceUsed(b, from, to, listed),
        /** Advance still held — settled money ahead of the nights slept. */
        advance: checkoutRelease(b, +to),
        receipts: pays.filter((p) => !p.voided_at).map((p) => (p.reference ? `${p.receipt_number} ${p.reference}` : p.receipt_number)).join(', '),
      }
    })
    /** Money received in the period — the same legs the till counts (any
     *  booking status, live payments only, filed inside the window). */
    const payments = all.flatMap((b) => (b.payments ?? []).map((p) => ({ b, p }))).filter(({ p }) => moneyIn(p) && inRange(fileTime(p)))
    /** Refunds handed back in the period — negative legs, money out of the
     *  till like a drawing. */
    const refunds = all.flatMap((b) => (b.payments ?? [])).filter((p) => refundLeg(p) && inRange(fileTime(p)))
    const exp = (expenses.data ?? []).filter((e) => inRange(e.created_at))
    const pur = (purchases.data ?? []).filter((p) => inRange(p.created_at))
    /** Till sessions overlapping the period — the "shifts" on the paper form.
     *  A still-open session's window runs to now, so it always overlaps. */
    const sessions = (tills.data ?? [])
      .filter((s) => new Date(s.opened_at) <= to && (s.closed_at ? new Date(s.closed_at) : new Date()) >= from)
      .sort((a, b) => a.opened_at.localeCompare(b.opened_at))
    const first = sessions[0]
    /** Extra packages sold in range — the "Mini shop" line on the form. */
    const shop = live.flatMap((b) => (b.packages ?? []).map((pk) => ({ b, pk }))).filter(({ pk }) => inRange(pk.created_at))
    /** Credit vouchers issued by room changes inside the period. */
    const credits = live.flatMap((b) => (b.vouchers ?? []).map((v) => ({ b, v }))).filter(({ v }) => inRange(v.created_at))
    /** Referral gift vouchers redeemed inside the period — the "commissions" column. */
    const gifts = (referrals.data ?? []).filter((r) => r.redeemed_at && inRange(r.redeemed_at))
    const giftTotal = sum(gifts.map((r) => Number(r.commission)))
    const byMethod = (m: PaymentMethod) => sum(payments.filter(({ p }) => p.method === m).map(({ p }) => Number(p.amount)))
    return {
      stays,
      rows,
      payments,
      /** Cash refunds handed back in the period — a positive figure, counted
       *  in the money-out ledger. The till itself never sees refunds. */
      refundCash: sum(refunds.filter((p) => p.method === 'cash').map((p) => -Number(p.amount))),
      cashIn: byMethod('cash'),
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
  }, [bookings.data, expenses.data, purchases.data, referrals.data, tills.data, fromD, toD])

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
  const totOther = report.rows.reduce((s, r) => s + r.other, 0)
  /** Channel columns — a money channel switched off in branch settings drops
   *  out of the ledger; the untoggled 'other' method keeps its own column. */
  const chans = ([
    { key: 'cash' as const, label: 'Cash', hue: CH_HUE.cash, icon: Banknote, in: report.cashIn, hint: '' },
    { key: 'mpesa' as const, label: 'M-Pesa', hue: CH_HUE.mpesa, icon: Smartphone, in: report.mpesaIn, hint: `till ${formatMoney(mpesaNow)}` },
    { key: 'visa' as const, label: 'Visa', hue: CH_HUE.visa, icon: CreditCard, in: report.visaIn, hint: `card ${formatMoney(cardNow)}` },
    { key: 'bank' as const, label: 'Bank', hue: CH_HUE.bank, icon: Landmark, in: report.bankIn, hint: '' },
  ]).filter((c) => methodOn(profile, c.key))
  const totCh = { cash: totCash, mpesa: totMpesa, visa: totVisa, bank: totBank }
  const totAdvIn = sum(report.rows.map((r) => r.advIn))
  const totAdvance = sum(report.rows.map((r) => r.advance))
  /** A row's collected total counts only the channels on show plus 'other' —
   *  the same money the visible columns add up to. */
  const rowCollected = (r: (typeof report.rows)[number]) => sum([...chans.map((c) => r[c.key]), r.other])
  const totCollected = sum(report.rows.map(rowCollected))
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
    lines.push('ROOM & GUEST LEDGER')
    lines.push(['No', 'Room type', 'Room', 'Guest', 'Phone', 'Arrival', 'Departure', 'Receipt#', ...chans.map((c) => c.label), 'Other', 'Advance in', 'Advance used', 'Advance held', 'Commission voucher', 'Credit vouchers'].map(esc).join(','))
    report.rows.forEach((r, i) => {
      const room = r.b.room != null ? roomById.get(r.b.room) : undefined
      lines.push([
        i + 1, room?.type_label ?? '', r.b.room_name ?? '', r.b.guest_name, r.b.guest_phone, r.b.start, r.b.end,
        r.receipts, ...chans.map((c) => r[c.key].toFixed(2)), r.other.toFixed(2),
        r.advIn.toFixed(2), r.used.toFixed(2), r.advance.toFixed(2),
        r.b.referral ? `${r.b.referral.voucher_code} (${r.b.referral.commission})` : '',
        (r.b.vouchers ?? []).map((v) => `${v.code} (${v.amount})`).join(' '),
      ].map(esc).join(','))
    })
    if (report.shopTotal) lines.push(['', '', 'Mini shop', `${report.shop.length} sales`, '', '', '', '', ...chans.map(() => ''), '', '', '', `billed ${report.shopTotal.toFixed(2)}`, '', ''].map(esc).join(','))
    lines.push(['Total', '', '', '', '', '', '', '', ...chans.map((c) => totCh[c.key].toFixed(2)), totOther.toFixed(2), totAdvIn.toFixed(2), totUsed.toFixed(2), totAdvance.toFixed(2), '', ''].map(esc).join(','))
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
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title="Reception cash summary report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} />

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
              sub={`${scope ? `${scope} · ` : ''}${formatDate(fromD)} — ${formatDate(toD)}`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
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
                      <th className={`${TH} ${t.muted}`}>Guest</th>
                      <th className={`${TH} ${t.muted}`}>Room</th>
                      <th className={`${TH} ${t.muted}`}>Stay</th>
                      {chans.map((c) => (
                        <th key={c.key} className={`${TH} text-right ${TXT[c.hue]}`}>{c.label}</th>
                      ))}
                      <th className={`${TH} text-right ${TXT[CH_HUE.other]}`}>Other</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Adv. in</th>
                      <th className={`${TH} text-right ${TXT.violet}`}>Adv. used</th>
                      <th className={`${TH} text-right ${TXT.green}`}>Advance</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Collected</th>
                      <th className={`${TH} ${TXT.fuchsia}`}>Voucher</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r, i) => {
                      const room = r.b.room != null ? roomById.get(r.b.room) : undefined
                      return (
                        <tr key={r.b.id} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                          <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                          <td className={TD}>
                            <span className="flex items-center gap-2">
                              <span className={`grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-bold ${SOFT[GUEST_HUES[i % GUEST_HUES.length]]}`}>
                                {initials(r.b.guest_name)}
                              </span>
                              <span>
                                <CellLink to={clientDest(me, clientKey(r.b))} title="Open client portal" className="block text-xs font-medium">{r.b.guest_name}</CellLink>
                                <span className={t.muted}>{r.b.guest_phone || '—'}</span>
                                {r.b.status === 'cancelled' && <Pill tone="slate">Cancelled</Pill>}
                                {r.receipts ? <span className={`block font-mono text-[10px] ${t.muted}`}>{r.receipts}</span> : null}
                              </span>
                            </span>
                          </td>
                          <td className={`${TD} whitespace-nowrap`}>
                            <CellLink to={roomDest(me, r.b.room)} title="Open room" className="block text-xs font-semibold">{r.b.room_name ?? '—'}</CellLink>
                            <span className={`text-[10px] ${t.muted}`}>
                              {[room?.type_label, multi ? r.b.branch_name : null].filter(Boolean).join(' · ') || '—'}
                            </span>
                          </td>
                          <td className={`${TD} whitespace-nowrap`}>
                            <span className="block font-medium">{fmtDT(r.b.start)} → {fmtD(r.b.end)}</span>
                            <span className={`text-[10px] ${t.muted}`}>{r.b.nights} {r.b.nights === 1 ? 'night' : 'nights'}</span>
                          </td>
                          {chans.map((c) => (
                            <td key={c.key} className={`${TD} text-right`}>{money(r[c.key], c.hue)}</td>
                          ))}
                          <td className={`${TD} text-right`}>{money(r.other, CH_HUE.other)}</td>
                          <td className={`${TD} text-right`}>{money(r.advIn, 'emerald')}</td>
                          <td className={`${TD} text-right`}>{money(r.used, 'violet')}</td>
                          <td className={`${TD} text-right`}>{money(r.advance, 'green')}</td>
                          <td className={`${TD} text-right`}>{money(rowCollected(r), 'emerald')}</td>
                          <td className={TD}>
                            {r.b.referral || r.b.vouchers?.length ? (
                              <>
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
                              </>
                            ) : <span className="text-slate-300 dark:text-slate-600">—</span>}
                          </td>
                        </tr>
                      )
                    })}
                    {/* Mini shop — extra packages sold at the counter */}
                    <tr>
                      <td className={`${TD} text-center ${t.muted}`}></td>
                      <td className={`${TD} text-xs font-semibold italic`} colSpan={8 + chans.length}>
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
                    <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={4}>Total — {report.rows.length} {report.rows.length === 1 ? 'stay' : 'stays'}</td>
                      {chans.map((c) => (
                        <td key={c.key} className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[c.hue]}`}>{formatMoney(totCh[c.key])}</td>
                      ))}
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[CH_HUE.other]}`}>{formatMoney(totOther)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(totAdvIn)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(totUsed)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.green}`}>{formatMoney(totAdvance)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(totCollected)}</td>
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
