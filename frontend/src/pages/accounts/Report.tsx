import { BedDouble } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel } from '../../components/hr/ui'
import { bnb, type PaymentMethod } from '../../lib/bnb'
import { formatMoney, useApi } from '../../lib/hr'
import {
  CH_HUE, GRID, RangePanel, SheetBoundary, TD, TH,
  downloadCsv, esc, fmtD, fmtDT, money, sum, useRange,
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
    const giftTotal = sum(gifts.map((r) => Number(r.commission)))
    const byMethod = (m: PaymentMethod) => sum(payments.filter(({ p }) => p.method === m).map(({ p }) => Number(p.amount)))
    return {
      stays,
      rows,
      payments,
      cashIn: byMethod('cash'),
      mpesaIn: byMethod('mpesa'),
      visaIn: byMethod('visa'),
      exp,
      expPaid: exp.filter((e) => e.payment_status === 'paid').reduce((s, e) => s + Number(e.amount), 0),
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

  /** Paid out of the drawer — the form's "PCV (total amount paid for)". */
  const paidOut = report.drawCash + report.expPaid + report.purPaid
  const netCash = report.cashIn - paidOut
  const mpesaNow = report.prevMpesa + report.mpesaIn - report.drawMpesa
  const mpesaDiff = mpesaNow - report.prevMpesa
  const cardNow = report.prevCard + report.visaIn - report.drawCard
  const totCash = report.rows.reduce((s, r) => s + r.cash, 0)
  const totMpesa = report.rows.reduce((s, r) => s + r.mpesa, 0)
  const totVisa = report.rows.reduce((s, r) => s + r.visa, 0)
  const totOther = report.rows.reduce((s, r) => s + r.other, 0)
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
      const room = r.b.room != null ? roomById.get(r.b.room) : undefined
      lines.push([
        i + 1, room?.type_label ?? '', r.b.room_name ?? '', r.b.guest_name, r.b.guest_phone, r.b.start, r.b.end,
        r.receipts, r.cash.toFixed(2), r.mpesa.toFixed(2), r.visa.toFixed(2), r.other.toFixed(2),
        r.b.referral ? `${r.b.referral.voucher_code} (${r.b.referral.commission})` : '',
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
    lines.push(`Gift vouchers redeemed (commission),${report.gifts.length},${report.giftTotal.toFixed(2)}`)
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

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title="Reception cash summary report" me={me} item={item} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { bookings.reload(); rooms.reload(); expenses.reload(); purchases.reload(); referrals.reload(); tills.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <section data-report-sheet className={`overflow-hidden ${t.radius} ${t.card}`}>
          <div className="overflow-x-auto">
            {!report.rows.length ? (
              <div className="p-5">
                <Empty t={t} icon={BedDouble} title="No stays in this period" text="Bookings overlapping the selected dates appear here with their payment breakdown." />
              </div>
            ) : (
              <table className="rtable w-full min-w-[60rem] border-collapse text-left text-[11px]">
                <thead>
                  <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                    <th className={`${thCls} w-8 text-center ${t.muted}`}>#</th>
                    <th className={`${thCls} ${t.muted}`}>Room</th>
                    <th className={`${thCls} ${t.muted}`}>Type</th>
                    <th className={`${thCls} ${t.muted}`}>Guest</th>
                    <th className={`${thCls} ${t.muted}`}>Phone</th>
                    <th className={`${thCls} ${t.muted}`}>Arrival</th>
                    <th className={`${thCls} ${t.muted}`}>Departure</th>
                    <th className={`${thCls} ${t.muted}`}>Receipt#</th>
                    <th className={`${thCls} text-right ${t.muted}`}>Cash</th>
                    <th className={`${thCls} text-right ${t.muted}`}>M-Pesa</th>
                    <th className={`${thCls} text-right ${t.muted}`}>Visa</th>
                    <th className={`${thCls} ${t.muted}`}>Commiss.</th>
                    <th className={`${thCls} ${t.muted}`}>Vouchers</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r, i) => {
                    const room = r.b.room != null ? roomById.get(r.b.room) : undefined
                    return (
                      <tr key={r.b.id} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                        <td className={`${tdCls} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                        <td className={`${tdCls} whitespace-nowrap`}>
                          <span className="block text-xs font-semibold">{r.b.room_name ?? '—'}</span>
                          {multi && <span className={`block text-[10px] ${t.muted}`}>{r.b.branch_name}</span>}
                        </td>
                        <td className={`${tdCls} font-medium`}>{room?.type_label ?? '—'}</td>
                        <td className={`${tdCls} text-xs font-medium`}>{r.b.guest_name}</td>
                        <td className={`${tdCls} ${t.muted}`}>{r.b.guest_phone || '—'}</td>
                        <td className={`${tdCls} whitespace-nowrap ${t.muted}`}>{fmtDT(r.b.start)}</td>
                        <td className={`${tdCls} whitespace-nowrap ${t.muted}`}>{fmtD(r.b.end)}</td>
                        <td className={`${tdCls} font-mono`}>{r.receipts || '—'}</td>
                        <td className={`${tdCls} text-right`}>{money(r.cash, CH_HUE.cash)}</td>
                        <td className={`${tdCls} text-right`}>{money(r.mpesa, CH_HUE.mpesa)}</td>
                        <td className={`${tdCls} text-right`}>{money(r.visa, CH_HUE.visa)}</td>
                        <td className={tdCls}>
                          {r.b.referral
                            ? <span className="font-mono">{r.b.referral.voucher_code} <span className={t.muted}>{formatMoney(r.b.referral.commission)}</span></span>
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={tdCls}>
                          {r.b.vouchers?.length ? r.b.vouchers.map((v) => (
                            <span key={v.id} className="block whitespace-nowrap font-mono">
                              {v.code} <span className={t.muted}>{formatMoney(v.amount)}</span>
                            </span>
                          )) : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                      </tr>
                    )
                  })}
                  {/* Mini shop — extra packages sold at the counter */}
                  <tr>
                    <td className={`${tdCls} text-center ${t.muted}`}></td>
                    <td className={`${tdCls} text-xs font-semibold italic`} colSpan={7}>Mini shop</td>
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
                    <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={8}>Total — {report.rows.length} {report.rows.length === 1 ? 'stay' : 'stays'}</td>
                    <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{formatMoney(totCash)}</td>
                    <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{formatMoney(totMpesa)}</td>
                    <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{formatMoney(totVisa)}</td>
                    <td className="px-2 py-2.5" colSpan={2}></td>
                  </tr>
                </tfoot>
              </table>
            )}
          </div>
        </section>
      )}
    </>
  )
}
