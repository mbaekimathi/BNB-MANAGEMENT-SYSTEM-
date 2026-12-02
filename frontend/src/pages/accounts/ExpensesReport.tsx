import { Banknote, CheckCircle2, HandCoins, Hourglass, Wallet } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat, StatGroup, type Tone } from '../../components/hr/ui'
import { bnb, EXPENSE_CATEGORIES } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  BAND, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  downloadCsv, esc, fmtDT, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

const PAY_TONE: Record<string, Tone> = { paid: 'green', pending: 'amber' }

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
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange } = useReportRange(me, branch)
  // The server bounds the list by the period — the page re-filters by the same
  // window, so a picked session narrows it further.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const expenses = useApi(() => bnb.expenses({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])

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
    return {
      rows,
      cats: cats.filter((c) => c.rows),
      paid: sum(rows.filter((e) => e.payment_status === 'paid' && e.category !== 'commission').map((e) => Number(e.amount))),
      commission: sum(rows.filter((e) => e.payment_status === 'paid' && e.category === 'commission').map((e) => Number(e.amount))),
      pending: sum(rows.filter((e) => e.payment_status === 'pending').map((e) => Number(e.amount))),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses.data, fromD, toD])

  const total = sum(report.rows.map((e) => Number(e.amount)))
  const totalPaid = sum(report.cats.map((c) => c.paid))
  const totalPending = sum(report.cats.map((c) => c.pending))
  const branchName = scope ?? report.rows[0]?.branch_name ?? 'Branch'
  /** Company-wide view — ledger rows name their branch. */
  const multi = scope === 'All branches'
  const ready = Boolean(expenses.data)
  const error = expenses.error
  const loading = expenses.loading && !ready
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
    downloadCsv(`expenses-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title="Expenses report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={expenses.reload} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-4">
            <Stat t={t} i={0} icon={CheckCircle2} label="Expenses paid" value={formatMoney(report.paid)} hint="excl. commissions" />
            <Stat t={t} i={1} icon={HandCoins} label="Commissions paid" value={formatMoney(report.commission)} hint="referral payouts" />
            <Stat t={t} i={2} icon={Hourglass} label="Pending payment" value={formatMoney(report.pending)} />
            <Stat t={t} i={3} icon={Wallet} label="Expenses recorded" value={report.rows.length} hint="in the selected period" />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={Banknote}
              title="Expenses report"
              sub={`${branchName} · ${formatDate(fromD)} — ${formatDate(toD)} · spending per category and the full expense log`}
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
                    <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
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
                    <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={7}>Total — {report.rows.length} {report.rows.length === 1 ? 'expense' : 'expenses'}</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(total)}</td>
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
