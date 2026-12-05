import { Banknote, BedDouble, CalendarCheck, CreditCard, DoorOpen, HandCoins, TrendingUp } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup, StatPair } from '../../components/hr/ui'
import { bnb, clientKey, methodOn, type Booking, type PaymentMethod, type Room } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import { rolePath } from '../../lib/roles'
import type { Employee } from '../../lib/api'
import {
  CH_HUE, CellLink, CorrectionsPanel, GRID, GUEST_HUES, RangePanel, SOFT, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, downloadCsv, earnedAt, esc, initials, money, payTime, referralDest, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

type ChanKey = 'cash' | 'mpesa' | 'visa' | 'bank'

/** The frozen room column — floats on the left edge while the rest of the
 *  ledger scrolls beneath it, the same way the sheet keeps its first column.
 *  Colours match the shared .sticky-col rules in index.css. */
const PIN = 'sticky left-0 z-[1] shadow-[inset_-1px_0_0_rgb(15_23_42/0.12)] dark:shadow-[inset_-1px_0_0_rgb(255_255_255/0.12)]'
const PIN_BODY = `${PIN} bg-white dark:bg-[#111420]`
const PIN_BAND = `${PIN} bg-[#f1f5f9] dark:bg-[#171c2e]`

/** One ledger line per stay — the period's slice of a booking's account:
 *  what it owed coming in, what it earned and paid inside the window, and
 *  where that leaves its balance, advance and credit at the end. */
interface StayRow {
  b: Booking
  room?: Room
  ckey: string
  /** Owed carried into the period — earned before it minus settled before it;
   *  negative means the guest was ahead (advance held). */
  opening: number
  /** Bill accrued by the period's nights — the stay's invoiced slice. */
  earnedIn: number
  /** Opening plus what the period billed — due before the period's money. */
  beforePay: number
  chans: Record<ChanKey, number>
  /** All money received inside the period — channel payments plus a deposit
   *  the booking was created with. */
  received: number
  /** Receipt numbers the period's payments issued — the paper trail behind
   *  `received` (a deposit carries none). */
  receipts: string
  /** Owed at period end — negative means advance still held for the guest. */
  closing: number
  /** Advances received in the period — prepayments plus a new deposit. */
  advIn: number
  /** Post-checkout repayments collected inside the period. */
  creditPaid: number
  /** Earlier advance money earned by the period's nights. */
  used: number
  /** Credit still owed — the closing balance when it's against the guest. */
  credit: number
}

/** A table line — either a stay's ledger row, or a room with nothing to
 *  report in the period (kept so every room shows, like the sheet's list).
 *  `stays` is how many stays the room hosted in the period — repeated on each
 *  of its stay rows so a row reads its room's turnover; loose stays count 1. */
type Line =
  | { kind: 'stay'; s: StayRow; stays: number }
  | { kind: 'room'; room: Room; occ?: Booking }

/** Where a free room's cell lands — the receptionist checks a client in, the
 *  manager opens a new booking; company roles have no desk flow to jump to. */
const checkinDest = (me: Employee) =>
  me.role === 'branch_receptionist'
    ? `${rolePath(me.role)}/register-client/check-in`
    : me.role === 'branch_manager'
      ? `${rolePath(me.role)}/branch-transactions/new`
      : null

export default function RoomReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <RoomReportBody {...props} />
    </SheetBoundary>
  )
}

function RoomReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, overlaps, profile } = useReportRange(me, branch)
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
    const live = (bookings.data ?? []).filter((b) => b.status !== 'cancelled' && overlaps(b.start, b.end))
    /** Non-commission spending paid in the period — the Expense stat. */
    const spends = (expenses.data ?? []).filter(
      (e) => e.category !== 'commission' && e.payment_status === 'paid' && inRange(e.created_at),
    )
    const rows: StayRow[] = live.map((b) => {
      /** Money filed inside the period — nulled payments count as no money. */
      const pays = (b.payments ?? []).filter((p) => !p.voided_at && inRange(payTime(p)))
      /** Settled before the period — earlier payments plus the deposit when the
       *  booking itself predates the window. */
      const payBefore =
        sum((b.payments ?? []).filter((p) => !p.voided_at && new Date(payTime(p)) < from).map((p) => Number(p.amount))) +
        (new Date(b.created_at) < from ? Number(b.deposit ?? 0) : 0)
      /** Deposit received inside the period — money in though it has no channel. */
      const depositIn = Number(b.deposit ?? 0) > 0 && inRange(b.created_at) ? Number(b.deposit) : 0
      const chanSum = (m: PaymentMethod) => sum(pays.filter((p) => p.method === m).map((p) => Number(p.amount)))
      const eBefore = earnedAt(b, from, listed)
      const eTo = earnedAt(b, to, listed)
      const received = sum(pays.map((p) => Number(p.amount))) + depositIn
      const closing = eTo - payBefore - received
      /** Post-checkout payments inside the period — credit being repaid. */
      const repaid = b.actual_end == null ? [] : pays.filter((p) => payTime(p) > b.actual_end!)
      return {
        b,
        room: b.room != null ? roomById.get(b.room) : undefined,
        ckey: clientKey(b),
        opening: eBefore - payBefore,
        earnedIn: eTo - eBefore,
        beforePay: eTo - payBefore,
        chans: { cash: chanSum('cash'), mpesa: chanSum('mpesa'), visa: chanSum('visa'), bank: chanSum('bank') },
        received,
        /** One slip per payment row — number plus its reference when noted.
         *  Zero-amount markers (pay-later) print nothing, so they list none. */
        receipts: pays
          .filter((p) => p.receipt_number && Number(p.amount) > 0)
          .map((p) => (p.reference ? `${p.receipt_number} ${p.reference}` : p.receipt_number))
          .join(', '),
        closing,
        advIn:
          sum(pays.filter((p) => p.prepayment).map((p) => Number(p.amount))) + depositIn,
        creditPaid: sum(repaid.map((p) => Number(p.amount))),
        used: advanceUsed(b, from, to, listed),
        credit: Math.max(0, closing),
      }
    })
    /** Who holds each room right now — an occupied room's cell opens that
     *  client's portal; a free one routes to check-in. */
    const occByRoom = new Map(
      (bookings.data ?? [])
        .filter((b) => b.status === 'occupied' && b.room != null)
        .map((b) => [b.room as number, b]),
    )
    /** Stays grouped under their room; unallocated reservations list last. */
    const byRoom = new Map<number, StayRow[]>()
    const loose: StayRow[] = []
    for (const r of rows) {
      if (r.room == null) { loose.push(r); continue }
      const list = byRoom.get(r.room.id)
      if (list) list.push(r)
      else byRoom.set(r.room.id, [r])
    }
    for (const rs of byRoom.values()) rs.sort((a, b) => +new Date(a.b.start) - +new Date(b.b.start))
    /** Every room appears — its stay rows, or a single empty line when the
     *  period held none. */
    const lines: Line[] = (rooms.data ?? [])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .flatMap((room): Line[] => {
        const rs = byRoom.get(room.id)
        return rs?.length ? rs.map((s) => ({ kind: 'stay' as const, s, stays: rs.length })) : [{ kind: 'room' as const, room, occ: occByRoom.get(room.id) }]
      })
      .concat(loose.map((s) => ({ kind: 'stay' as const, s, stays: 1 })))
    const withComm = live.filter((b) => b.referral)
    return {
      rows,
      lines,
      occByRoom,
      occupied: occByRoom.size,
      nights: sum(live.map((b) => b.nights)),
      expected: sum(live.map((b) => b.nights * Number(b.nightly))),
      billed: sum(live.map((b) => Number(b.bill))),
      billedComm: sum(withComm.map((b) => Number(b.bill))),
      expenses: sum(spends.map((e) => Number(e.amount))),
      expenseCount: spends.length,
      /** Advances still held at period end — money the house owes forward. */
      deposit: sum(rows.map((r) => Math.max(0, -r.closing))),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, rooms.data, expenses.data, fromD, toD])

  /** Period length in days — nights sold ÷ room-nights available = occupancy. */
  const days = Math.max(1, Math.round((+new Date(`${toD}T00:00:00`) - +new Date(`${fromD}T00:00:00`)) / 86400000) + 1)
  const occupancy = report.rows.length && rooms.data?.length ? Math.round((report.nights / (rooms.data.length * days)) * 100) : 0
  /** Sales split — billed share of stays carrying referral commission vs not. */
  const commPct = report.billed ? Math.round((report.billedComm / report.billed) * 100) : 0

  const ready = Boolean(bookings.data && rooms.data && expenses.data)
  const error = bookings.error || rooms.error || expenses.error
  const loading = (bookings.loading || rooms.loading || expenses.loading) && !ready

  const viewTotal = (pick: (r: StayRow) => number) => sum(report.rows.map(pick))
  const viewAvg = (pick: (r: StayRow) => number) => (report.rows.length ? viewTotal(pick) / report.rows.length : 0)
  /** Channel columns — a money channel switched off in branch settings drops
   *  out of the table; 'other' and 'later' money still lands inside Total. */
  const chans = ([
    { key: 'cash' as const, label: 'Cash', hue: CH_HUE.cash },
    { key: 'visa' as const, label: 'Card', hue: CH_HUE.visa },
    { key: 'mpesa' as const, label: 'M-Pesa', hue: CH_HUE.mpesa },
    { key: 'bank' as const, label: 'Bank', hue: CH_HUE.bank },
  ]).filter((c) => methodOn(profile, c.key))

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Room stay report,${esc(fromD)} to ${esc(toD)}`)
    lines.push([
      'No', 'Room', 'Client', 'Market source', 'Check-in', 'Check-out', 'Stays in period', 'Nights',
      'Rate', 'Invoice ref', 'Amount invoiced', 'Opening balance', ...chans.map((c) => c.label), 'Total received',
      'Receipts', 'Commission', 'Commission due', 'Balance before payment', 'Closing balance',
      'Advance in', 'Credit paid', 'Advance used', 'Credit owed',
    ].map(esc).join(','))
    report.lines.forEach((line, i) => {
      if (line.kind === 'room') {
        const occ = line.occ
        lines.push([
          i + 1, [line.room.name, line.room.type_label, occ ? 'Occupied' : line.room.status !== 'active' ? line.room.status_label : 'Vacant'].filter(Boolean).join(' · '),
          occ ? [occ.guest_name, occ.guest_phone || occ.guest_email].filter(Boolean).join(' · ') : '',
        ].map(esc).join(','))
        return
      }
      const r = line.s
      const b = r.b
      lines.push([
        i + 1, [r.room?.name ?? b.room_name ?? '', r.room?.type_label, b.status_label].filter(Boolean).join(' · '),
        [b.guest_name, b.guest_phone || b.guest_email].filter(Boolean).join(' · '),
        b.referral?.referrer_name ?? 'Direct', formatDate(b.start), formatDate(b.actual_end ?? b.end),
        line.stays, b.nights,
        Number(b.nightly).toFixed(2), b.tax_reference, Number(b.bill).toFixed(2), r.opening.toFixed(2),
        ...chans.map((c) => r.chans[c.key].toFixed(2)), r.received.toFixed(2), r.receipts,
        b.referral ? Number(b.referral.commission).toFixed(2) : '', b.referral ? Math.max(0, Number(b.referral.matured) - Number(b.referral.paid_out)).toFixed(2) : '',
        r.beforePay.toFixed(2), r.closing.toFixed(2), r.advIn.toFixed(2), r.creditPaid.toFixed(2), r.used.toFixed(2), r.credit.toFixed(2),
      ].map(esc).join(','))
    })
    const num = (pick: (r: StayRow) => number) => viewTotal(pick).toFixed(2)
    const avg = (pick: (r: StayRow) => number) => viewAvg(pick).toFixed(2)
    lines.push([
      'Total', '', '', '', '', '', report.rows.length, viewTotal((r) => r.b.nights), '', '', num((r) => Number(r.b.bill)), num((r) => r.opening),
      ...chans.map((c) => num((r) => r.chans[c.key])), num((r) => r.received), '',
      num((r) => (r.b.referral ? Number(r.b.referral.commission) : 0)), '', num((r) => r.beforePay), num((r) => r.closing),
      num((r) => r.advIn), num((r) => r.creditPaid), num((r) => r.used), num((r) => r.credit),
    ].map(esc).join(','))
    lines.push([
      'Average', '', '', '', '', '', '', avg((r) => r.b.nights), avg((r) => Number(r.b.nightly)), '', avg((r) => Number(r.b.bill)), avg((r) => r.opening),
      ...chans.map((c) => avg((r) => r.chans[c.key])), avg((r) => r.received), '',
      avg((r) => (r.b.referral ? Number(r.b.referral.commission) : 0)), '', avg((r) => r.beforePay), avg((r) => r.closing),
      avg((r) => r.advIn), avg((r) => r.creditPaid), avg((r) => r.used), avg((r) => r.credit),
    ].map(esc).join(','))
    lines.push('')
    lines.push(`Expected total (nights x agreed rate),${report.expected.toFixed(2)}`)
    lines.push(`Expenses paid in period (excl. commissions),${report.expenseCount},${report.expenses.toFixed(2)}`)
    downloadCsv(`room-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title="Room stay report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} landscape />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { bookings.reload(); rooms.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-5">
            <StatPair
              t={t} i={0}
              a={{ icon: BedDouble, label: 'Stays', value: report.rows.length, hint: `${report.occupied} occupied · ${rooms.data?.length ?? 0} rooms` }}
              b={{ icon: CalendarCheck, label: 'Nights sold', value: report.nights, hint: `${occupancy}% occupancy` }}
            />
            <Stat t={t} i={1} icon={TrendingUp} label="Sales without commission" value={`${100 - commPct}%`} hint={formatMoney(report.billed - report.billedComm)} />
            <Stat t={t} i={2} icon={HandCoins} label="Sales with commission" value={`${commPct}%`} hint={formatMoney(report.billedComm)} />
            <Stat t={t} i={3} icon={Banknote} label="Expenses" value={formatMoney(report.expenses)} hint={`${report.expenseCount} paid · excl. commissions`} />
            <Stat t={t} i={4} icon={CreditCard} label="To deposit" value={formatMoney(report.deposit)} hint="advances held at period end" />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={BedDouble}
              title="Room stay report"
              sub={`${scope ? `${scope} · ` : ''}${formatDate(fromD)} — ${formatDate(toD)}`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            {!report.lines.length ? (
              <div className="p-5">
                <Empty t={t} icon={DoorOpen} title="No rooms or stays" text="Every room lists here — its stays in the period, or an empty line while it holds none." />
              </div>
            ) : (
              <ListTable>
                <table className="w-full min-w-[129rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th rowSpan={2} className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      <th rowSpan={2} className={`${TH} ${PIN_BAND} ${t.muted}`}>Room</th>
                      <th rowSpan={2} className={`${TH} ${t.muted}`}>Client</th>
                      <th rowSpan={2} className={`${TH} ${t.muted}`}>Source</th>
                      <th rowSpan={2} className={`${TH} ${t.muted}`}>In</th>
                      <th rowSpan={2} className={`${TH} ${t.muted}`}>Out</th>
                      <th rowSpan={2} className={`${TH} text-right ${t.muted}`}>Stays</th>
                      <th rowSpan={2} className={`${TH} text-right ${t.muted}`}>Nights</th>
                      <th rowSpan={2} className={`${TH} text-right ${TXT.slate}`}>Rate</th>
                      <th rowSpan={2} className={`${TH} text-right ${TXT.teal}`}>Invoiced</th>
                      <th rowSpan={2} className={`${TH} text-right ${t.muted}`}>Opening</th>
                      <th colSpan={chans.length + 2} className={`${TH} text-center ${t.muted}`}>Payments</th>
                      <th rowSpan={2} className={`${TH} text-right ${TXT.fuchsia}`}>Comm.</th>
                      <th rowSpan={2} className={`${TH} text-right ${t.muted}`}>Before pay</th>
                      <th rowSpan={2} className={`${TH} text-right ${t.muted}`}>Closing</th>
                      <th rowSpan={2} className={`${TH} text-right ${TXT.emerald}`}>Adv. in</th>
                      <th rowSpan={2} className={`${TH} text-right ${TXT.emerald}`}>Credit paid</th>
                      <th rowSpan={2} className={`${TH} text-right ${TXT.violet}`}>Adv. used</th>
                      <th rowSpan={2} className={`${TH} text-right ${TXT.rose}`}>Credit owed</th>
                    </tr>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      {chans.map((c) => (
                        <th key={c.key} className={`${TH} text-right ${TXT[c.hue]}`}>{c.label}</th>
                      ))}
                      <th className={`${TH} text-right ${TXT.emerald}`}>Total</th>
                      <th className={`${TH} ${t.muted}`}>Receipt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.lines.map((line, i) => {
                      const dash = <span className="text-slate-300 dark:text-slate-600">—</span>
                      /** A room holding no stay in the period — its cell still
                       *  answers the room's live state: occupied opens the
                       *  client's portal, free routes to check-in. */
                      if (line.kind === 'room') {
                        const occ = line.occ
                        const status = occ ? 'Occupied' : line.room.status !== 'active' ? line.room.status_label : 'Vacant'
                        return (
                          <tr key={`room-${line.room.id}`} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                            <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                            <td className={`${TD} ${PIN_BODY} text-xs font-semibold`}>
                              <CellLink to={occ ? clientDest(me, clientKey(occ)) : checkinDest(me)} title={occ ? 'Open client portal' : 'Check in a client'} className="block text-xs font-semibold">{line.room.name}</CellLink>
                              <span className={`block text-[10px] font-normal ${t.muted}`}>{[line.room.type_label, status].filter(Boolean).join(' · ')}</span>
                            </td>
                            <td className={TD}>
                              {occ ? (
                                <span className="flex items-center gap-2">
                                  <span className={`grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-bold ${SOFT[GUEST_HUES[i % GUEST_HUES.length]]}`}>
                                    {initials(occ.guest_name)}
                                  </span>
                                  <span>
                                    <CellLink to={clientDest(me, clientKey(occ))} title="Open client portal" className="block text-xs font-medium">{occ.guest_name}</CellLink>
                                    <span className={t.muted}>{occ.guest_phone || occ.guest_email || '—'}</span>
                                  </span>
                                </span>
                              ) : dash}
                            </td>
                            {Array.from({ length: 17 + chans.length }, (_, k) => (
                              <td key={k} className={`${TD} ${k >= 3 ? 'text-right' : ''}`}>{dash}</td>
                            ))}
                          </tr>
                        )
                      }
                      const r = line.s
                      const b = r.b
                      const v = b.referral
                      const commDue = v ? Math.max(0, Number(v.matured) - Number(v.paid_out)) : 0
                      /** The room cell follows the room's live state — the
                       *  occupant's portal while someone is in, check-in
                       *  while it stands free. */
                      const liveOcc = r.room ? report.occByRoom.get(r.room.id) : undefined
                      return (
                        <tr key={b.id} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                          <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                          <td className={`${TD} ${PIN_BODY} text-xs font-semibold`}>
                            <CellLink to={liveOcc ? clientDest(me, clientKey(liveOcc)) : checkinDest(me)} title={liveOcc ? 'Open client portal' : 'Check in a client'} className="block text-xs font-semibold">{b.room_name ?? r.room?.name ?? '—'}</CellLink>
                            <span className={`block text-[10px] font-normal ${t.muted}`}>
                              {[r.room?.type_label, b.status_label].filter(Boolean).join(' · ') || '—'}
                            </span>
                          </td>
                          <td className={TD}>
                            <span className="flex items-center gap-2">
                              <span className={`grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-bold ${SOFT[GUEST_HUES[i % GUEST_HUES.length]]}`}>
                                {initials(b.guest_name)}
                              </span>
                              <span>
                                <CellLink to={clientDest(me, r.ckey)} title="Open client portal" className="block text-xs font-medium">{b.guest_name}</CellLink>
                                <span className={t.muted}>{b.guest_phone || b.guest_email || '—'}</span>
                              </span>
                            </span>
                          </td>
                          <td className={TD}>
                            {v ? (
                              <CellLink to={referralDest(me, v.id)} title={`Open voucher ${v.voucher_code}`} className="text-xs font-medium">{v.referrer_name}</CellLink>
                            ) : (
                              'Direct'
                            )}
                          </td>
                          <td className={`${TD} whitespace-nowrap`}>{formatDate(b.start)}</td>
                          <td className={`${TD} whitespace-nowrap`}>{formatDate(b.actual_end ?? b.end)}</td>
                          <td className={`${TD} text-right`}>
                            <span className="block font-medium">{line.stays}</span>
                            {b.kind !== 'stay' && <span className={`block text-[10px] font-normal ${t.muted}`}>{b.kind_label}</span>}
                          </td>
                          <td className={`${TD} text-right`}>{b.nights}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.slate}`}>{formatMoney(Number(b.nightly))}</td>
                          <td className={`${TD} text-right`}>
                            <span className={`font-semibold ${TXT.teal}`}>{formatMoney(Number(b.bill))}</span>
                            <span className={`block text-[10px] font-normal ${t.muted}`}>{b.tax_reference || 'not invoiced'}</span>
                          </td>
                          <td className={`${TD} text-right`}>{bal(r.opening)}</td>
                          {chans.map((c) => (
                            <td key={c.key} className={`${TD} text-right`}>{money(r.chans[c.key], c.hue)}</td>
                          ))}
                          <td className={`${TD} text-right`}>{money(r.received, 'emerald')}</td>
                          <td className={TD}>
                            {r.receipts ? <span className={`font-mono text-[10px] ${t.muted}`}>{r.receipts}</span> : dash}
                          </td>
                          <td className={`${TD} text-right`}>
                            {v ? (
                              <>
                                <span className={`font-semibold ${TXT.fuchsia}`}>{formatMoney(Number(v.commission))}</span>
                                <span className={`block text-[10px] font-normal ${t.muted}`}>
                                  {commDue > 0 ? `due ${formatMoney(commDue)}` : `paid ${formatMoney(Number(v.paid_out))}`}
                                </span>
                              </>
                            ) : (
                              <span className="text-slate-300 dark:text-slate-600">—</span>
                            )}
                          </td>
                          <td className={`${TD} text-right`}>{bal(r.beforePay)}</td>
                          <td className={`${TD} text-right`}>{bal(r.closing)}</td>
                          <td className={`${TD} text-right`}>{money(r.advIn, 'emerald')}</td>
                          <td className={`${TD} text-right`}>{money(r.creditPaid, 'emerald')}</td>
                          <td className={`${TD} text-right`}>{money(r.used, 'violet')}</td>
                          <td className={`${TD} text-right`}>{money(r.credit, 'rose')}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                      <td className={`border-r ${GRID} ${PIN} bg-slate-800 px-2 py-2.5 dark:bg-slate-900`} colSpan={6}>Total — {report.rows.length} {report.rows.length === 1 ? 'stay' : 'stays'}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.rows.length}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{viewTotal((r) => r.b.nights)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.slate}`}></td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(viewTotal((r) => Number(r.b.bill)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{bal(viewTotal((r) => r.opening))}</td>
                      {chans.map((c) => (
                        <td key={c.key} className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[c.hue]}`}>{formatMoney(viewTotal((r) => r.chans[c.key]))}</td>
                      ))}
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.received))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5`}></td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.fuchsia}`}>{formatMoney(viewTotal((r) => (r.b.referral ? Number(r.b.referral.commission) : 0)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{bal(viewTotal((r) => r.beforePay))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{bal(viewTotal((r) => r.closing))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.advIn))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.creditPaid))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(viewTotal((r) => r.used))}</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(viewTotal((r) => r.credit))}</td>
                    </tr>
                    <tr className="bg-slate-600/90 text-xs font-bold text-white dark:bg-slate-800">
                      <td className={`border-r ${GRID} ${PIN} bg-slate-600 px-2 py-2 dark:bg-slate-800`} colSpan={6}>Average</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right`}></td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right`}>{viewAvg((r) => r.b.nights).toFixed(1)}</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right ${TXT.slate}`}>{formatMoney(viewAvg((r) => Number(r.b.nightly)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right ${TXT.teal}`}>{formatMoney(viewAvg((r) => Number(r.b.bill)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right`}>{bal(viewAvg((r) => r.opening))}</td>
                      {chans.map((c) => (
                        <td key={c.key} className={`border-r ${GRID} px-2 py-2 text-right ${TXT[c.hue]}`}>{formatMoney(viewAvg((r) => r.chans[c.key]))}</td>
                      ))}
                      <td className={`border-r ${GRID} px-2 py-2 text-right ${TXT.emerald}`}>{formatMoney(viewAvg((r) => r.received))}</td>
                      <td className={`border-r ${GRID} px-2 py-2`}></td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right ${TXT.fuchsia}`}>{formatMoney(viewAvg((r) => (r.b.referral ? Number(r.b.referral.commission) : 0)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right`}>{bal(viewAvg((r) => r.beforePay))}</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right`}>{bal(viewAvg((r) => r.closing))}</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right ${TXT.emerald}`}>{formatMoney(viewAvg((r) => r.advIn))}</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right ${TXT.emerald}`}>{formatMoney(viewAvg((r) => r.creditPaid))}</td>
                      <td className={`border-r ${GRID} px-2 py-2 text-right ${TXT.violet}`}>{formatMoney(viewAvg((r) => r.used))}</td>
                      <td className={`px-2 py-2 text-right ${TXT.rose}`}>{formatMoney(viewAvg((r) => r.credit))}</td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
            {!!report.rows.length && (
              <p className={`flex items-center justify-end gap-3 border-t ${GRID} px-4 py-2.5 text-[11px]`}>
                <span className={t.muted}>Expected total — nights × agreed rates</span>
                <span className={`text-sm font-bold ${TXT.teal}`}>{formatMoney(viewTotal((r) => r.b.nights * Number(r.b.nightly)))}</span>
                {viewTotal((r) => r.advIn) > 0 && (
                  <>
                    <span className={t.muted}>Advances received — prepayments & deposits in period</span>
                    <span className={`text-sm font-bold ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.advIn))}</span>
                  </>
                )}
                {viewTotal((r) => r.used) > 0 && (
                  <>
                    <span className={t.muted}>Advance utilised — earlier money earned this period</span>
                    <span className={`text-sm font-bold ${TXT.green}`}>{formatMoney(viewTotal((r) => r.used))}</span>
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

/** A signed ledger balance — owed amounts in rose, money the house holds for
 *  the guest parenthesised in emerald, a settled line left as a dash. */
function bal(v: number) {
  return v > 0
    ? <span className={`font-semibold ${TXT.rose}`}>{formatMoney(v)}</span>
    : v < 0
      ? <span className={`font-semibold ${TXT.emerald}`}>({formatMoney(-v)})</span>
      : <span className="text-slate-300 dark:text-slate-600">—</span>
}
