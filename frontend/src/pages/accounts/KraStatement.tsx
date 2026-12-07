import { BookOpen, HandCoins, Receipt, Users } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup } from '../../components/hr/ui'
import { bnb, clientKey, type Booking } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  CellLink, GUEST_HUES, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, SOFT, TD, ListTable, TH, TXT,
  clientDest, downloadCsv, esc, fmtDT, initials, roomDest, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

/** One registered KRA reference — a booking carrying the tax invoice /
 *  reference code recorded at the desk. */
interface Row {
  key: number
  booking: number
  /** Client key — links the guest cell to their portal. */
  ckey: string
  when: string
  guest: string
  phone: string
  room: string
  /** Room id — links the room cell to its live page. */
  roomId: number | null
  reference: string
  statusLabel: string
  billed: number
  tax: number
  paid: number
}

/** One client's KRA rollup — every booking they registered a tax reference
 *  on, merged into a single line. */
interface ClientRow {
  key: string
  name: string
  phone: string
  bookings: number
  refs: string
  billed: number
}

export default function KraStatement(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <KraStatementBody {...props} />
    </SheetBoundary>
  )
}

function rowsOf(bookings: Booking[], inRange: (iso: string) => boolean): Row[] {
  return bookings
    .filter((b) => b.tax_reference.trim() && inRange(b.created_at))
    .map((b) => ({
      key: b.id,
      booking: b.id,
      ckey: clientKey(b),
      when: b.created_at,
      guest: b.guest_name,
      phone: b.guest_phone,
      room: b.room_name ?? 'Not allocated',
      roomId: b.room,
      reference: b.tax_reference.trim(),
      statusLabel: b.status_label,
      billed: Number(b.bill),
      tax: Number(b.tax),
      paid: Number(b.paid),
    }))
    .sort((a, z) => z.when.localeCompare(a.when))
}

function KraStatementBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, rangeText , tillsApi } = useReportRange(me, branch)
  // Rows are bookings registered inside the period — bound server-side.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch, created_from: fromISO, created_to: toISO }), [branch, fromISO, toISO])

  const report = useMemo(() => {
    const all = bookings.data ?? []
    const rows = rowsOf(all, inRange)
    /** Rollup per client — several referenced bookings roll into one line
     *  holding every KRA reference they registered. */
    const byId = new Map(all.map((b) => [b.id, b]))
    const byClient = new Map<string, { name: string; phone: string; bookings: number; refs: Set<string>; billed: number }>()
    for (const r of rows) {
      const b = byId.get(r.booking)
      if (!b) continue
      const key = clientKey(b)
      const c = byClient.get(key) ?? { name: r.guest, phone: r.phone, bookings: 0, refs: new Set(), billed: 0 }
      c.bookings += 1
      c.refs.add(r.reference)
      c.billed += r.billed
      byClient.set(key, c)
    }
    const clients: ClientRow[] = [...byClient.entries()]
      .map(([key, c]) => ({ key, ...c, refs: [...c.refs].join(', ') }))
      .sort((a, z) => z.billed - a.billed)
    return {
      rows,
      clients,
      billed: sum(rows.map((r) => r.billed)),
      tax: sum(rows.map((r) => r.tax)),
      paid: sum(rows.map((r) => r.paid)),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, fromD, toD])

  const ready = Boolean(bookings.data)
  const error = bookings.error
  const loading = bookings.loading && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`KRA statement,${esc(fromD)} to ${esc(toD)}`)
    lines.push('CLIENTS WITH KRA REFERENCES')
    lines.push('No,Client,Phone,Bookings,KRA references,Billed')
    report.clients.forEach((c, i) =>
      lines.push([i + 1, c.name, c.phone, c.bookings, c.refs, c.billed.toFixed(2)].map(esc).join(',')))
    lines.push(['Total', '', '', report.rows.length, '', report.billed.toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push('KRA REFERENCES LOG')
    lines.push('No,Registered,Client,Phone,Room,Booking,KRA reference,Billed,VAT 16%,Paid,Booking status')
    report.rows.forEach((r, i) =>
      lines.push([i + 1, r.when, r.guest, r.phone, r.room, r.booking, r.reference, r.billed.toFixed(2), r.tax.toFixed(2), r.paid.toFixed(2), r.statusLabel].map(esc).join(',')))
    lines.push(['Total', '', '', '', '', '', '', report.billed.toFixed(2), report.tax.toFixed(2), report.paid.toFixed(2), ''].map(esc).join(','))
    downloadCsv(`kra-statement-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} onRefresh={() => { bookings.reload(); tillsApi.reload() }} ready={ready} title="KRA statement" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={bookings.reload} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-4">
            <Stat t={t} i={0} icon={Users} label="Clients" value={report.clients.length} hint="with a KRA reference" />
            <Stat t={t} i={1} icon={BookOpen} label="Bookings" value={report.rows.length} hint="carrying a reference" />
            <Stat t={t} i={2} icon={Receipt} label="References" value={new Set(report.rows.map((r) => r.reference)).size} hint="distinct tax references" />
            <Stat t={t} i={3} icon={HandCoins} label="Billed" value={formatMoney(report.billed)} hint={`${formatMoney(report.tax)} VAT · ${formatMoney(report.paid)} settled`} />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={Receipt}
              title="KRA statement"
              sub={`${scope ? `${scope} · ` : ''}${rangeText} · clients registered with KRA tax reference details`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            {!report.rows.length ? (
              <div className="p-5"><Empty t={t} icon={Receipt} title="No KRA references in this period" text="Bookings registered with a tax reference appear here — the reference is recorded at the desk during registration." /></div>
            ) : (
              <>
                {/* Clients with KRA references — every reference they registered */}
                <ListTable>
                  <table className="sticky-col-2 w-full min-w-[40rem] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                        <th className={`${TH} ${t.muted}`}>Client</th>
                        <th className={`${TH} text-right ${t.muted}`}>Bookings</th>
                        <th className={`${TH} ${t.muted}`}>KRA references</th>
                        <th className={`${TH} text-right ${TXT.teal}`}>Billed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.clients.map((c, i) => (
                        <tr key={c.key} className="odd:bg-slate-50/70 dark:odd:bg-white/[0.02]">
                          <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                          <td className={TD}>
                            <span className="flex items-center gap-2">
                              <span className={`grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-bold ${SOFT[GUEST_HUES[i % GUEST_HUES.length]]}`}>
                                {initials(c.name)}
                              </span>
                              <span>
                                <CellLink to={clientDest(me, c.key)} title="Open client portal" className="block text-xs font-medium">{c.name}</CellLink>
                                <span className={t.muted}>{c.phone || '—'}</span>
                              </span>
                            </span>
                          </td>
                          <td className={`${TD} text-right`}>{c.bookings}</td>
                          <td className={`${TD} font-mono`}>{c.refs}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.teal}`}>{formatMoney(c.billed)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                        <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2}>Total — {report.clients.length} {report.clients.length === 1 ? 'client' : 'clients'}</td>
                        <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.rows.length}</td>
                        <td className={`border-r ${GRID} px-2 py-2.5`} />
                        <td className={`px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(report.billed)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </ListTable>

                {/* KRA references log — each booking carrying a tax reference */}
                <p className={`border-t ${GRID} ${TXT.teal} bg-teal-500/10 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>KRA references log</p>
                <ListTable>
                  <table className="sticky-col-3 w-full min-w-[56rem] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                        <th className={`${TH} ${t.muted}`}>Registered</th>
                        <th className={`${TH} ${t.muted}`}>Client</th>
                        <th className={`${TH} ${t.muted}`}>Room</th>
                        <th className={`${TH} ${t.muted}`}>Booking</th>
                        <th className={`${TH} ${t.muted}`}>KRA reference</th>
                        <th className={`${TH} text-right ${TXT.teal}`}>Billed</th>
                        <th className={`${TH} text-right ${TXT.amber}`}>VAT 16%</th>
                        <th className={`${TH} text-right ${TXT.emerald}`}>Paid</th>
                        <th className={`${TH} ${t.muted}`}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.rows.map((r, i) => (
                        <tr key={r.key} className="odd:bg-slate-50/70 dark:odd:bg-white/[0.02]">
                          <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                          <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(r.when)}</td>
                          <td className={`${TD} text-xs font-semibold`}>
                            <CellLink to={clientDest(me, r.ckey)} title="Open client portal">{r.guest}</CellLink>
                          </td>
                          <td className={`${TD} font-medium`}>
                            <CellLink to={roomDest(me, r.roomId)} title="Open room">{r.room}</CellLink>
                          </td>
                          <td className={`${TD} font-mono ${t.muted}`}>#{r.booking}</td>
                          <td className={`${TD} font-mono`}>{r.reference}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.teal}`}>{formatMoney(r.billed)}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.amber}`}>{formatMoney(r.tax)}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>{formatMoney(r.paid)}</td>
                          <td className={`${TD} ${t.muted}`}>{r.statusLabel}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ListTable>
              </>
            )}
          </SheetFrame>
        </>
      )}
    </>
  )
}
