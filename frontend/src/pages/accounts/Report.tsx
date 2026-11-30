import { Banknote, BedDouble, CreditCard, ReceiptText, TrendingUp, Wallet } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat } from '../../components/hr/ui'
import { bnb, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  BAND, CH_HUE, GRID, GUEST_HUES, RangePanel, SheetBoundary, STAY_TONE, SOFT, TD, TH, TXT,
  downloadCsv, esc, fmtD, fmtDT, initials, money, sum, useRange, type Hue,
} from './reportTools'
import type { AccountPageProps } from './types'

/** One labelled box on the form's right column, e.g. "M-Pesa summary". */
function Box({ hue, label, children }: { hue: Hue; label: ReactNode; children: ReactNode }) {
  return (
    <div className={`border-b ${GRID}`}>
      <p className={`px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${BAND[hue]} ${TXT[hue]}`}>{label}</p>
      <div className={`divide-y divide-slate-900/5 dark:divide-white/5`}>{children}</div>
    </div>
  )
}

/** A label ↔ value row inside a Box — the bordered fields of the paper form. */
function Field({ label, value, strong, hint }: { label: ReactNode; value: ReactNode; strong?: boolean; hint?: string }) {
  return (
    <div className="flex items-stretch justify-between gap-2 pl-4 text-xs">
      <span className={`py-1.5 ${strong ? 'font-semibold' : ''}`}>{label}</span>
      <span className={`grid min-w-[5.5rem] place-items-center border-l px-2 py-1.5 text-right font-mono font-semibold ${GRID} ${hint ?? ''}`}>{value}</span>
    </div>
  )
}

export default function Report(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <ReportBody {...props} />
    </SheetBoundary>
  )
}

