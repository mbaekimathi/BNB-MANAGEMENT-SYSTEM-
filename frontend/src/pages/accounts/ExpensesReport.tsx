import { Banknote, CheckCircle2, HandCoins, Hourglass, Store, Wallet } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat, StatGroup, type Tone } from '../../components/hr/ui'
import { bnb, EXPENSE_CATEGORIES } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import { isBranchRole } from '../../lib/roles'
import {
  BAND, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  downloadCsv, esc, fmtDT, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

const PAY_TONE: Record<string, Tone> = { paid: 'green', pending: 'amber' }
/** Kiosk deliveries can be part-paid — green once settled, amber part, red unpaid. */
const KIOSK_TONE: Record<string, Tone> = { paid: 'green', partial: 'amber', unpaid: 'red' }

/** One category's rollup — commission payouts stay on their own line, apart
 *  from ordinary spending. */
interface CatRow {
  key: string
  label: string
  rows: number
  paid: number
  pending: number
}

export default function ExpensesReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <ExpensesReportBody {...props} />
    </SheetBoundary>
  )
}

function ExpensesReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, rangeText , tillsApi } = useReportRange(me, branch)
  // The server bounds the list by the period — the page re-filters by the same
  // window, so a picked session narrows it further.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const expenses = useApi(() => bnb.expenses({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  /** Kiosk stock deliveries — reported apart from the expense categories, in
   *  their own colour. Only roles the kiosk API serves can load them. */
  const kioskOk = isBranchRole(me.role) || me.role === 'admin' || me.role === 'it_support'
  const kiosk = useApi(() => (kioskOk ? bnb.kioskPurchases({ branch, from: fromISO, to: toISO }) : Promise.resolve([])), [kioskOk, branch, fromISO, toISO])

  const report = useMemo(() => {
    /** Expenses recorded inside the period, oldest first. */
    const rows = (expenses.data ?? []).filter((e) => inRange(e.created_at)).sort((a, z) => a.created_at.localeCompare(z.created_at))
    /** Category rollups follow the register dropdown's order. */
    const cats: CatRow[] = EXPENSE_CATEGORIES.map((c) => ({ key: c.value, label: c.label, rows: 0, paid: 0, pending: 0 }))
    const byCat = new Map(cats.map((c) => [c.key, c]))
    for (const e of rows) {
      const c = byCat.get(e.category) ?? byCat.get('other')!
      c.rows += 1
      if (e.payment_status === 'paid') c.paid += Number(e.amount)
      else c.pending += Number(e.amount)
    }
    /** Kiosk stock deliveries in the period — `amount_paid` is what actually
     *  left the branch; `balance` is still owed to the supplier. */
    const kRows = (kiosk.data ?? []).filter((p) => inRange(p.created_at)).sort((a, z) => a.created_at.localeCompare(z.created_at))
    return {
      rows,
      cats: cats.filter((c) => c.rows),
      paid: sum(rows.filter((e) => e.payment_status === 'paid' && e.category !== 'commission').map((e) => Number(e.amount))),
      commission: sum(rows.filter((e) => e.payment_status === 'paid' && e.category === 'commission').map((e) => Number(e.amount))),
      pending: sum(rows.filter((e) => e.payment_status === 'pending').map((e) => Number(e.amount))),
      kioskRows: kRows,
      kioskPaid: sum(kRows.map((p) => Number(p.amount_paid))),
      kioskOwed: sum(kRows.map((p) => Number(p.balance))),
      kioskTotal: sum(kRows.map((p) => Number(p.total))),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses.data, kiosk.data, fromD, toD])

  const total = sum(report.rows.map((e) => Number(e.amount)))
  const totalPaid = sum(report.cats.map((c) => c.paid))
  const totalPending = sum(report.cats.map((c) => c.pending))
  const branchName = scope ?? report.rows[0]?.branch_name ?? 'Branch'
  /** Company-wide view — ledger rows name their branch. */
  const multi = scope === 'All branches'
  const ready = Boolean(expenses.data && kiosk.data)
  const error = expenses.error || kiosk.error
  const loading = (expenses.loading || kiosk.loading) && !ready
  const dash = <span className="text-slate-300 dark:text-slate-600">—</span>

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Expenses report,${esc(fromD)} to ${esc(toD)}`)
    lines.push('')
    lines.push('SPENDING PER CATEGORY')
    lines.push('Category,Records,Paid,Pending,Total')
    report.cats.forEach((c) => lines.push([c.label, c.rows, c.paid.toFixed(2), c.pending.toFixed(2), (c.paid + c.pending).toFixed(2)].map(esc).join(',')))
    lines.push(['Total', report.rows.length, totalPaid.toFixed(2), totalPending.toFixed(2), total.toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push('EXPENSE LOG')
    lines.push('No,Date,Category,Expense,Paid to,Phone,Channel,Status,Amount')
    report.rows.forEach((e, i) =>
      lines.push([i + 1, e.created_at, e.category_label, e.name, e.supplier_name, e.supplier_phone, e.method_label ?? '', e.payment_status_label, Number(e.amount).toFixed(2)].map(esc).join(',')))
    lines.push('')
    lines.push('KIOSK STOCK PURCHASES')
    lines.push('No,Date,Purchase,Supplier,Phone,Items,Status,Paid,Total')
    report.kioskRows.forEach((p, i) =>
      lines.push([i + 1, p.created_at, p.number, p.supplier_name, p.supplier_phone, p.lines.map((l) => `${l.item_name} x${l.quantity}`).join('; '), p.payment_status_label, Number(p.amount_paid).toFixed(2), Number(p.total).toFixed(2)].map(esc).join(',')))
    lines.push(`Owed to kiosk suppliers,,,,,,,${report.kioskOwed.toFixed(2)}`)
    downloadCsv(`expenses-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} onRefresh={() => { expenses.reload(); kiosk.reload(); tillsApi.reload() }} ready={ready} title="Expenses report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { expenses.reload(); kiosk.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-5">
            <Stat t={t} i={0} icon={CheckCircle2} label="Expenses paid" value={formatMoney(report.paid)} hint="excl. commissions" />
            <Stat t={t} i={1} icon={HandCoins} label="Commissions paid" value={formatMoney(report.commission)} hint="referral payouts" />
            <Stat t={t} i={2} icon={Store} label="Kiosk stock" value={formatMoney(report.kioskPaid)} hint={report.kioskOwed ? `${formatMoney(report.kioskOwed)} still owed` : 'paid to suppliers'} />
            <Stat t={t} i={3} icon={Hourglass} label="Pending payment" value={formatMoney(report.pending)} />
            <Stat t={t} i={4} icon={Wallet} label="Expenses recorded" value={report.rows.length} hint="in the selected period" />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={Banknote}
              title="Expenses report"
              sub={`${branchName} · ${rangeText} · spending per category and the full expense log`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />

            {/* ---- Spending per category ---- */}
            <p className={`border-b px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.rose} ${TXT.rose}`}>Spending per category</p>
            {!report.cats.length ? (
              <div className="p-5">
                <Empty t={t} icon={Banknote} title="No expenses in this period" text="Branch spending recorded in the selected dates appears here, rolled up per category. Widen the range to look further back." />
              </div>
            ) : (
              <ListTable>
                <table className="sticky-col w-full min-w-[36rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} ${t.muted}`}>Category</th>
                      <th className={`${TH} text-right ${t.muted}`}>Records</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Paid</th>
                      <th className={`${TH} text-right ${TXT.amber}`}>Pending</th>
                      <th className={`${TH} text-right ${TXT.rose}`}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.cats.map((c) => (
                      <tr key={c.key} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                        <td className={`${TD} text-xs font-semibold`}>{c.label}</td>
                        <td className={`${TD} text-right`}>{c.rows}</td>
                        <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>{c.paid ? formatMoney(c.paid) : dash}</td>
                        <td className={`${TD} text-right font-semibold ${TXT.amber}`}>{c.pending ? formatMoney(c.pending) : dash}</td>
                        <td className={`${TD} text-right font-semibold ${TXT.rose}`}>{formatMoney(c.paid + c.pending)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                      <td className={`border-r ${GRID} px-2 py-2.5`}>Total</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.rows.length}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(totalPaid)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.amber}`}>{formatMoney(totalPending)}</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(total)}</td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}

            {/* ---- Expense log ---- */}
            <p className={`border-b border-t px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.rose} ${TXT.rose}`}>Expense log</p>
            {!report.rows.length ? (
              <p className={`px-4 py-4 text-xs ${t.muted}`}>No expenses recorded in this period — paid and pending spending appear here. Widen the range to look further back.</p>
            ) : (
              <ListTable>
                <table className="sticky-col-3 w-full min-w-[56rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      <th className={`${TH} ${t.muted}`}>Date</th>
                      <th className={`${TH} ${t.muted}`}>Category</th>
                      <th className={`${TH} ${t.muted}`}>Expense</th>
                      <th className={`${TH} ${t.muted}`}>Paid to</th>
                      <th className={`${TH} ${t.muted}`}>Channel</th>
                      <th className={`${TH} ${t.muted}`}>Status</th>
                      <th className={`${TH} text-right ${TXT.rose}`}>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((e, i) => (
                      <tr key={e.id} className={`odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04] ${e.payment_status === 'paid' ? '' : 'opacity-60'}`}>
                        <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                        <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(e.created_at)}</td>
                        <td className={TD}>{e.category_label}</td>
                        <td className={`${TD} font-medium`}>
                          {e.name}
                          <span className={`block text-[10px] font-normal ${t.muted}`}>
                            {e.created_by_name ? `by ${e.created_by_name}` : ''}
                            {multi && e.branch_name ? `${e.created_by_name ? ' · ' : ''}${e.branch_name}` : ''}
                          </span>
                        </td>
                        <td className={TD}>
                          {e.supplier_name || dash}
                          {e.supplier_phone && <span className={`block text-[10px] ${t.muted}`}>{e.supplier_phone}</span>}
                        </td>
                        <td className={`${TD} ${t.muted}`}>{e.method_label ?? dash}</td>
                        <td className={TD}><Pill tone={PAY_TONE[e.payment_status] ?? 'slate'}>{e.payment_status_label}</Pill></td>
                        <td className={`${TD} text-right font-semibold ${TXT.rose}`}>{formatMoney(e.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={7}>Total — {report.rows.length} {report.rows.length === 1 ? 'expense' : 'expenses'}</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(total)}</td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}

            {/* ---- Kiosk stock purchases — supplier deliveries for the kiosk ---- */}
            <p className={`border-b border-t px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider ${GRID} ${BAND.indigo} ${TXT.indigo}`}>Kiosk stock purchases</p>
            {!report.kioskRows.length ? (
              <p className={`px-4 py-4 text-xs ${t.muted}`}>No kiosk stock bought in this period — supplier deliveries for the kiosk appear here. Widen the range to look further back.</p>
            ) : (
              <ListTable>
                <table className="sticky-col-2 w-full min-w-[52rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      <th className={`${TH} ${t.muted}`}>Date</th>
                      <th className={`${TH} ${TXT.indigo}`}>Purchase</th>
                      <th className={`${TH} ${t.muted}`}>Supplier</th>
                      <th className={`${TH} ${t.muted}`}>Items</th>
                      <th className={`${TH} ${t.muted}`}>Status</th>
                      <th className={`${TH} text-right ${TXT.indigo}`}>Paid</th>
                      <th className={`${TH} text-right ${TXT.rose}`}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.kioskRows.map((p, i) => (
                      <tr key={p.id} className={`odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04] ${p.payment_status === 'paid' ? '' : 'opacity-60'}`}>
                        <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                        <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(p.created_at)}</td>
                        <td className={`${TD} font-semibold ${TXT.indigo}`}>{p.number}</td>
                        <td className={TD}>
                          {p.supplier_name}
                          {p.supplier_phone && <span className={`block text-[10px] ${t.muted}`}>{p.supplier_phone}</span>}
                          {multi && p.branch_name ? <span className={`block text-[10px] ${t.muted}`}>{p.branch_name}</span> : null}
                        </td>
                        <td className={`${TD} text-[10px]`}>{p.lines.map((l) => `${l.item_name} ×${l.quantity}`).join(', ')}</td>
                        <td className={TD}><Pill tone={KIOSK_TONE[p.payment_status] ?? 'slate'}>{p.payment_status_label}</Pill></td>
                        <td className={`${TD} text-right font-semibold ${TXT.indigo}`}>{formatMoney(p.amount_paid)}</td>
                        <td className={`${TD} text-right font-semibold ${TXT.rose}`}>{formatMoney(p.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={6}>Total — {report.kioskRows.length} {report.kioskRows.length === 1 ? 'delivery' : 'deliveries'}{report.kioskOwed ? ` · ${formatMoney(report.kioskOwed)} owed` : ''}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.indigo}`}>{formatMoney(report.kioskPaid)}</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(report.kioskTotal)}</td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
          </SheetFrame>
        </>
      )}
    </>
  )
}
