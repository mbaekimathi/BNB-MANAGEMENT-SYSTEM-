import { BedDouble, CreditCard, HandCoins, LogOut, Users } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup } from '../../components/hr/ui'
import { bnb, clientKey, type Booking } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  BAND, CellLink, GUEST_HUES, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, SOFT, TD, ListTable, TH, TXT,
  clientDest, downloadCsv, esc, fmtDT, initials, roomDest, sum, useReportRange, type Hue,
} from './reportTools'
import type { AccountPageProps } from './types'

/** One credit check-out — a stay the guest left while still owing. The booking
 *  sits on `credit` until a later payment settles it back to `completed`. */
interface Row {
  key: number
  booking: number
  /** Client key — links the guest cell to their portal. */
  ckey: string
  /** The stay's check-out date — the range filter keys on it. */
  when: string
  guest: string
  phone: string
  room: string
  /** Room id — links the room cell to its live page. */
  roomId: number | null
  kind: string
  billed: number
  paid: number
  balance: number
}

/** One client's outstanding balance rolled up across their bookings — the
 *  'in session' flag marks anyone with a stay in progress right now. */
interface ClientDue {
  key: string
  name: string
  phone: string
  stays: number
  rooms: string
  status: string
  inSession: boolean
  billed: number
  paid: number
  balance: number
}

export default function CreditReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <CreditReportBody {...props} />
    </SheetBoundary>
  )
}

function rowsOf(bookings: Booking[], inRange: (iso: string) => boolean): Row[] {
  return bookings
    .filter((b) => Number(b.due) > 0 && inRange(b.end))
    .map((b) => ({
      key: b.id,
      booking: b.id,
      ckey: clientKey(b),
      when: b.end,
      guest: b.guest_name,
      phone: b.guest_phone,
      room: b.room_name ?? 'Not allocated',
      roomId: b.room,
      kind: b.kind_label,
      billed: Number(b.bill),
      paid: Number(b.paid),
      balance: Number(b.due),
    }))
    .sort((a, z) => z.when.localeCompare(a.when))
}

function CreditReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  // Every booking — live debt isn't all `credit` yet: a guest still in their
  // room can owe just as much as one who already left on credit.
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch }), [branch])
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, rangeText , tillsApi } = useReportRange(me, branch)
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  /** Period-touched and live stays ride along — a debtor whose stay predates
   *  the latest-500 cap still lists, and a long-occupied stay can't drop out. */
  const touched = useApi(() => bnb.bookings({ limit: 500, branch, activity_from: fromISO, activity_to: toISO }), [branch, fromISO, toISO])
  const activeStays = useApi(() => bnb.bookings({ active: '1', limit: 500, branch }), [branch])

  const report = useMemo(() => {
    const all = [...new Map([...(bookings.data ?? []), ...(touched.data ?? []), ...(activeStays.data ?? [])].map((b) => [b.id, b])).values()]
    /** Credit check-outs in the period — a settled debt (back to `completed`)
     *  drops straight off the list. */
    const rows = rowsOf(all.filter((b) => b.status === 'credit'), inRange)
    /** Live debtors — every booking still owing money right now, whatever its
     *  status. A cancelled stay's bill is notional, so it's excluded. Rollup
     *  per client — several owing stays roll into one line of debt. */
    const byClient = new Map<string, { name: string; phone: string; stays: number; rooms: Set<string>; status: Set<string>; inSession: boolean; billed: number; paid: number; balance: number }>()
    for (const b of all) {
      // Owed on the bill — what's billed past what's settled.
      const balance = Number(b.due)
      if (b.status === 'cancelled' || balance <= 0) continue
      const key = clientKey(b)
      const c = byClient.get(key) ?? { name: b.guest_name, phone: b.guest_phone, stays: 0, rooms: new Set(), status: new Set(), inSession: false, billed: 0, paid: 0, balance: 0 }
      c.stays += 1
      if (b.room_name) c.rooms.add(b.room_name)
      c.status.add(b.status_label)
      c.inSession ||= b.status === 'occupied'
      c.billed += Number(b.bill)
      c.paid += Number(b.paid)
      c.balance += balance
      byClient.set(key, c)
    }
    const clients: ClientDue[] = [...byClient.entries()]
      .map(([key, c]) => ({ key, ...c, rooms: [...c.rooms].join(', '), status: [...c.status].join(', ') }))
      .sort((a, z) => z.balance - a.balance)
    return {
      rows,
      clients,
      inHouse: clients.filter((c) => c.inSession),
      away: clients.filter((c) => !c.inSession),
      billed: sum(clients.map((c) => c.billed)),
      paid: sum(clients.map((c) => c.paid)),
      outstanding: sum(clients.map((c) => c.balance)),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, touched.data, activeStays.data, fromD, toD, fromISO, toISO])

  const ready = Boolean(bookings.data && touched.data && activeStays.data)
  const error = bookings.error || touched.error || activeStays.error
  const loading = (bookings.loading || touched.loading || activeStays.loading) && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Credit payments report,${esc(fromD)} to ${esc(toD)}`)
    lines.push('BALANCES OUTSTANDING PER CLIENT')
    lines.push('No,Client,Phone,Session,Bookings,Rooms,Booking status,Billed,Paid,Balance due')
    report.clients.forEach((c, i) =>
      lines.push([i + 1, c.name, c.phone, c.inSession ? 'In session' : 'Not in session', c.stays, c.rooms, c.status, c.billed.toFixed(2), c.paid.toFixed(2), c.balance.toFixed(2)].map(esc).join(',')))
    lines.push(['Total', '', '', '', report.clients.reduce((s, c) => s + c.stays, 0), '', '', report.billed.toFixed(2), report.paid.toFixed(2), report.outstanding.toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push('CREDIT CHECK-OUTS LOG')
    lines.push('No,Checked out,Client,Phone,Room,Type,Billed,Paid,Balance due')
    report.rows.forEach((r, i) =>
      lines.push([i + 1, r.when, r.guest, r.phone, r.room, r.kind, r.billed.toFixed(2), r.paid.toFixed(2), r.balance.toFixed(2)].map(esc).join(',')))
    downloadCsv(`credit-payments-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} onRefresh={() => { bookings.reload(); touched.reload(); activeStays.reload(); tillsApi.reload() }} ready={ready} title="Credit payments report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={bookings.reload} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-4">
            <Stat t={t} i={0} icon={Users} label="Clients owing" value={report.clients.length} hint={`${report.away.length} not in session`} />
            <Stat t={t} i={1} icon={BedDouble} label="In session" value={report.inHouse.length} hint="guests in their rooms now" />
            <Stat t={t} i={2} icon={LogOut} label="Credit check-outs" value={report.rows.length} hint="in the selected period" />
            <Stat t={t} i={3} icon={HandCoins} label="Outstanding" value={formatMoney(report.outstanding)} hint={`${formatMoney(report.billed)} billed · ${formatMoney(report.paid)} paid`} />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={CreditCard}
              title="Credit payments report"
              sub={`${scope ? `${scope} · ` : ''}${rangeText} · live balances per client, credit check-outs in the period`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            <>
              {/* Balances outstanding per client — live debt, split by whether
                  the guest is in their room right now. */}
              <p className={`border-t ${GRID} ${TXT.rose} bg-rose-500/10 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>Balances outstanding per client</p>
              {!report.clients.length ? (
                <div className="p-5"><Empty t={t} icon={CreditCard} title="No outstanding balances" text="Every client is settled — nobody owes right now. Guests owing appear here whether they're in their room or already checked out on credit." /></div>
              ) : (
                ([
                  { id: 'in', label: 'In session — guests in their rooms now', rows: report.inHouse, hue: 'sky' as Hue },
                  { id: 'out', label: 'Not in session — checked out or yet to arrive', rows: report.away, hue: 'rose' as Hue },
                ]).map((g) => !g.rows.length ? null : (
                  <div key={g.id}>
                    <p className={`border-t ${GRID} ${TXT[g.hue]} ${BAND[g.hue]} px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>
                      {g.label} · {g.rows.length} · {formatMoney(sum(g.rows.map((c) => c.balance)))}
                    </p>
                    <ListTable>
                      <table className="sticky-col-2 w-full min-w-[48rem] border-collapse text-left text-[11px]">
                        <thead>
                          <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                            <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                            <th className={`${TH} ${t.muted}`}>Client</th>
                            <th className={`${TH} text-right ${t.muted}`}>Bookings</th>
                            <th className={`${TH} ${t.muted}`}>Room</th>
                            <th className={`${TH} ${t.muted}`}>Status</th>
                            <th className={`${TH} text-right ${TXT.teal}`}>Billed</th>
                            <th className={`${TH} text-right ${TXT.emerald}`}>Paid</th>
                            <th className={`${TH} text-right ${TXT.rose}`}>Balance due</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.rows.map((c, i) => (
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
                              <td className={`${TD} text-right`}>{c.stays}</td>
                              <td className={`${TD} font-medium`}>{c.rooms || '—'}</td>
                              <td className={`${TD} ${t.muted}`}>{c.status}</td>
                              <td className={`${TD} text-right font-semibold ${TXT.teal}`}>{formatMoney(c.billed)}</td>
                              <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>{formatMoney(c.paid)}</td>
                              <td className={`${TD} text-right font-semibold ${TXT.rose}`}>{formatMoney(c.balance)}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                            <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2}>Total — {g.rows.length} {g.rows.length === 1 ? 'client' : 'clients'}</td>
                            <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{sum(g.rows.map((c) => c.stays))}</td>
                            <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2} />
                            <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(sum(g.rows.map((c) => c.billed)))}</td>
                            <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(sum(g.rows.map((c) => c.paid)))}</td>
                            <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(sum(g.rows.map((c) => c.balance)))}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </ListTable>
                  </div>
                ))
              )}

              {/* Credit check-outs log — each booking the guest left unpaid,
                  scoped to the selected period by the stay's checkout date. */}
              <p className={`border-t ${GRID} ${TXT.rose} bg-rose-500/10 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>Credit check-outs log</p>
              {!report.rows.length ? (
                <p className={`px-4 py-4 text-xs ${t.muted}`}>No credit check-outs in this period — guests who left with a balance still due appear here. Widen the range to look further back.</p>
              ) : (
                <ListTable>
                  <table className="sticky-col-3 w-full min-w-[56rem] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                        <th className={`${TH} ${t.muted}`}>Checked out</th>
                        <th className={`${TH} ${t.muted}`}>Client</th>
                        <th className={`${TH} ${t.muted}`}>Phone</th>
                        <th className={`${TH} ${t.muted}`}>Room</th>
                        <th className={`${TH} ${t.muted}`}>Type</th>
                        <th className={`${TH} text-right ${TXT.teal}`}>Billed</th>
                        <th className={`${TH} text-right ${TXT.emerald}`}>Paid</th>
                        <th className={`${TH} text-right ${TXT.rose}`}>Balance due</th>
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
                          <td className={`${TD} ${t.muted}`}>{r.phone || '—'}</td>
                          <td className={`${TD} font-medium`}>
                            <CellLink to={roomDest(me, r.roomId)} title="Open room">{r.room}</CellLink>
                          </td>
                          <td className={`${TD} ${t.muted}`}>{r.kind}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.teal}`}>{formatMoney(r.billed)}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>{formatMoney(r.paid)}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.rose}`}>{formatMoney(r.balance)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ListTable>
              )}
            </>
          </SheetFrame>
        </>
      )}
    </>
  )
}
