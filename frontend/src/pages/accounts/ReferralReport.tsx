import { Award, Banknote, Gift, Hourglass, Search, TrendingUp, Wallet } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat, StatGroup } from '../../components/hr/ui'
import type { Employee } from '../../lib/api'
import { bnb, clientKeyOf, type Referral } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import type { WorkspaceTheme } from '../../lib/workspaces'
import {
  CellLink, GUEST_HUES, GRID, MATURITY_TONE, RangePanel, SheetBoundary, SheetFrame, SheetHead, SOFT, TD, ListTable, TH, TXT,
  clientDest, downloadCsv, esc, fmtDT, initials, referralDest, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

/** Commission still owed to the referrer — matured minus what's been paid out. */
const outstanding = (r: Referral) => Math.max(0, Number(r.matured) - Number(r.paid_out))

/** Which side of the voucher the search box looks at — 'all' covers everything. */
type SearchScope = 'all' | 'booking' | 'person'

const SEARCH_SCOPES: { value: SearchScope; label: string }[] = [
  { value: 'all', label: 'All fields' },
  { value: 'booking', label: 'Booking' },
  { value: 'person', label: 'Person' },
]

const digits = (v: string) => v.replace(/\D/g, '')

/** Fields searched per scope: booking = voucher/room/booking ref and the stay;
 *  person = everyone named on the voucher, so one search shows all their referrals. */
const haystack = (r: Referral, scope: SearchScope): string[] => {
  const person = [r.referrer_name, r.referrer_phone, r.guest_name, r.guest_phone]
  const booking = [r.voucher_code, `#${r.booking}`, r.room_name ?? '', r.guest_name, r.guest_phone, r.booking_status_label]
  if (scope === 'booking') return booking
  if (scope === 'person') return person
  return [...person, ...booking]
}

/** Text match, plus a digit-normalised phone match so 07xx finds +254 numbers. */
const matches = (r: Referral, scope: SearchScope, q: string) => {
  const needle = q.trim().toLowerCase()
  if (!needle) return true
  const fields = haystack(r, scope)
  if (fields.some((f) => f.toLowerCase().includes(needle))) return true
  const d = digits(q)
  if (d.length < 3) return false
  const local = d.replace(/^0+/, '')
  return fields.some((f) => {
    const fd = digits(f)
    return fd.includes(d) || (local.length >= 3 && fd.includes(local))
  })
}

export default function ReferralReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <ReferralReportBody {...props} />
    </SheetBoundary>
  )
}

function ReferralReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, rangeText , tillsApi } = useReportRange(me, branch)
  // The report only reads rows created inside the period — bound server-side.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const referrals = useApi(() => bnb.referrals({ limit: 500, branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const [q, setQ] = useState('')
  const [qScope, setQScope] = useState<SearchScope>('all')
  const [status, setStatus] = useState('')
  /** ?highlight=<referral id> — a deep link (e.g. from the client report) scrolls
   *  to that voucher's row and rings it. */
  const [params] = useSearchParams()
  const highlight = Number(params.get('highlight'))

  const report = useMemo(() => {
    const rows = (referrals.data ?? [])
      .filter((r) => inRange(r.created_at))
      .filter((r) => !status || r.booking_status === status)
      .filter((r) => matches(r, qScope, q))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
    return {
      rows,
      partial: rows.filter((r) => r.maturity === 'partial').length,
      matured: rows.filter((r) => r.maturity === 'matured').length,
      redeemed: rows.filter((r) => r.redeemed_at).length,
      void: rows.filter((r) => r.maturity === 'void').length,
      paid: sum(rows.map((r) => Number(r.paid))),
      billed: sum(rows.map((r) => Number(r.billed))),
      commission: sum(rows.map((r) => Number(r.commission))),
      maturedTotal: sum(rows.map((r) => Number(r.matured))),
      paidOut: sum(rows.map((r) => Number(r.paid_out))),
      balance: sum(rows.map((r) => outstanding(r))),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [referrals.data, fromD, toD, q, qScope, status])

  const filtering = Boolean(q.trim() || status)
  const inPeriod = (referrals.data ?? []).filter((r) => inRange(r.created_at)).length

  const ready = Boolean(referrals.data)
  const loading = referrals.loading && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Referral summary report,${esc(fromD)} to ${esc(toD)}`)
    lines.push('No,Voucher,Commission,Commission to be paid,Paid to referrer,Referrer balance,Referrer,Referrer phone,Referred client,Client phone,Room,Booking status,Created,Client paid,Client billed,Client balance,Maturity,Redeemed at,Redeemed by')
    report.rows.forEach((r, i) => {
      lines.push([
        i + 1, r.voucher_code, r.commission, r.matured, r.paid_out, outstanding(r).toFixed(2), r.referrer_name, r.referrer_phone, r.guest_name, r.guest_phone,
        r.room_name ?? '', r.booking_status_label, r.created_at, r.paid, r.billed,
        Math.max(0, Number(r.billed) - Number(r.paid)).toFixed(2), r.maturity_label, r.redeemed_at ?? '', r.redeemed_by_name ?? '',
      ].map(esc).join(','))
    })
    lines.push(['Total', '', report.commission.toFixed(2), report.maturedTotal.toFixed(2), report.paidOut.toFixed(2), report.balance.toFixed(2), '', '', '', '', '', '', '', report.paid.toFixed(2), report.billed.toFixed(2), Math.max(0, report.billed - report.paid).toFixed(2), '', '', ''].map(esc).join(','))
    downloadCsv(`referral-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} onRefresh={() => { referrals.reload(); tillsApi.reload() }} ready={ready} title="Referral summary report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

      {referrals.error ? (
        <Panel t={t}><ErrorNote t={t} message={referrals.error} onRetry={referrals.reload} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-6">
            <Stat t={t} i={0} icon={Gift} label="Vouchers issued" value={report.rows.length} />
            <Stat t={t} i={1} icon={Hourglass} label="Maturing" value={report.partial} hint="awaiting full payment" />
            <Stat t={t} i={2} icon={Award} label="Matured" value={report.matured} hint="paid in full — ready" />
            <Stat t={t} i={3} icon={TrendingUp} label="To be paid" value={formatMoney(report.maturedTotal)} hint={`${formatMoney(report.commission)} full value`} />
            <Stat t={t} i={4} icon={Wallet} label="Paid to referrers" value={formatMoney(report.paidOut)} hint="commission handed out" />
            <Stat t={t} i={5} icon={Banknote} label="Balance due" value={formatMoney(report.balance)} hint="matured, still owed" />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={Gift}
              title="Referral summary report"
              sub={`${scope ? `${scope} · ` : ''}${rangeText} · gift vouchers generated when a new client names a referrer`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            <div data-report-toolbar className={`flex flex-wrap items-center gap-2 border-b ${GRID} px-4 py-3 sm:px-5`}>
              <div className="relative w-full sm:w-72">
                <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search voucher, name, phone, room or booking #"
                  className={`h-9 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
                />
              </div>
              <label className="flex items-center gap-1.5">
                <span className={`text-[11px] font-medium ${t.muted}`}>Search in</span>
                <select
                  value={qScope}
                  onChange={(e) => setQScope(e.target.value as SearchScope)}
                  className={`h-9 bg-transparent px-2.5 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`}
                >
                  {SEARCH_SCOPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </label>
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
                  {report.rows.length} of {inPeriod} {inPeriod === 1 ? 'voucher' : 'vouchers'}
                </span>
              )}
            </div>
            {!report.rows.length ? (
              <div className="p-5">
                <Empty
                  t={t} icon={Gift}
                  title={filtering ? 'No referrals match your filters' : 'No referrals in this period'}
                  text={filtering ? 'Try a different name, phone or voucher — or clear the search and booking filter.' : 'Gift vouchers created in the selected dates appear here.'}
                />
              </div>
            ) : (
              <ListTable>
                <table className="sticky-col-2 w-full min-w-[68rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      <th className={`${TH} ${TXT.fuchsia}`}>Voucher</th>
                      <th className={`${TH} ${t.muted}`}>Earned by (referrer)</th>
                      <th className={`${TH} ${t.muted}`}>Referred client</th>
                      <th className={`${TH} ${t.muted}`}>Room</th>
                      <th className={`${TH} ${t.muted}`}>Created</th>
                      <th className={`${TH} text-right ${TXT.teal}`}>Client billed</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Client paid</th>
                      <th className={`${TH} text-right ${TXT.fuchsia}`}>Commission</th>
                      <th className={`${TH} text-right ${TXT.fuchsia}`}>To be paid</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Paid</th>
                      <th className={`${TH} text-right ${TXT.amber}`}>Balance</th>
                      <th className={`${TH} ${t.muted}`}>Maturity</th>
                      <th className={`${TH} ${t.muted}`}>Redeemed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r, i) => (
                      <ReferralRow key={r.id} t={t} me={me} r={r} i={i} highlight={r.id === highlight} to={referralDest(me, r.id)} />
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={6}>Total — {report.rows.length} {report.rows.length === 1 ? 'voucher' : 'vouchers'}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(report.billed)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(report.paid)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.fuchsia}`}>{formatMoney(report.commission)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.fuchsia}`}>{formatMoney(report.maturedTotal)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(report.paidOut)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.amber}`}>{formatMoney(report.balance)}</td>
                      <td className="px-2 py-2.5" colSpan={2}></td>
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

/** One voucher row — `highlight` rings the row and scrolls it into view (deep link target). */
function ReferralRow({ t, me, r, i, highlight, to }: { t: WorkspaceTheme; me: Employee; r: Referral; i: number; highlight?: boolean; to: string | null }) {
  const rowRef = useRef<HTMLTableRowElement>(null)
  useEffect(() => {
    if (highlight) rowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlight])
  return (
    <tr
      ref={rowRef}
      className={`odd:bg-slate-50/70 hover:bg-fuchsia-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04] ${
        highlight ? 'bg-fuchsia-500/[0.08] outline-2 -outline-offset-2 outline-fuchsia-400/60 dark:bg-fuchsia-400/10' : ''
      }`}
    >
      <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
      <td className={`${TD} font-mono font-semibold ${TXT.fuchsia}`}>
        <CellLink to={to} title="Open voucher">{r.voucher_code}</CellLink>
        <span className={`block font-sans text-[10px] font-normal ${t.muted}`}>Booking #{r.booking}</span>
      </td>
      <td className={TD}>
        <span className="flex items-center gap-2">
          <span className={`grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-bold ${SOFT[GUEST_HUES[i % GUEST_HUES.length]]}`}>
            {initials(r.referrer_name)}
          </span>
          <span>
            <span className="block text-xs font-medium">{r.referrer_name}</span>
            <span className={t.muted}>{r.referrer_phone}</span>
          </span>
        </span>
      </td>
      <td className={TD}>
        <CellLink
          to={clientDest(me, clientKeyOf({ name: r.guest_name, phone: r.guest_phone, email: '', id_number: '' }))}
          title="Open client portal"
          className="block font-medium"
        >
          {r.guest_name}
        </CellLink>
        <span className={t.muted}>{r.guest_phone ? `${r.guest_phone} · ` : ''}{r.booking_status_label}</span>
      </td>
      <td className={`${TD} font-medium`}>{r.room_name ?? '—'}</td>
      <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(r.created_at)}</td>
      <td className={`${TD} text-right font-medium ${TXT.teal}`}>{formatMoney(r.billed)}</td>
      <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>
        {formatMoney(r.paid)}
        {Number(r.billed) - Number(r.paid) > 0 && (
          <span className={`block text-[10px] font-normal ${t.muted}`}>bal {formatMoney(Number(r.billed) - Number(r.paid))}</span>
        )}
      </td>
      <td className={`${TD} text-right font-semibold ${TXT.fuchsia}`}>{formatMoney(r.commission)}</td>
      <td className={`${TD} text-right font-semibold ${TXT.fuchsia}`}>
        {formatMoney(r.matured)}
        <span className={`block text-[10px] font-normal ${t.muted}`}>{Number(r.days_matured)} of {r.days_total} days</span>
      </td>
      <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>{formatMoney(r.paid_out)}</td>
      <td className={`${TD} text-right font-semibold ${TXT.amber}`}>{formatMoney(outstanding(r))}</td>
      <td className={TD}><Pill tone={MATURITY_TONE[r.maturity] ?? 'slate'}>{r.maturity_label}</Pill></td>
      <td className={`${TD} whitespace-nowrap`}>
        {r.redeemed_at ? (
          <>
            <span className={`block font-medium ${TXT.emerald}`}>{fmtDT(r.redeemed_at)}</span>
            <span className={t.muted}>{r.redeemed_by_name ?? ''}</span>
          </>
        ) : <span className="text-slate-300 dark:text-slate-600">—</span>}
      </td>
    </tr>
  )
}