function ReportBody({ t, me, branch, scope }: AccountPageProps) {
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch }), [branch])
  const rooms = useApi(() => bnb.rooms({ branch }), [branch])
  const expenses = useApi(() => bnb.expenses({ branch }), [branch])
  const purchases = useApi(() => bnb.purchases({ branch }), [branch])
  const referrals = useApi(() => bnb.referrals({ limit: 500, branch }), [branch])
  const tills = useApi(() => bnb.tills({ branch }), [branch])
  const { fromD, toD, setFromD, setToD, from, to, inRange, overlaps } = useRange()

  const roomById = useMemo(() => new Map((rooms.data ?? []).map((r) => [r.id, r])), [rooms.data])

  const report = useMemo(() => {
    const live = (bookings.data ?? []).filter((b) => b.status !== 'cancelled')
    const stays = live
      .filter((b) => overlaps(b.start, b.end))
      .sort((a, b) => (a.room_name ?? '').localeCompare(b.room_name ?? '', undefined, { numeric: true }) || a.start.localeCompare(b.start))
    /** Ledger rows — per-stay money split by payment channel, range-filtered. */
    const rows = stays.map((b) => {
      const pays = (b.payments ?? []).filter((p) => inRange(p.created_at))
      const by = (...ms: PaymentMethod[]) => sum(pays.filter((p) => ms.includes(p.method)).map((p) => Number(p.amount)))
      return {
        b,
        cash: by('cash'),
        mpesa: by('mpesa'),
        visa: by('visa'),
        other: by('bank', 'other'),
        receipts: pays.map((p) => (p.reference ? `${p.receipt_number} ${p.reference}` : p.receipt_number)).join(', '),
      }
    })
    const payments = live.flatMap((b) => (b.payments ?? []).map((p) => ({ b, p }))).filter(({ p }) => inRange(p.created_at))
    const exp = (expenses.data ?? []).filter((e) => inRange(e.created_at))
    const pur = (purchases.data ?? []).filter((p) => inRange(p.created_at))
    /** Till sessions overlapping the period — the "shifts" on the paper form. */
    const sessions = (tills.data ?? [])
      .filter((s) => new Date(s.opened_at) <= to && new Date(s.closed_at ?? s.opened_at) >= from)
      .sort((a, b) => a.opened_at.localeCompare(b.opened_at))
    const first = sessions[0]
    /** Extra packages sold in range — the "Mini shop" line on the form. */
    const shop = live.flatMap((b) => (b.packages ?? []).map((pk) => ({ b, pk }))).filter(({ pk }) => inRange(pk.created_at))
    /** Credit vouchers issued by room changes inside the period. */
    const credits = live.flatMap((b) => (b.vouchers ?? []).map((v) => ({ b, v }))).filter(({ v }) => inRange(v.created_at))
    /** Referral gift vouchers redeemed inside the period — the "commissions" column. */
    const gifts = (referrals.data ?? []).filter((r) => r.redeemed_at && inRange(r.redeemed_at))
    const byMethod = (m: PaymentMethod) => sum(payments.filter(({ p }) => p.method === m).map(({ p }) => Number(p.amount)))
    return {
      stays,
      rows,
      revenue: stays.reduce((s, b) => s + Number(b.bill), 0),
      deposits: stays.reduce((s, b) => s + Number(b.deposit ?? 0), 0),
      payments,
      advance: payments.reduce((s, { p }) => s + Number(p.amount), 0),
      cashIn: byMethod('cash'),
      mpesaIn: byMethod('mpesa'),
      visaIn: byMethod('visa'),
      otherIn: byMethod('bank') + byMethod('other'),
      exp,
      expPaid: exp.filter((e) => e.payment_status === 'paid').reduce((s, e) => s + Number(e.amount), 0),
      pur,
      purPaid: pur.filter((p) => p.payment_status === 'paid').reduce((s, p) => s + Number(p.total), 0),
      shop,
      shopTotal: sum(shop.map(({ pk }) => Number(pk.amount))),
      sessions,
      prevCash: Number(first?.opening_float ?? 0),
      prevMpesa: Number(first?.opening_mpesa ?? 0),
      prevCard: Number(first?.opening_card ?? 0),
      drawCash: sum(sessions.map((s) => Number(s.drawings_cash))),
      drawMpesa: sum(sessions.map((s) => Number(s.drawings_mpesa))),
      drawCard: sum(sessions.map((s) => Number(s.drawings_card))),
      expected: sum(sessions.filter((s) => s.status === 'closed').map((s) => Number(s.expected))),
      counted: sum(sessions.filter((s) => s.status === 'closed').map((s) => Number(s.closing_count ?? 0))),
      short: sum(sessions.map((s) => Math.min(0, Number(s.over_short ?? 0)))),
      credits,
      creditTotal: sum(credits.map(({ v }) => Number(v.amount))),
      gifts,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, expenses.data, purchases.data, referrals.data, tills.data, fromD, toD])

  const received = report.deposits + report.advance
  const spending = report.expPaid + report.purPaid
  const net = received - spending
  /** Paid out of the drawer — the form's "PCV (total amount paid for)". */
  const paidOut = report.drawCash + spending
  const netCash = report.cashIn - paidOut
  const mpesaNow = report.prevMpesa + report.mpesaIn - report.drawMpesa
  const mpesaDiff = mpesaNow - report.prevMpesa
  const cardNow = report.prevCard + report.visaIn - report.drawCard
  const totCash = report.rows.reduce((s, r) => s + r.cash, 0)
  const totMpesa = report.rows.reduce((s, r) => s + r.mpesa, 0)
  const totVisa = report.rows.reduce((s, r) => s + r.visa, 0)
  const totOther = report.rows.reduce((s, r) => s + r.other, 0)
  const branchName = scope ?? report.stays[0]?.branch_name ?? report.sessions[0]?.branch_name ?? 'Branch'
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
    lines.push('No,Room type,Room,Guest,Phone,Arrival,Departure,Receipt#,Cash,M-Pesa,Visa,Other,Commission voucher,Credit vouchers')
    report.rows.forEach((r, i) => {
      const room = roomById.get(r.b.room)
      lines.push([
        i + 1, room?.type_label ?? '', r.b.room_name ?? '', r.b.guest_name, r.b.guest_phone, r.b.start, r.b.end,
        r.receipts, r.cash.toFixed(2), r.mpesa.toFixed(2), r.visa.toFixed(2), r.other.toFixed(2),
        r.b.referral?.voucher_code ?? '',
        (r.b.vouchers ?? []).map((v) => `${v.code} (${v.amount})`).join(' '),
      ].map(esc).join(','))
    })
    if (report.shopTotal) lines.push(['', '', 'Mini shop', `${report.shop.length} sales`, '', '', '', '', '', '', '', '', `billed ${report.shopTotal.toFixed(2)}`].map(esc).join(','))
    lines.push(['Total', '', '', '', '', '', '', '', totCash.toFixed(2), totMpesa.toFixed(2), totVisa.toFixed(2), totOther.toFixed(2), '', ''].map(esc).join(','))
    lines.push('')
    lines.push('M-PESA SUMMARY')
    lines.push(`Previous balance (before shift),${report.prevMpesa.toFixed(2)}`)
    lines.push(`Current balance (end of shift),${mpesaNow.toFixed(2)}`)
    lines.push(`Difference (float claimable),${mpesaDiff.toFixed(2)}`)
    lines.push(`Total M-Pesa (real sales),${report.mpesaIn.toFixed(2)}`)
    lines.push('')
    lines.push('CASH SUMMARY')
    lines.push(`Total cash collected,${report.cashIn.toFixed(2)}`)
    lines.push(`Gift vouchers redeemed (commission),${report.gifts.length}`)
    lines.push(`PCV (total amount paid for),${paidOut.toFixed(2)}`)
    lines.push(`Cash - commission - PCV,${netCash.toFixed(2)}`)
    lines.push(`Short (acknowledged),${report.short.toFixed(2)}`)
    lines.push(`Actual money (banked amount),${report.counted.toFixed(2)}`)
    lines.push(`Credits in my shift,${report.creditTotal.toFixed(2)}`)
    lines.push('')
    lines.push('VISA SUMMARY')
    lines.push(`Total Visa collected,${report.visaIn.toFixed(2)}`)
    lines.push(`Card balance (end of shift),${cardNow.toFixed(2)}`)
    lines.push('')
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

  const thCls = TH
  const tdCls = TD
  const sign = `mt-8 border-t border-dashed border-slate-400 pt-1 text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400`

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title="Reception cash summary report" me={me} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { bookings.reload(); rooms.reload(); expenses.reload(); purchases.reload(); referrals.reload(); tills.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat t={t} i={0} icon={TrendingUp} label="Room revenue" value={formatMoney(report.revenue)} hint={`${report.stays.length} bookings in period`} />
            <Stat t={t} i={1} icon={Wallet} label="Money received" value={formatMoney(received)} hint="deposits + advance payments" />
            <Stat t={t} i={2} icon={Banknote} label="Spending (paid)" value={formatMoney(spending)} hint="expenses + stock" />
            <Stat t={t} i={3} icon={CreditCard} label="Net cash position" value={formatMoney(net)} />
          </div>

          {/* ---- The report sheet — mirrors the printed reception form ---- */}
          <section data-report-sheet className={`overflow-hidden ${t.radius} ${t.card}`}>
            {/* Sheet header */}
            <div data-sheet-head className="flex flex-wrap items-center justify-between gap-3 bg-slate-800 px-4 py-3.5 text-white sm:px-5 dark:bg-slate-900">
              <div className="flex items-center gap-3">
                <span className="grid size-10 place-items-center rounded-lg bg-white/10">
                  <ReceiptText className="size-5" />
                </span>
                <div>
                  <h2 className="text-sm font-bold uppercase tracking-wider sm:text-base">Reception cash summary report</h2>
                  <p className="text-[11px] text-white/60">{branchName} · {formatDate(fromD)} — {formatDate(toD)}</p>
                </div>
              </div>
              <div className="flex gap-5 text-[11px] text-white/80">
                <span>Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>
                <span>Shift: <span className="font-semibold text-white">[ {report.sessions.length || '—'} ]</span></span>
              </div>
            </div>

            <div className="grid lg:grid-cols-[minmax(0,1fr)_340px]">
              {/* ---- Left: room & guest ledger ---- */}
              <div className="overflow-x-auto">
                {!report.rows.length ? (
                  <div className="p-5">
                    <Empty t={t} icon={BedDouble} title="No stays in this period" text="Bookings overlapping the selected dates appear here with their payment breakdown." />
                  </div>
                ) : (
                  <table className="rtable w-full min-w-[64rem] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${thCls} w-8 text-center ${t.muted}`}>#</th>
                        <th className={`${thCls} ${t.muted}`}>Room</th>
                        <th className={`${thCls} ${t.muted}`}>Type</th>
                        <th className={`${thCls} ${t.muted}`}>Guest details</th>
                        <th className={`${thCls} ${t.muted}`}>Arrival</th>
                        <th className={`${thCls} ${t.muted}`}>Departure</th>
                        <th className={`${thCls} ${t.muted}`}>Receipt#</th>
                        <th className={`${thCls} text-right ${TXT[CH_HUE.cash]}`}>Cash</th>
                        <th className={`${thCls} text-right ${TXT[CH_HUE.mpesa]}`}>M-Pesa</th>
                        <th className={`${thCls} text-right ${TXT[CH_HUE.visa]}`}>Visa</th>
                        <th className={`${thCls} ${TXT.fuchsia}`}>Commiss.</th>
                        <th className={`${thCls} ${TXT.teal}`}>Vouchers</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.rows.map((r, i) => {
                        const room = roomById.get(r.b.room)
                        return (
                          <tr key={r.b.id} className="align-top odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                            <td className={`${tdCls} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                            <td className={`${tdCls} whitespace-nowrap`}>
                              <span className="block text-xs font-semibold">{r.b.room_name ?? '—'}</span>
                              {multi && <span className={`block text-[10px] ${t.muted}`}>{r.b.branch_name}</span>}
                              <Pill tone={STAY_TONE[r.b.status] ?? 'slate'}>{r.b.status_label}</Pill>
                            </td>
                            <td className={`${tdCls} font-medium`}>{room?.type_label ?? '—'}</td>
                            <td className={tdCls}>
                              <span className="flex items-center gap-2">
                                <span className={`grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-bold ${SOFT[GUEST_HUES[i % GUEST_HUES.length]]}`}>
                                  {initials(r.b.guest_name)}
                                </span>
                                <span>
                                  <span className="block text-xs font-medium">{r.b.guest_name}</span>
                                  <span className={t.muted}>{r.b.guest_phone || '—'}</span>
                                  {(r.b.companions?.length ?? 0) > 0 && <span className={`block ${t.muted}`}>+{r.b.companions.length} in party</span>}
                                  {Number(r.b.deposit ?? 0) > 0 && <span className={`block ${TXT.amber}`}>Dep: {formatMoney(r.b.deposit ?? 0)}</span>}
                                </span>
                              </span>
                            </td>
                            <td className={`${tdCls} whitespace-nowrap ${t.muted}`}>{fmtDT(r.b.start)}</td>
                            <td className={`${tdCls} whitespace-nowrap ${t.muted}`}>{fmtD(r.b.end)}</td>
                            <td className={`${tdCls} font-mono`}>{r.receipts || '—'}</td>
                            <td className={`${tdCls} text-right`}>{money(r.cash, CH_HUE.cash)}</td>
                            <td className={`${tdCls} text-right`}>{money(r.mpesa, CH_HUE.mpesa)}</td>
                            <td className={`${tdCls} text-right`}>{money(r.visa, CH_HUE.visa)}</td>
                            <td className={tdCls}>
                              {r.b.referral
                                ? <span className={`font-mono font-semibold ${TXT.fuchsia}`} title={`${r.b.referral.maturity_label} — ${r.b.referral.referrer_name}`}>{r.b.referral.voucher_code}</span>
                                : <span className="text-slate-300 dark:text-slate-600">—</span>}
                            </td>
                            <td className={tdCls}>
                              {r.b.vouchers?.length ? r.b.vouchers.map((v) => (
                                <span key={v.id} className="block whitespace-nowrap">
                                  <span className={`font-mono font-semibold ${TXT.teal}`}>{v.code}</span>
                                  <span className={t.muted}> {formatMoney(v.amount)}</span>
                                </span>
                              )) : <span className="text-slate-300 dark:text-slate-600">—</span>}
                            </td>
                          </tr>
                        )
                      })}
                      {/* Mini shop — extra packages sold at the counter */}
                      <tr className="align-top">
                        <td className={`${tdCls} text-center ${t.muted}`}></td>
                        <td className={`${tdCls} text-xs font-semibold italic`} colSpan={6}>Mini shop</td>
                        <td className={`${tdCls} text-center ${t.muted}`} colSpan={4}>
                          {report.shop.length
                            ? `${report.shop.length} ${report.shop.length === 1 ? 'sale' : 'sales'} · billed ${formatMoney(report.shopTotal)}`
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={tdCls}></td>
                      </tr>
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                        <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={7}>Total — {report.rows.length} {report.rows.length === 1 ? 'stay' : 'stays'}</td>
                        <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[CH_HUE.cash]}`}>{formatMoney(totCash)}</td>
                        <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[CH_HUE.mpesa]}`}>{formatMoney(totMpesa)}</td>
                        <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[CH_HUE.visa]}`}>{formatMoney(totVisa)}</td>
                        <td className="px-2 py-2.5" colSpan={2}></td>
                      </tr>
                    </tfoot>
                  </table>
                )}
              </div>

              {/* ---- Right: summary boxes ---- */}
              <aside className={`border-t lg:border-l lg:border-t-0 ${GRID}`}>
                <Box hue={CH_HUE.mpesa} label="M-Pesa summary · ignore if not applicable">
                  <Field label="Previous balance (before shift)" value={formatMoney(report.prevMpesa)} />
                  <Field label="Current balance (end of shift)" value={formatMoney(mpesaNow)} strong />
                  <Field label="Difference (float claimable)" value={formatMoney(mpesaDiff)} hint={TXT[CH_HUE.mpesa]} />
                  <Field label="Short (acknowledged by reception)" value="—" />
                  <Field label="Total M-Pesa (real sales, all/ideal)" value={formatMoney(report.mpesaIn)} strong hint={TXT[CH_HUE.mpesa]} />
                </Box>

                <Box hue={CH_HUE.cash} label="Cash summary · ignore if not applicable">
                  <Field label="Total cash collected" value={formatMoney(report.cashIn)} strong hint={TXT[CH_HUE.cash]} />
                  <Field label="Total commission deducted" value={`${report.gifts.length} ${report.gifts.length === 1 ? 'voucher' : 'vouchers'}`} hint={TXT.fuchsia} />
                  <Field label="PCV (total amount paid for)" value={formatMoney(paidOut)} hint={TXT.rose} />
                  <Field label="Cash − Commission − PCV" value={formatMoney(netCash)} strong />
                  <Field label="Short (acknowledged by reception)" value={report.short < 0 ? formatMoney(-report.short) : '—'} hint={TXT.rose} />
                  <Field label="Actual money (banked amount)" value={report.sessions.some((s) => s.status === 'closed') ? formatMoney(report.counted) : '—'} strong />
                  <Field label="Credits in my shift" value={formatMoney(report.creditTotal)} hint={TXT.teal} />
                </Box>

                <Box hue={CH_HUE.visa} label="Visa summary · ignore if not applicable">
                  <Field label="Total visa collected" value={formatMoney(report.visaIn)} strong hint={TXT[CH_HUE.visa]} />
                  <Field label="Card balance (end of shift)" value={formatMoney(cardNow)} />
                  {report.otherIn > 0 && <Field label="Bank & other channels" value={formatMoney(report.otherIn)} hint={TXT.violet} />}
                </Box>

                <Box hue="indigo" label="Confirmation & handover between shifts">
                  <div className="grid grid-cols-2">
                    <p className={`border-r ${GRID} px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400`}>Current shift</p>
                    <p className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Next shift</p>
                  </div>
                  {report.sessions.map((s) => (
                    <div key={s.id} className="grid grid-cols-2 border-t border-slate-900/5 dark:border-white/5">
                      <span className={`flex items-center gap-1.5 border-r ${GRID} px-4 py-2`}>
                        <span className={`grid size-6 shrink-0 place-items-center rounded-full text-[9px] font-bold ${SOFT.indigo}`}>{initials(s.opened_by_name ?? 'S')}</span>
                        <span className="min-w-0 truncate text-[11px]">{s.opened_by_name ?? 'staff'}<span className={`block ${t.muted}`}>{fmtDT(s.opened_at)}</span></span>
                      </span>
                      <span className="flex items-center gap-1.5 px-4 py-2">
                        {s.status === 'closed' ? (
                          <>
                            <span className={`grid size-6 shrink-0 place-items-center rounded-full text-[9px] font-bold ${SOFT.teal}`}>{initials(s.closed_by_name ?? 'S')}</span>
                            <span className="min-w-0 truncate text-[11px]">{s.closed_by_name ?? 'staff'}<span className={`block ${t.muted}`}>{s.closed_at ? fmtDT(s.closed_at) : ''}</span></span>
                          </>
                        ) : (
                          <Pill tone="amber">Still open</Pill>
                        )}
                      </span>
                    </div>
                  ))}
                  <div className="grid grid-cols-2 border-t border-slate-900/5 px-4 pb-3 dark:border-white/5">
                    <p className={sign}>Name &amp; signature</p>
                    <p className={sign}>Name &amp; signature</p>
                  </div>
                </Box>

                {/* Back-office confirmation — the bottom-right block on the form */}
                <div>
                  <p className="bg-rose-500/10 px-4 py-1.5 text-[10px] font-bold italic tracking-wide text-rose-700 dark:text-rose-300">
                    Note: this section is for back office use ONLY
                  </p>
                  <p className="px-4 pt-2.5 text-[11px] font-semibold uppercase tracking-wide">Initial confirmation (pre-deposit)</p>
                  <div className="grid grid-cols-2 px-4">
                    <p className={sign}>Name</p>
                    <p className={sign}>Signature</p>
                  </div>
                  <p className="px-4 pt-4 text-[11px] font-semibold uppercase tracking-wide">Final confirmation (deposit)</p>
                  <div className="grid grid-cols-2 px-4 pb-4">
                    <p className={sign}>Name</p>
                    <p className={sign}>Signature</p>
                  </div>
                  <p className={`border-t ${GRID} bg-rose-500/10 px-4 py-1.5 text-[10px] font-bold italic tracking-wide text-rose-700 dark:text-rose-300`}>
                    Note: this section is for back office use ONLY
                  </p>
                </div>
              </aside>
            </div>
          </section>
        </>
      )}
    </>
  )
}
