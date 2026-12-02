import { Banknote, BedDouble, CalendarCheck, CreditCard, DoorOpen, HandCoins, TrendingUp, Wallet } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat, StatGroup, StatPair, type Tone } from '../../components/hr/ui'
import { bnb, clientKey, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  CH_HUE, CellLink, CorrectionsPanel, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, downloadCsv, esc, money, payTime, referralDest, roomDest, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

const ROOM_TONE: Record<string, Tone> = { active: 'green', maintenance: 'amber', suspended: 'red' }

export default function RoomReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <RoomReportBody {...props} />
    </SheetBoundary>
  )
}

function RoomReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, overlaps } = useReportRange(me, branch)
  // Bookings stay unbounded — the referral→room map covers payouts landing on
  // stays outside the period. Expenses are period-bounded server-side.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch }), [branch])
  const rooms = useApi(() => bnb.rooms({ branch }), [branch])
  const expenses = useApi(() => bnb.expenses({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const corrections = useApi(() => bnb.paymentCorrections({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])

  const roomById = useMemo(() => new Map((rooms.data ?? []).map((r) => [r.id, r])), [rooms.data])
  /** A room's card price — the day-rest flat rate when the stay is one. */
  const listed = (room: number | null | undefined, dayRest = false) => {
    const r = room != null ? roomById.get(room) : undefined
    return r ? Number(dayRest ? (r.day_rest_price ?? r.price) : r.price) : undefined
  }

  const report = useMemo(() => {
    const live = (bookings.data ?? []).filter((b) => b.status !== 'cancelled')
    /** Referral commission paid out in the period — each payout is a paid
     *  commission expense on the till; `referral` links it back to the booking. */
    const payouts = (expenses.data ?? []).filter(
      (e) => e.category === 'commission' && e.payment_status === 'paid' && inRange(e.created_at),
    )
    /** Other branch spending in the period — commissions sit on their own card. */
    const spends = (expenses.data ?? []).filter(
      (e) => e.category !== 'commission' && e.payment_status === 'paid' && inRange(e.created_at),
    )
    /** Referral id → room. A payout can land after the stay, so map over every
     *  booking, not just the stays overlapping the period. */
    const payoutRoom = new Map(
      (bookings.data ?? [])
        .filter((b) => b.referral && b.room != null)
        .map((b) => [b.referral!.id, b.room as number]),
    )
    const rows = (rooms.data ?? [])
      .map((room) => {
        const stays = live.filter((b) => b.room === room.id && overlaps(b.start, b.end))
        /** Who's in the room right now — the name cell deep-links to their
         *  client portal; an empty room falls through to the room's own page. */
        const occ = live.find((b) => b.room === room.id && b.status === 'occupied')
        const pays = stays.flatMap((b) => (b.payments ?? []).filter((p) => inRange(payTime(p))))
        const by = (...ms: PaymentMethod[]) => sum(pays.filter((p) => ms.includes(p.method)).map((p) => Number(p.amount)))
        const billed = sum(stays.map((b) => Number(b.bill)))
        const paid = sum(stays.map((b) => Number(b.deposit ?? 0))) + sum(pays.map((p) => Number(p.amount)))
        const commission = sum(payouts.filter((e) => e.referral != null && payoutRoom.get(e.referral) === room.id).map((e) => Number(e.amount)))
        /** Who sent the room's guests — deduped referral vouchers for linking. */
        const refs = [...new Map(stays.filter((b) => b.referral).map((b) => [b.referral!.id, b.referral!])).values()]
        const referrers = [...new Set(refs.map((v) => v.referrer_name))]
        return {
          room,
          ckey: occ ? clientKey(occ) : null,
          stays: stays.length,
          nights: sum(stays.map((b) => b.nights)),
          billed,
          cash: by('cash'),
          mpesa: by('mpesa'),
          visa: by('visa'),
          other: by('bank', 'other'),
          paid,
          /** Referral commission paid out in the period — deducted from the client's payment. */
          commission,
          /** Matured commission still owed to the rooms' referrers — payable, not yet deducted. */
          commissionDue: sum(stays.map((b) => (b.referral ? Math.max(0, Number(b.referral.matured) - Number(b.referral.paid_out)) : 0))),
          /** Collected − commission — what the room's takings keep. */
          revenue: paid - commission,
          /** Advance held — settled money ahead of the nights slept. */
          advance: sum(stays.map((b) => Number(b.held))),
          /** Advance utilised — earlier money earned by this period's nights;
           *  not a new sale, the collections already counted when it moved. */
          used: sum(stays.map((b) => advanceUsed(b, from, to, listed))),
          /** Credit owed — nights slept still past what's settled. */
          credit: sum(stays.map((b) => Number(b.due))),
          referrers,
          refs,
          /** Each stay's agreed nightly rate in the period — deduped. */
          rates: [...new Set(stays.map((b) => Number(b.nightly)))],
          /** Expected room income — booked nights × the agreed nightly rate. */
          expected: sum(stays.map((b) => b.nights * Number(b.nightly))),
        }
      })
      .sort((a, b) => a.room.name.localeCompare(b.room.name, undefined, { numeric: true }))
    return {
      rows,
      occupied: rows.filter((r) => r.stays > 0).length,
      nights: sum(rows.map((r) => r.nights)),
      expected: sum(rows.map((r) => r.expected)),
      billed: sum(rows.map((r) => r.billed)),
      paid: sum(rows.map((r) => r.paid)),
      commissions: sum(payouts.map((e) => Number(e.amount))),
      commissionDue: sum(rows.map((r) => r.commissionDue)),
      credit: sum(rows.map((r) => r.credit)),
      creditRooms: rows.filter((r) => r.credit > 0).length,
      expenses: sum(spends.map((e) => Number(e.amount))),
      expenseCount: spends.length,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, rooms.data, expenses.data, fromD, toD])

  /** Period length in days — nights sold ÷ room-nights available = occupancy. */
  const days = Math.max(1, Math.round((+new Date(`${toD}T00:00:00`) - +new Date(`${fromD}T00:00:00`)) / 86400000) + 1)
  const occupancy = report.rows.length ? Math.round((report.nights / (report.rows.length * days)) * 100) : 0

  const ready = Boolean(bookings.data && rooms.data && expenses.data)
  const error = bookings.error || rooms.error || expenses.error
  const loading = (bookings.loading || rooms.loading || expenses.loading) && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Room summary report,${esc(fromD)} to ${esc(toD)}`)
    lines.push('No,Room,Type,Status,Stays,Nights,Rate,Billed,Cash,M-Pesa,Visa,Other,Advance,Advance used,Collected,Referred by,Commission,Commission due,Revenue,Credit')
    report.rows.forEach((r, i) => {
      lines.push([
        i + 1, r.room.name, r.room.type_label, r.room.status_label, r.stays, r.nights,
        r.rates.map((n) => n.toFixed(2)).join(', '), r.billed.toFixed(2), r.cash.toFixed(2), r.mpesa.toFixed(2), r.visa.toFixed(2), r.other.toFixed(2),
        r.advance.toFixed(2), r.used.toFixed(2), r.paid.toFixed(2), r.referrers.join(', '), r.commission.toFixed(2), r.commissionDue.toFixed(2),
        r.revenue.toFixed(2), r.credit.toFixed(2),
      ].map(esc).join(','))
    })
    lines.push(['Total', '', '', '', sum(report.rows.map((r) => r.stays)), report.nights, sum(report.rows.map((r) => sum(r.rates))).toFixed(2),
      report.billed.toFixed(2), sum(report.rows.map((r) => r.cash)).toFixed(2), sum(report.rows.map((r) => r.mpesa)).toFixed(2),
      sum(report.rows.map((r) => r.visa)).toFixed(2), sum(report.rows.map((r) => r.other)).toFixed(2),
      sum(report.rows.map((r) => r.advance)).toFixed(2), sum(report.rows.map((r) => r.used)).toFixed(2), report.paid.toFixed(2), '', report.commissions.toFixed(2), report.commissionDue.toFixed(2),
      (report.paid - report.commissions).toFixed(2), report.credit.toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push(`Expected total (nights x agreed rate),${report.expected.toFixed(2)}`)
    lines.push(`Expenses paid in period (excl. commissions),${report.expenseCount},${report.expenses.toFixed(2)}`)
    downloadCsv(`room-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title="Room summary report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { bookings.reload(); rooms.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-6">
            <StatPair
              t={t} i={0}
              a={{ icon: BedDouble, label: 'Rooms', value: report.rows.length, hint: `${report.occupied} occupied` }}
              b={{ icon: CalendarCheck, label: 'Nights sold', value: report.nights, hint: `${occupancy}% occupancy` }}
            />
            <Stat t={t} i={1} icon={TrendingUp} label="Total sales" value={formatMoney(report.paid)} hint={`${formatMoney(report.billed)} billed`} />
            <Stat t={t} i={2} icon={HandCoins} label="Commissions paid" value={formatMoney(report.commissions)} hint={`${formatMoney(report.commissionDue)} still due`} />
            <Stat t={t} i={3} icon={Wallet} label="Total revenue" value={formatMoney(report.paid - report.commissions)} hint={`${formatMoney(report.billed - report.paid)} outstanding`} />
            <Stat t={t} i={4} icon={CreditCard} label="Credit owed" value={formatMoney(report.credit)} hint={`${report.creditRooms} rooms owing`} />
            <Stat t={t} i={5} icon={Banknote} label="Expenses" value={formatMoney(report.expenses)} hint={`${report.expenseCount} paid · excl. commissions`} />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={BedDouble}
              title="Room summary report"
              sub={`${scope ? `${scope} · ` : ''}${formatDate(fromD)} — ${formatDate(toD)}`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            {!report.rows.length ? (
              <div className="p-5"><Empty t={t} icon={DoorOpen} title="No rooms registered" text="Rooms appear here once the manager registers them." /></div>
            ) : (
              <ListTable>
                <table className="sticky-col-2 w-full min-w-[70rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      <th className={`${TH} ${t.muted}`}>Room</th>
                      <th className={`${TH} ${t.muted}`}>Type</th>
                      <th className={`${TH} ${t.muted}`}>Status</th>
                      <th className={`${TH} text-right ${t.muted}`}>Stays</th>
                      <th className={`${TH} text-right ${t.muted}`}>Nights</th>
                      <th className={`${TH} text-right ${TXT.slate}`}>Rate</th>
                      <th className={`${TH} text-right ${TXT.teal}`}>Billed</th>
                      <th className={`${TH} text-right ${TXT[CH_HUE.cash]}`}>Cash</th>
                      <th className={`${TH} text-right ${TXT[CH_HUE.mpesa]}`}>M-Pesa</th>
                      <th className={`${TH} text-right ${TXT[CH_HUE.visa]}`}>Visa</th>
                      <th className={`${TH} text-right ${TXT[CH_HUE.other]}`}>Other</th>
                      <th className={`${TH} text-right ${TXT.green}`}>Advance</th>
                      <th className={`${TH} text-right ${TXT.violet}`}>Adv. used</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Collected</th>
                      <th className={`${TH} ${t.muted}`}>Referred by</th>
                      <th className={`${TH} text-right ${TXT.fuchsia}`}>Commission</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Revenue</th>
                      <th className={`${TH} text-right ${TXT.rose}`}>Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r, i) => (
                      <tr key={r.room.id} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                        <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                        <td className={`${TD} text-xs font-semibold`}>
                          <CellLink to={r.ckey ? clientDest(me, r.ckey) : roomDest(me, r.room.id)} title={r.ckey ? 'Open client portal' : 'Open room'} className="text-xs font-semibold">{r.room.name}</CellLink>
                          {scope === 'All branches' && <span className={`block text-[10px] font-normal ${t.muted}`}>{r.room.branch_name}</span>}
                        </td>
                        <td className={`${TD} font-medium`}>{r.room.type_label}</td>
                        <td className={TD}><Pill tone={ROOM_TONE[r.room.status] ?? 'slate'}>{r.room.status_label}</Pill></td>
                        <td className={`${TD} text-right`}>{r.stays || <span className="text-slate-300 dark:text-slate-600">—</span>}</td>
                        <td className={`${TD} text-right`}>{r.nights || <span className="text-slate-300 dark:text-slate-600">—</span>}</td>
                        <td className={`${TD} text-right`}>
                          {r.rates.length
                            ? r.rates.map((n) => <span key={n} className={`block font-semibold ${TXT.slate}`}>{formatMoney(n)}</span>)
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={`${TD} text-right`}>{money(r.billed, 'teal')}</td>
                        <td className={`${TD} text-right`}>{money(r.cash, CH_HUE.cash)}</td>
                        <td className={`${TD} text-right`}>{money(r.mpesa, CH_HUE.mpesa)}</td>
                        <td className={`${TD} text-right`}>{money(r.visa, CH_HUE.visa)}</td>
                        <td className={`${TD} text-right`}>{money(r.other, CH_HUE.other)}</td>
                        <td className={`${TD} text-right`}>{money(r.advance, 'green')}</td>
                        <td className={`${TD} text-right`}>{money(r.used, 'violet')}</td>
                        <td className={`${TD} text-right`}>{money(r.paid, 'emerald')}</td>
                        <td className={TD}>
                          {r.refs.length
                            ? r.refs.map((v) => (
                                <CellLink key={v.id} to={referralDest(me, v.id)} title={`Open voucher ${v.voucher_code}`} className="block text-xs font-medium">
                                  {v.referrer_name}
                                </CellLink>
                              ))
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={`${TD} text-right`}>
                          {money(r.commission, 'fuchsia')}
                          {r.commissionDue > 0 && <span className={`block text-[10px] font-normal ${t.muted}`}>due {formatMoney(r.commissionDue)}</span>}
                        </td>
                        <td className={`${TD} text-right`}>{money(r.revenue, 'emerald')}</td>
                        <td className={`${TD} text-right`}>{money(r.credit, 'rose')}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                      <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={4}>Total</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{sum(report.rows.map((r) => r.stays))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.nights}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.slate}`}>{formatMoney(sum(report.rows.map((r) => sum(r.rates))))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(report.billed)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[CH_HUE.cash]}`}>{formatMoney(sum(report.rows.map((r) => r.cash)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[CH_HUE.mpesa]}`}>{formatMoney(sum(report.rows.map((r) => r.mpesa)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[CH_HUE.visa]}`}>{formatMoney(sum(report.rows.map((r) => r.visa)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[CH_HUE.other]}`}>{formatMoney(sum(report.rows.map((r) => r.other)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.green}`}>{formatMoney(sum(report.rows.map((r) => r.advance)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(sum(report.rows.map((r) => r.used)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(report.paid)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5`}></td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.fuchsia}`}>{formatMoney(report.commissions)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(report.paid - report.commissions)}</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(report.credit)}</td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
            {!!report.rows.length && (
              <p className={`flex items-center justify-end gap-3 border-t ${GRID} px-4 py-2.5 text-[11px]`}>
                <span className={t.muted}>Expected total — nights × agreed rates</span>
                <span className={`text-sm font-bold ${TXT.teal}`}>{formatMoney(report.expected)}</span>
                {sum(report.rows.map((r) => r.used)) > 0 && (
                  <>
                    <span className={t.muted}>Advance utilised — earlier money earned this period</span>
                    <span className={`text-sm font-bold ${TXT.green}`}>{formatMoney(sum(report.rows.map((r) => r.used)))}</span>
                  </>
                )}
              </p>
            )}
            <CorrectionsPanel t={t} me={me} rows={corrections.data ?? []} multi={scope === 'All branches'} />
          </SheetFrame>
        </>
      )}
    </>
  )
}
