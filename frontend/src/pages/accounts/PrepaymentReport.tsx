import { AlertTriangle, CalendarCheck, HandCoins, ReceiptText, Undo2, Wallet } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup } from '../../components/hr/ui'
import { bnb, checkoutRelease, clientKey, methodOn, type Booking } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  BAND, CH_HUE, CellLink, CorrectionsPanel, GRID, GUEST_HUES, RangePanel, SOFT, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  clientDest, downloadCsv, esc, fileTime, fmtDT, initials, roomDest, sum, useReportRange, type Hue,
} from './reportTools'
import type { AccountPageProps } from './types'

/** One advance-payment row — a real payment flagged `prepayment` on a still-reserved
 *  booking, or a legacy `deposit` amount recorded the old way (no payment row). */
interface Row {
  key: string
  booking: number
  /** Client key — links the guest cell to their portal. */
  ckey: string
  when: string
  guest: string
  payer: string
  room: string
  /** Room id — links the room cell to its live page. */
  roomId: number | null
  method: string
  /** Channel key for the colour band — 'deposit' gets its own slate tone. */
  methodKey: string
  receipt: string
  reference: string
  /** Raw status code — 'reserved' rows are bookings still holding the money. */
  status: string
  statusLabel: string
  /** Owed on the booking — the bill past what's settled. */
  balance: number
  /** True while the guest is in the room — the booking is 'occupied'. */
  inSession: boolean
  amount: number
}

/** One client's rolled-up overdue balance — several owing bookings roll into
 *  one line. `inSession` marks clients with a stay in progress right now. */
interface ClientDue {
  key: string
  name: string
  phone: string
  stays: number
  rooms: string
  status: string
  inSession: boolean
  balance: number
}

export default function PrepaymentReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <PrepaymentReportBody {...props} />
    </SheetBoundary>
  )
}

function rowsOf(bookings: Booking[], inRange: (iso: string) => boolean): Row[] {
  const rows: Row[] = []
  for (const b of bookings) {
    // Legacy deposits carry no payment row — list them as their own channel.
    if (Number(b.deposit) > 0 && inRange(b.created_at)) {
      rows.push({
        key: `dep-${b.id}`, booking: b.id, ckey: clientKey(b), when: b.created_at, guest: b.guest_name, payer: b.guest_name,
        room: b.room_name ?? 'Not allocated', roomId: b.room, method: 'Deposit', methodKey: 'deposit',
        receipt: '—', reference: '', status: b.status, statusLabel: b.status_label,
        balance: Number(b.due), inSession: b.status === 'occupied', amount: Number(b.deposit),
      })
    }
    for (const p of b.payments ?? []) {
      if (!p.prepayment || p.voided_at || !inRange(fileTime(p))) continue
      rows.push({
        key: `pay-${p.id}`, booking: b.id, ckey: clientKey(b), when: fileTime(p), guest: b.guest_name, payer: p.payer,
        room: b.room_name ?? 'Not allocated', roomId: b.room, method: p.method_label, methodKey: p.method,
        receipt: p.receipt_number || '—', reference: p.reference, status: b.status, statusLabel: b.status_label,
        balance: Number(b.due), inSession: b.status === 'occupied', amount: Number(p.amount),
      })
    }
  }
  return rows.sort((a, z) => z.when.localeCompare(a.when))
}

function PrepaymentReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch }), [branch])
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, rangeText, profile , tillsApi } = useReportRange(me, branch)
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  /** Period-touched and live stays ride along — money filed in the window on
   *  an older stay still lists, and a long-occupied stay holding an advance
   *  can't fall past the latest-500 cap. */
  const touched = useApi(() => bnb.bookings({ limit: 500, branch, activity_from: fromISO, activity_to: toISO }), [branch, fromISO, toISO])
  const activeStays = useApi(() => bnb.bookings({ active: '1', limit: 500, branch }), [branch])
  const corrections = useApi(() => bnb.paymentCorrections({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])

  const report = useMemo(() => {
    /** Channels switched off in branch settings drop out — their rows and
     *  rollup buckets vanish; the legacy 'deposit' bucket always shows. */
    const all = [...new Map([...(bookings.data ?? []), ...(touched.data ?? []), ...(activeStays.data ?? [])].map((b) => [b.id, b])).values()]
    const rows = rowsOf(all, inRange).filter((r) => methodOn(profile, r.methodKey))
    /** Rollup per channel — cash/M-Pesa/… plus the legacy deposit bucket. */
    const byMethod = new Map<string, { method: string; key: string; n: number; total: number }>()
    for (const r of rows) {
      const a = byMethod.get(r.methodKey) ?? { method: r.method, key: r.methodKey, n: 0, total: 0 }
      a.n += 1
      a.total += r.amount
      byMethod.set(r.methodKey, a)
    }
    /** Overdue rollup per client — the outstanding balance of each booking in
     *  this report, grouped by client key. `inSession` means one of their
     *  bookings is occupied right now, splitting the list into guests still
     *  in their rooms versus those with no stay in progress. */
    const byId = new Map(all.map((b) => [b.id, b]))
    const byClient = new Map<string, { name: string; phone: string; stays: number; rooms: Set<string>; status: Set<string>; inSession: boolean; balance: number }>()
    const counted = new Set<number>()
    for (const r of rows) {
      if (counted.has(r.booking)) continue
      counted.add(r.booking)
      const b = byId.get(r.booking)
      // A cancelled stay's computed bill is notional — it isn't real debt.
      if (!b || b.status === 'cancelled' || !r.balance) continue
      const c = byClient.get(clientKey(b)) ?? { name: b.guest_name, phone: b.guest_phone, stays: 0, rooms: new Set(), status: new Set(), inSession: false, balance: 0 }
      c.stays += 1
      if (b.room_name) c.rooms.add(b.room_name)
      c.status.add(b.status_label)
      c.inSession ||= r.inSession
      c.balance += r.balance
      byClient.set(clientKey(b), c)
    }
    const clients: ClientDue[] = [...byClient.entries()]
      .map(([key, c]) => ({ key, ...c, rooms: [...c.rooms].join(', '), status: [...c.status].join(', ') }))
      .sort((a, z) => z.balance - a.balance)
    /** Advance held per client — money settled ahead of the nights slept on
     *  every booking (not just those with advances in the period). A cancelled
     *  booking's money is all held — a refund due — so it counts too. */
    const byOver = new Map<string, { name: string; phone: string; stays: number; rooms: Set<string>; status: Set<string>; inSession: boolean; balance: number }>()
    for (const b of all) {
      const over = checkoutRelease(b, +to)
      if (over <= 0) continue
      const c = byOver.get(clientKey(b)) ?? { name: b.guest_name, phone: b.guest_phone, stays: 0, rooms: new Set(), status: new Set(), inSession: false, balance: 0 }
      c.stays += 1
      if (b.room_name) c.rooms.add(b.room_name)
      c.status.add(b.status_label)
      c.inSession ||= b.status === 'occupied'
      c.balance += over
      byOver.set(clientKey(b), c)
    }
    const overpaid: ClientDue[] = [...byOver.entries()]
      .map(([key, c]) => ({ key, ...c, rooms: [...c.rooms].join(', '), status: [...c.status].join(', ') }))
      .sort((a, z) => z.balance - a.balance)
    return {
      rows,
      methods: [...byMethod.values()].sort((a, b) => b.total - a.total),
      collected: sum(rows.filter((r) => r.amount > 0).map((r) => r.amount)),
      refunded: sum(rows.filter((r) => r.amount < 0).map((r) => -r.amount)),
      // Count bookings, not rows — several payments can sit on one reservation.
      liveHolds: new Set(rows.filter((r) => r.status === 'reserved').map((r) => r.booking)).size,
      clients,
      inHouse: clients.filter((c) => c.inSession),
      away: clients.filter((c) => !c.inSession),
      overdue: sum(clients.map((c) => c.balance)),
      overpaid,
      overIn: overpaid.filter((c) => c.inSession),
      overAway: overpaid.filter((c) => !c.inSession),
      overpaidTotal: sum(overpaid.map((c) => c.balance)),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, touched.data, activeStays.data, fromD, toD, fromISO, toISO])

  const ready = Boolean(bookings.data && touched.data && activeStays.data)
  const error = bookings.error || touched.error || activeStays.error
  const loading = (bookings.loading || touched.loading || activeStays.loading) && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Advances report,${esc(fromD)} to ${esc(toD)}`)
    lines.push('BY METHOD')
    lines.push('No,Method,Payments,Total collected')
    report.methods.forEach((m, i) => lines.push([i + 1, m.method, m.n, m.total.toFixed(2)].map(esc).join(',')))
    lines.push(['Total', '', report.rows.length, (report.collected - report.refunded).toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push('OVERDUE PER CLIENT')
    lines.push('No,Client,Phone,Session,Bookings,Rooms,Booking status,Overdue amount')
    report.clients.forEach((c, i) =>
      lines.push([i + 1, c.name, c.phone, c.inSession ? 'In session' : 'Not in session', c.stays, c.rooms, c.status, c.balance.toFixed(2)].map(esc).join(',')))
    lines.push(['Total', '', '', '', report.clients.reduce((s, c) => s + c.stays, 0), '', '', report.overdue.toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push('ADVANCE HELD PER CLIENT')
    lines.push('No,Client,Phone,Session,Bookings,Rooms,Booking status,Held amount')
    report.overpaid.forEach((c, i) =>
      lines.push([i + 1, c.name, c.phone, c.inSession ? 'In session' : 'Not in session', c.stays, c.rooms, c.status, c.balance.toFixed(2)].map(esc).join(',')))
    lines.push(['Total', '', '', '', report.overpaid.reduce((s, c) => s + c.stays, 0), '', '', report.overpaidTotal.toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push('ADVANCE PAYMENTS LOG')
    lines.push('No,Date,Guest,Paid by,Room,Method,Receipt,Reference,Booking status,Amount')
    report.rows.forEach((r, i) =>
      lines.push([i + 1, r.when, r.guest, r.payer, r.room, r.method, r.receipt, r.reference, r.statusLabel, r.amount.toFixed(2)].map(esc).join(',')))
    downloadCsv(`advances-report-${fromD}-to-${toD}.csv`, lines)
  }

  const hue = (key: string): Hue => (CH_HUE as Record<string, Hue>)[key] ?? 'slate'

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} onRefresh={() => { bookings.reload(); touched.reload(); activeStays.reload(); corrections.reload(); tillsApi.reload() }} ready={ready} title="Advances report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={bookings.reload} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-6">
            <Stat t={t} i={0} icon={HandCoins} label="Advances" value={report.rows.length} hint={`${report.methods.length} channels`} />
            <Stat t={t} i={1} icon={Wallet} label="Collected" value={formatMoney(report.collected)} />
            <Stat t={t} i={2} icon={ReceiptText} label="Refunded" value={formatMoney(report.refunded)} hint="cancelled reservations" />
            <Stat t={t} i={3} icon={CalendarCheck} label="Holding now" value={report.liveHolds} hint="reservations still to arrive" />
            <Stat
              t={t} i={4} icon={Undo2} label="Advance held" value={formatMoney(report.overpaidTotal)}
              hint={`${report.overpaid.length} ${report.overpaid.length === 1 ? 'client' : 'clients'} · ${report.overIn.length} in session`}
            />
            <Stat
              t={t} i={5} icon={AlertTriangle} label="Overdue" value={formatMoney(report.overdue)}
              hint={`${report.clients.length} ${report.clients.length === 1 ? 'client' : 'clients'} owing · ${report.inHouse.length} in session`}
            />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={Wallet}
              title="Advances report"
              sub={`${scope ? `${scope} · ` : ''}${rangeText} · advance payments, money held and balances still due`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            <>
            {!report.rows.length ? (
              <div className="p-5"><Empty t={t} icon={Wallet} title="No advance payments in this period" text="Money collected ahead on reservations appears here — taken at registration or topped up later." /></div>
            ) : (
              <>
                <ListTable>
                  <table className="sticky-col-2 w-full min-w-[30rem] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                        <th className={`${TH} ${t.muted}`}>Method</th>
                        <th className={`${TH} text-right ${t.muted}`}>Payments</th>
                        <th className={`${TH} text-right ${TXT.amber}`}>Total collected</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.methods.map((m, i) => (
                        <tr key={m.key} className="odd:bg-slate-50/70 dark:odd:bg-white/[0.02]">
                          <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                          <td className={`${TD} text-xs font-semibold ${TXT[hue(m.key)]}`}>{m.method}</td>
                          <td className={`${TD} text-right`}>{m.n}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.amber}`}>{formatMoney(m.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                        <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2}>Total</td>
                        <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.rows.length}</td>
                        <td className={`px-2 py-2.5 text-right ${TXT.amber}`}>{formatMoney(report.collected - report.refunded)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </ListTable>

                {/* Advance payments log — each payment with its guest and room */}
                <p className={`border-t ${GRID} ${TXT.amber} bg-amber-500/10 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>Advance payments log</p>
                <ListTable>
                  <table className="sticky-col-3 w-full min-w-[56rem] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                        <th className={`${TH} ${t.muted}`}>Date</th>
                        <th className={`${TH} ${t.muted}`}>Guest</th>
                        <th className={`${TH} ${t.muted}`}>Paid by</th>
                        <th className={`${TH} ${t.muted}`}>Room</th>
                        <th className={`${TH} ${t.muted}`}>Method</th>
                        <th className={`${TH} ${t.muted}`}>Receipt / reference</th>
                        <th className={`${TH} ${t.muted}`}>Status</th>
                        <th className={`${TH} text-right ${TXT.emerald}`}>Amount</th>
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
                          <td className={TD}>{r.payer}</td>
                          <td className={`${TD} font-medium`}>
                            <CellLink to={roomDest(me, r.roomId)} title="Open room">{r.room}</CellLink>
                          </td>
                          <td className={`${TD} font-medium ${TXT[hue(r.methodKey)]}`}>{r.method}</td>
                          <td className={`${TD} ${t.muted}`}><span className="font-mono">{r.receipt}</span>{r.reference ? ` · ${r.reference}` : ''}</td>
                          <td className={TD}>{r.statusLabel}</td>
                          <td className={`${TD} text-right font-semibold ${r.amount < 0 ? 'text-rose-600 dark:text-rose-400' : TXT.emerald}`}>{formatMoney(r.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ListTable>
              </>
            )}

            {/* Advance held per client — money paid ahead of the nights
                slept, split by whether they're in their room right now. */}
            <p className={`border-t ${GRID} ${TXT.violet} bg-violet-500/10 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>Advance held per client</p>
            {!report.overpaid.length ? (
              <p className={`px-4 py-4 text-xs ${t.muted}`}>No advance held — every booking is paid only up to the nights slept.</p>
            ) : (
              ([
                { id: 'in', label: 'In session — guests in their rooms now', rows: report.overIn, hue: 'sky' as Hue },
                { id: 'out', label: 'Not in session — no stay in progress', rows: report.overAway, hue: 'rose' as Hue },
              ]).map((g) => !g.rows.length ? null : (
                <div key={g.id}>
                  <p className={`border-t ${GRID} ${TXT[g.hue]} ${BAND[g.hue]} px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>
                    {g.label} · {g.rows.length} · {formatMoney(sum(g.rows.map((c) => c.balance)))}
                  </p>
                  <ListTable>
                    <table className="sticky-col-2 w-full min-w-[40rem] border-collapse text-left text-[11px]">
                      <thead>
                        <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                          <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                          <th className={`${TH} ${t.muted}`}>Client</th>
                          <th className={`${TH} text-right ${t.muted}`}>Bookings</th>
                          <th className={`${TH} ${t.muted}`}>Room</th>
                          <th className={`${TH} ${t.muted}`}>Status</th>
                          <th className={`${TH} text-right ${TXT.violet}`}>Held</th>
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
                            <td className={`${TD} text-right font-semibold ${TXT.violet}`}>{formatMoney(c.balance)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                          <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2}>Total — {g.rows.length} {g.rows.length === 1 ? 'client' : 'clients'}</td>
                          <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{sum(g.rows.map((c) => c.stays))}</td>
                          <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2} />
                          <td className={`px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(sum(g.rows.map((c) => c.balance)))}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </ListTable>
                </div>
              ))
            )}

            {/* Overdue per client — what's still owed on these bookings,
                split by whether the guest is in their room right now. */}
            <p className={`border-t ${GRID} ${TXT.rose} bg-rose-500/10 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>Overdue per client</p>
                {!report.clients.length ? (
                  <p className={`px-4 py-4 text-xs ${t.muted}`}>Nothing overdue — every booking in this report is settled.</p>
                ) : (
                  ([
                    { id: 'in', label: 'In session — guests in their rooms now', rows: report.inHouse, hue: 'sky' as Hue },
                    { id: 'out', label: 'Not in session — no stay in progress', rows: report.away, hue: 'rose' as Hue },
                  ]).map((g) => !g.rows.length ? null : (
                    <div key={g.id}>
                      <p className={`border-t ${GRID} ${TXT[g.hue]} ${BAND[g.hue]} px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>
                        {g.label} · {g.rows.length} · {formatMoney(sum(g.rows.map((c) => c.balance)))}
                      </p>
                      <ListTable>
                        <table className="sticky-col-2 w-full min-w-[40rem] border-collapse text-left text-[11px]">
                          <thead>
                            <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                              <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                              <th className={`${TH} ${t.muted}`}>Client</th>
                              <th className={`${TH} text-right ${t.muted}`}>Bookings</th>
                              <th className={`${TH} ${t.muted}`}>Room</th>
                              <th className={`${TH} ${t.muted}`}>Status</th>
                              <th className={`${TH} text-right ${TXT.rose}`}>Overdue</th>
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
                                <td className={`${TD} text-right font-semibold ${TXT.rose}`}>{formatMoney(c.balance)}</td>
                              </tr>
                            ))}
                          </tbody>
                          <tfoot>
                            <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                              <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2}>Total — {g.rows.length} {g.rows.length === 1 ? 'client' : 'clients'}</td>
                              <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{sum(g.rows.map((c) => c.stays))}</td>
                              <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2} />
                              <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(sum(g.rows.map((c) => c.balance)))}</td>
                            </tr>
                          </tfoot>
                        </table>
                      </ListTable>
                    </div>
                  ))
                )}
            <CorrectionsPanel t={t} me={me} rows={corrections.data ?? []} multi={scope === 'All branches'} />
            </>
          </SheetFrame>
        </>
      )}
    </>
  )
}
