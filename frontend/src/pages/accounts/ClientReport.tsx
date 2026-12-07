import { BedDouble, Search, TrendingUp, Users, Wallet } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup } from '../../components/hr/ui'
import { bnb, checkoutRelease, clientKey, type Booking } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  CellLink, CorrectionsPanel, GUEST_HUES, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, SOFT, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, downloadCsv, esc, fileTime, fmtD, initials, referralDest, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

const digits = (v: string) => v.replace(/\D/g, '')

/** Text match, plus a digit-normalised phone match so 07xx finds +254 numbers. */
const matches = (r: { search: string[] }, q: string) => {
  const needle = q.trim().toLowerCase()
  if (!needle) return true
  if (r.search.some((f) => f.toLowerCase().includes(needle))) return true
  const d = digits(q)
  if (d.length < 3) return false
  const local = d.replace(/^0+/, '')
  return r.search.some((f) => {
    const fd = digits(f)
    return fd.includes(d) || (local.length >= 3 && fd.includes(local))
  })
}

export default function ClientReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <ClientReportBody {...props} />
    </SheetBoundary>
  )
}

function ClientReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch }), [branch])
  const referrals = useApi(() => bnb.referrals({ limit: 500, branch }), [branch])
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, overlaps, rangeText , tillsApi } = useReportRange(me, branch)
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  /** Period-touched and live stays ride along — money filed in the window on
   *  an older stay still counts, and a long-occupied stay can't fall past the
   *  latest-500 cap. */
  const touched = useApi(() => bnb.bookings({ limit: 500, branch, activity_from: fromISO, activity_to: toISO }), [branch, fromISO, toISO])
  const activeStays = useApi(() => bnb.bookings({ active: '1', limit: 500, branch }), [branch])
  const corrections = useApi(() => bnb.paymentCorrections({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')

  const report = useMemo(() => {
    const all = [...new Map([...(bookings.data ?? []), ...(touched.data ?? []), ...(activeStays.data ?? [])].map((b) => [b.id, b])).values()]
    const live = all.filter((b) => b.status !== 'cancelled')
    /** Bookings counted — a booking-status pick narrows the whole summary to it. */
    const pool = status ? all.filter((b) => b.status === status) : live
    const refs = referrals.data ?? []
    /** Gift vouchers a client earned as the referrer — matched by phone, then name. */
    const earnedBy = (c: { name: string; phone: string }) => {
      const ph = digits(c.phone)
      return refs.filter((r) =>
        (ph && digits(r.referrer_phone) === ph) || r.referrer_name.trim().toLowerCase() === c.name.trim().toLowerCase())
    }
    const groups = new Map<string, { name: string; phone: string; email: string; bookings: Booking[] }>()
    for (const b of pool) {
      const key = clientKey(b)
      const g = groups.get(key) ?? { name: b.guest_name, phone: b.guest_phone, email: b.guest_email, bookings: [] }
      g.bookings.push(b)
      groups.set(key, g)
    }
    const rows = [...groups.entries()]
      .map(([key, c]) => {
        const stays = c.bookings.filter((b) => overlaps(b.start, b.end))
        const creditV = c.bookings.flatMap((b) => (b.vouchers ?? []).filter((v) => inRange(v.created_at)))
        const packs = c.bookings.flatMap((b) => (b.packages ?? []).filter((p) => inRange(p.created_at)))
        const earned = earnedBy(c)
        const paid = sum(stays.map((b) => Number(b.deposit ?? 0))) +
          sum(c.bookings.flatMap((b) => (b.payments ?? []).filter((p) => !p.voided_at && inRange(fileTime(p))).map((p) => Number(p.amount))))
        const billed = sum(stays.map((b) => Number(b.bill)))
        /** Referrals attached to this client's stays — who sent them. */
        const referredBy = stays.map((b) => b.referral).filter((r): r is NonNullable<typeof r> => r != null)
        return {
          key,
          name: c.name,
          phone: c.phone,
          email: c.email,
          stays: stays.length,
          nights: sum(stays.map((b) => b.nights)),
          /** Each stay's agreed nightly rate in the period — deduped. */
          rates: [...new Set(stays.map((b) => Number(b.nightly)))],
          billed,
          paid,
          /** Paid ahead of the nights slept — money held for the client. */
          advance: sum(stays.map((b) => checkoutRelease(b, +to))),
          /** Advance utilised — earlier money earned by this period's nights;
           *  not a new sale, it already counted when it moved. */
          used: sum(stays.map((b) => advanceUsed(b, from, to))),
          /** Still owed on the bill — credit extended to the client. */
          credit: sum(stays.map((b) => Number(b.due))),
          referredBy,
          earned,
          creditV,
          packs,
          search: [
            c.name, c.phone, c.email,
            ...referredBy.flatMap((v) => [v.voucher_code, v.referrer_name, v.referrer_phone, v.guest_name]),
            ...earned.flatMap((v) => [v.voucher_code, v.guest_name, v.guest_phone, v.referrer_name]),
            ...stays.flatMap((b) => [b.room_name ?? '', `#${b.id}`, b.tax_reference, b.status_label]),
            ...creditV.map((v) => v.code),
            ...packs.map((p) => p.name),
          ],
        }
      })
      .filter((r) => matches(r, q))
      .sort((a, b) => b.billed - a.billed)
    return {
      rows,
      /** Clients with live bookings — the base the filters narrow down. */
      inPeriod: new Set(live.map(clientKey)).size,
      billed: sum(rows.map((r) => r.billed)),
      paid: sum(rows.map((r) => r.paid)),
      advance: sum(rows.map((r) => r.advance)),
      used: sum(rows.map((r) => r.used)),
      credit: sum(rows.map((r) => r.credit)),
      vouchers: sum(rows.map((r) => r.earned.length + r.creditV.length)),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, touched.data, activeStays.data, referrals.data, fromD, toD, fromISO, toISO, q, status])

  const filtering = Boolean(q.trim() || status)

  const ready = Boolean(bookings.data && touched.data && activeStays.data && referrals.data)
  const error = bookings.error || touched.error || activeStays.error || referrals.error
  const loading = (bookings.loading || touched.loading || activeStays.loading || referrals.loading) && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Client summary report,${esc(fromD)} to ${esc(toD)}`)
    lines.push('No,Client,Phone,Email,Stays,Nights,Rate,Billed,Paid,Advance,Advance used,Credit,Referrals,Credit vouchers,Extra packages')
    report.rows.forEach((r, i) => {
      lines.push([
        i + 1, r.name, r.phone, r.email, r.stays, r.nights, r.rates.map((n) => n.toFixed(2)).join(', '), r.billed.toFixed(2), r.paid.toFixed(2),
        r.advance.toFixed(2), r.used.toFixed(2), r.credit.toFixed(2),
        [
          ...r.referredBy.map((v) => v.referrer_name),
          ...r.earned.map((v) => v.guest_name),
        ].join(' '),
        r.creditV.map((v) => `${v.code} (${v.amount})`).join(' '),
        r.packs.map((p) => `${p.name} (${p.amount})`).join(' '),
      ].map(esc).join(','))
    })
    lines.push(['Total', '', '', '', report.rows.reduce((s, r) => s + r.stays, 0), report.rows.reduce((s, r) => s + r.nights, 0), '',
      report.billed.toFixed(2), report.paid.toFixed(2), report.advance.toFixed(2), report.used.toFixed(2), report.credit.toFixed(2), '', '', ''].map(esc).join(','))
    downloadCsv(`client-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} onRefresh={() => { bookings.reload(); touched.reload(); activeStays.reload(); referrals.reload(); corrections.reload(); tillsApi.reload() }} ready={ready} title="Client summary report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { bookings.reload(); touched.reload(); activeStays.reload(); referrals.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-4">
            <Stat t={t} i={0} icon={Users} label="Clients" value={report.rows.length} hint="with bookings in period" />
            <Stat t={t} i={1} icon={BedDouble} label="Stays" value={report.rows.reduce((s, r) => s + r.stays, 0)} hint={`${report.rows.reduce((s, r) => s + r.nights, 0)} nights`} />
            <Stat t={t} i={2} icon={TrendingUp} label="Billed" value={formatMoney(report.billed)} />
            <Stat t={t} i={3} icon={Wallet} label="Collected" value={formatMoney(report.paid)} hint={`${formatMoney(report.advance)} held · ${formatMoney(report.credit)} owed`} />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={Users}
              title="Client summary report"
              sub={`${scope ? `${scope} · ` : ''}${rangeText}`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            <div data-report-toolbar className={`flex flex-wrap items-center gap-2 border-b ${GRID} px-4 py-3 sm:px-5`}>
              <div className="relative w-full sm:w-72">
                <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search client, phone, voucher, room or package"
                  className={`h-9 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
                />
              </div>
              <label className="flex items-center gap-1.5">
                <span className={`text-[11px] font-medium ${t.muted}`}>Booking</span>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className={`h-9 bg-transparent px-2.5 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`}
                >
                  <option value="">All bookings</option>
                  <option value="reserved">Reserved</option>
                  <option value="occupied">Occupied</option>
                  <option value="completed">Completed</option>
                  <option value="credit">On credit</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </label>
              {filtering && (
                <span className={`ml-auto text-[11px] font-medium ${t.muted}`}>
                  {report.rows.length} of {report.inPeriod} {report.inPeriod === 1 ? 'client' : 'clients'}
                </span>
              )}
            </div>
            {!report.rows.length ? (
              <div className="p-5">
                <Empty
                  t={t} icon={Users}
                  title={filtering ? 'No clients match your filters' : 'No clients in this period'}
                  text={filtering ? 'Try a different name, phone or voucher — or clear the search and booking filter.' : 'Clients with bookings overlapping the selected dates appear here.'}
                />
              </div>
            ) : (
              <ListTable>
                <table className="sticky-col-2 w-full min-w-[62rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      <th className={`${TH} ${t.muted}`}>Client</th>
                      <th className={`${TH} text-right ${t.muted}`}>Stays</th>
                      <th className={`${TH} text-right ${t.muted}`}>Nights</th>
                      <th className={`${TH} text-right ${TXT.slate}`}>Rate</th>
                      <th className={`${TH} text-right ${TXT.teal}`}>Billed</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Collected</th>
                      <th className={`${TH} text-right ${TXT.rose}`}>Credit</th>
                      <th className={`${TH} text-right ${TXT.violet}`}>Advance</th>
                      <th className={`${TH} text-right ${TXT.green}`}>Adv. used</th>
                      <th className={`${TH} ${TXT.fuchsia}`}>Referral</th>
                      <th className={`${TH} ${TXT.amber}`}>Extras</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r, i) => {
                      const [rowBg, edge] = clientTint(r)
                      return (
                      <tr key={r.key} className={`align-top ${rowBg}`}>
                        <td className={`${TD} text-center font-semibold ${t.muted} ${edge}`}>{i + 1}</td>
                        <td className={TD}>
                          <span className="flex items-center gap-2">
                            <span className={`grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-bold ${SOFT[GUEST_HUES[i % GUEST_HUES.length]]}`}>
                              {initials(r.name)}
                            </span>
                            <span>
                              <CellLink to={clientDest(me, r.key)} title="Open client portal" className="block text-xs font-medium">{r.name}</CellLink>
                              <span className={t.muted}>{r.phone || r.email || '—'}</span>
                            </span>
                          </span>
                        </td>
                        <td className={`${TD} text-right`}>{r.stays}</td>
                        <td className={`${TD} text-right`}>{r.nights}</td>
                        <td className={`${TD} text-right`}>
                          {r.rates.length
                            ? r.rates.map((n) => <span key={n} className={`block font-semibold ${TXT.slate}`}>{formatMoney(n)}</span>)
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={`${TD} text-right font-semibold ${TXT.teal}`}>{formatMoney(r.billed)}</td>
                        <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>{formatMoney(r.paid)}</td>
                        <td className={`${TD} text-right`}>
                          {r.credit
                            ? <span className={`font-semibold ${TXT.rose}`}>{formatMoney(r.credit)}</span>
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={`${TD} text-right`}>
                          {r.advance
                            ? <span className={`font-semibold ${TXT.violet}`}>{formatMoney(r.advance)}</span>
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={`${TD} text-right`}>
                          {r.used
                            ? <span className={`font-semibold ${TXT.green}`}>{formatMoney(r.used)}</span>
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={TD}>
                          {r.referredBy.length || r.earned.length ? (
                            <>
                              {r.referredBy.map((v) => (
                                <CellLink
                                  key={`by${v.id}`} to={referralDest(me, v.id)}
                                  title={`Open ${v.referrer_name}'s voucher ${v.voucher_code}`}
                                  className={`block whitespace-nowrap font-medium ${TXT.fuchsia}`}
                                >
                                  {v.referrer_name}
                                </CellLink>
                              ))}
                              {r.earned.map((v) => (
                                <CellLink
                                  key={v.id} to={referralDest(me, v.id)}
                                  title={`Open ${v.guest_name}'s voucher ${v.voucher_code}`}
                                  className={`block whitespace-nowrap font-medium ${TXT.fuchsia}`}
                                >
                                  {v.guest_name}
                                </CellLink>
                              ))}
                            </>
                          ) : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={TD}>
                          {r.packs.length || r.creditV.length ? (
                            <>
                              {r.packs.map((p) => (
                                <span key={p.id} className="block whitespace-nowrap">
                                  <span className={`font-medium ${TXT.amber}`}>{p.name}</span>
                                  <span className={t.muted}> {formatMoney(p.amount)} · {fmtD(p.created_at)}</span>
                                </span>
                              ))}
                              {r.creditV.map((v) => (
                                <span key={v.id} className="block whitespace-nowrap">
                                  <span className={`font-mono font-semibold ${TXT.teal}`}>{v.code}</span>
                                  <span className={t.muted}> {formatMoney(v.amount)}{v.redeemed_at ? ' · used' : ''}</span>
                                </span>
                              ))}
                            </>
                          ) : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                      </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2}>Total — {report.rows.length} {report.rows.length === 1 ? 'client' : 'clients'}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.rows.reduce((s, r) => s + r.stays, 0)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.rows.reduce((s, r) => s + r.nights, 0)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5`}></td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(report.billed)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(report.paid)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(report.credit)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(report.advance)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.green}`}>{formatMoney(report.used)}</td>
                      <td className="px-2 py-2.5" colSpan={2}></td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
            {!!report.rows.length && (
              <p className={`flex items-center gap-3 border-t ${GRID} px-4 py-2.5 text-[11px]`}>
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-rose-300 dark:bg-rose-500/50" /><span className={t.muted}>balance due — credit owed</span></span>
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-300 dark:bg-emerald-500/50" /><span className={t.muted}>excess — advance held for the client</span></span>
              </p>
            )}
            <CorrectionsPanel t={t} me={me} rows={corrections.data ?? []} multi={scope === 'All branches'} />
          </SheetFrame>
        </>
      )}
    </>
  )
}

/** Row tinting — a client still owing on their stays paints the whole line
 *  red; one the house holds excess money for (advance) paints it green;
 *  settled clients keep the plain stripe. The tr also carries .row-rose /
 *  .row-emerald so index.css can give the pinned Client cell a matching
 *  solid tint — scrolled columns mustn't bleed through it. Returns
 *  [row, index-cell] classes — the index cell gets a coloured edge bar so
 *  the mark reads at a glance. */
const clientTint = (r: { credit: number; advance: number }): readonly [string, string] =>
  r.credit > 0
    ? ['row-rose bg-rose-100/70 hover:bg-rose-200/70 dark:bg-rose-500/20 dark:hover:bg-rose-500/30', 'border-l-4 border-l-rose-500 dark:border-l-rose-400']
    : r.advance > 0
      ? ['row-emerald bg-emerald-100/70 hover:bg-emerald-200/70 dark:bg-emerald-500/20 dark:hover:bg-emerald-500/30', 'border-l-4 border-l-emerald-500 dark:border-l-emerald-400']
      : ['odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]', '']
