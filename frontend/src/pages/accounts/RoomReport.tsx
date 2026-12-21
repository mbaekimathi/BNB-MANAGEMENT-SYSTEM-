import { Banknote, BedDouble, CalendarCheck, CreditCard, DoorOpen, HandCoins, TrendingUp } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup, StatPair } from '../../components/hr/ui'
import { bnb, clientKey, methodOn, withdrawalAsCash, type Booking, type PaymentMethod, type Room } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import { homePath } from '../../lib/roles'
import type { Employee } from '../../lib/api'
import {
  CH_HUE, CellLink, CorrectionsPanel, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, creditWindow, earnedAt, fileTime, money, moneyIn, payTime, referralDest, refundLeg, roomDest, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

type ChanKey = 'cash' | 'mpesa' | 'visa' | 'bank' | 'withdrawal'

/** The frozen room column — floats on the left edge while the rest of the
 *  ledger scrolls beneath it, the same way the sheet keeps its first column.
 *  Colours match the shared .sticky-col rules in index.css. */
const PIN = 'sticky left-0 z-[1] shadow-[inset_-1px_0_0_rgb(15_23_42/0.12)] dark:shadow-[inset_-1px_0_0_rgb(255_255_255/0.12)]'
const PIN_BODY = `${PIN} bg-white dark:bg-[#111420]`

/** The floating column header — floatHead pins the scroll box itself under
 *  the banner while the page scrolls, and these cells pin natively to the
 *  box's top edge while the rows scroll inside. No header cell spans rows —
 *  row 1 is a group band holding only "Payments" (colSpan is safe), row 2
 *  carries every column's label. Pinned cells carry the band's solid tint
 *  so rows can't bleed through; the Room · Client cell pins on the left
 *  too, so it rides above both. */
const HEAD_BG = 'bg-[#f1f5f9] dark:bg-[#171c2e]'
const H1 = `sticky top-0 z-[2] ${HEAD_BG}`
const H2 = `sticky top-8 z-[2] ${HEAD_BG}`
const H_PIN = `sticky left-0 top-8 z-[3] ${HEAD_BG} shadow-[inset_-1px_0_0_rgb(15_23_42/0.12)] dark:shadow-[inset_-1px_0_0_rgb(255_255_255/0.12)]`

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
  /** Money received inside the period — positive payment legs plus a deposit
   *  the booking was created with. Refund legs stay out (they're money the
   *  till handed back, not money in) but still settle the balance below. */
  received: number
  /** The period's payments, each paired with the slip it issued — a channel
   *  cell lists its own money lines so a receipt rides under its amount
   *  (a deposit carries none). Zero-amount markers print nothing. */
  payList: { method: PaymentMethod; label: string; amount: number; receipt: string; /** Stamped after checkout — settles a previous credit; lists red. */ settle: boolean }[]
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
  /** The dates the owed credit spans — the unpaid stretch of the bill,
   *  from the day the charges outran the settled money to the stay's out
   *  date (or period end). */
  creditWin: { from: Date; to: Date } | null
}

/** A table line — either a stay's ledger row, or a room with nothing live
 *  to show at its position (kept so every room shows, like the sheet's list).
 *  `stays` is how many stays the room hosted in the period — repeated on each
 *  of its stay rows so a row reads its room's turnover; loose stays count 1.
 *  `repeat` marks an earlier entry of a multi-stay room — it lists at the
 *  bottom of the sheet with stars counting the room's entries (latest
 *  first), while the room's latest stay keeps its live position. A room
 *  whose stays all checked out drops every entry to the bottom instead, so
 *  its live position reads empty and ready for the next entry. */
type Line =
  | { kind: 'stay'; s: StayRow; stays: number; repeat?: { n: number; of: number } }
  | { kind: 'room'; room: Room; occ?: Booking }

/** Where a free room's cell lands — the receptionist checks a client in, the
 *  manager opens a new booking; company roles have no desk flow to jump to. */
const checkinDest = (me: Employee) =>
  me.role === 'branch_receptionist'
    ? `${homePath(me)}/register-client/check-in`
    : me.role === 'branch_manager'
      ? `${homePath(me)}/branch-transactions/new`
      : null

export default function RoomReport(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <RoomReportBody {...props} />
    </SheetBoundary>
  )
}

function RoomReportBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, sessionLabel, sessionFilter, staffFilter, forStaff, from, to, inRange, overlaps, rangeText, profile , tillsApi } = useReportRange(me, branch)
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch, activity_from: fromISO, activity_to: toISO }), [branch, fromISO, toISO])
  /** Live stays ride along unbounded — a room must still read occupied when
   *  its stay predates the window and moved no money inside it. */
  const activeStays = useApi(() => bnb.bookings({ active: '1', limit: 500, branch }), [branch])
  const rooms = useApi(() => bnb.rooms({ branch }), [branch])
  const expenses = useApi(() => bnb.expenses({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const corrections = useApi(() => bnb.paymentCorrections({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])

  const roomById = useMemo(() => new Map((rooms.data ?? []).map((r) => [r.id, r])), [rooms.data])
  /** A room's card price — the day-rest flat rate when the stay is one. */
  const listed = (room: number | null | undefined, dayRest = false) => {
    const r = room != null ? roomById.get(room) : undefined
    return r ? Number(dayRest ? (r.day_rest_price ?? r.price) : r.price) : undefined
  }

  /** Withdrawals folded into cash — the branch's "count withdrawals as cash"
   *  switch. Off, the channel keeps its own column below. */
  const wdCash = withdrawalAsCash(profile)

  const report = useMemo(() => {
    /** Period-touched stays plus every live booking — the activity window can
     *  drop an occupied stay that predates the period and moved no money in
     *  it, but its room must still read occupied. */
    const all = [...new Map([...(bookings.data ?? []), ...(activeStays.data ?? [])].map((b) => [b.id, b])).values()]
    /** A stay lists on the day it STARTED — an overnight check-in departing
     *  inside the window belongs to the day it opened, like a till session,
     *  so a one-day pick doesn't list the previous evening's entries. One
     *  exception: a stay still OCCUPYING its room lists whenever its booked
     *  span covers the pick — the guest is physically in the room through
     *  it, so the room's line shows the stay rather than an empty
     *  "Occupied" cell. Money filed inside the window on an older stay
     *  still lists via `moneyed`. */
    const live = all.filter(
      (b) => b.status !== 'cancelled' && forStaff(b.created_by) && (inRange(b.start) || (b.status === 'occupied' && overlaps(b.start, b.end))),
    )
    /** Stays outside `live` whose money still filed inside the window — an
     *  overlapping stay's settlement or advance landed in the till, so the
     *  room's ledger lists it too (a cancelled booking's real receipts count
     *  the same). A stay dated wholly outside the period lists only when one
     *  of its in-window legs settles a previous credit — stamped after the
     *  stay's real checkout — so a collected debt always shows under the
     *  channel that took it. */
    const stayIds = new Set(live.map((b) => b.id))
    /** Payments a correction in the period re-filed (moved paid/recorded
     *  stamp) — the desk deliberately moved this money into the session, so
     *  its room lists on the report even when the stay's own dates sit
     *  outside the pick. Plain in-window filings on out-of-period stays
     *  still don't pull a row — a back-dated entry's stay stays off. */
    const refiled = new Set(
      (corrections.data ?? [])
        .filter((c) => c.changes.created_at != null || c.changes.paid_at != null)
        .map((c) => c.payment),
    )
    /** Money filed by the picked member pulls another member's booking into
     *  their view — the row then shows only that member's own legs. */
    const moneyed = all.filter(
      (b) =>
        !stayIds.has(b.id) &&
        (b.payments ?? []).some((p) => moneyIn(p) && inRange(fileTime(p)) && forStaff(p.created_by)) &&
        (overlaps(b.start, b.actual_end ?? b.end) ||
          (b.payments ?? []).some((p) => refiled.has(p.id) && inRange(fileTime(p))) ||
          (b.actual_end != null &&
            (b.payments ?? []).some(
              (p) => moneyIn(p) && inRange(fileTime(p)) && forStaff(p.created_by) && payTime(p) > b.actual_end!,
            ))),
    )
    const ledger = [...live, ...moneyed]
    /** Non-commission spending paid in the period — the Expense stat. */
    const spends = (expenses.data ?? []).filter(
      (e) => e.category !== 'commission' && e.payment_status === 'paid' && inRange(e.created_at) && forStaff(e.created_by),
    )
    const rows: StayRow[] = ledger.map((b) => {
      /** Money filed inside the period — nulled payments count as no money.
       *  Buckets on the filing stamp (`created_at`), the till's own rule.
       *  `paysIn` holds the legs the till counts as received; refund legs
       *  (money handed back) stay out of the channel figures and Total but
       *  still feed the balance so a refund re-opens what the guest owes. */
      const pays = (b.payments ?? []).filter((p) => !p.voided_at && inRange(fileTime(p)) && forStaff(p.created_by))
      const paysIn = pays.filter(moneyIn)
      const refunds = sum(pays.filter(refundLeg).map((p) => Number(p.amount)))
      /** Settled before the period — earlier payments plus the deposit when the
       *  booking itself predates the window. */
      const payBefore =
        sum((b.payments ?? []).filter((p) => !p.voided_at && new Date(fileTime(p)) < from && forStaff(p.created_by)).map((p) => Number(p.amount))) +
        (new Date(b.created_at) < from ? Number(b.deposit ?? 0) : 0)
      /** Deposit received inside the period — money in though it has no channel. */
      const depositIn = Number(b.deposit ?? 0) > 0 && inRange(b.created_at) ? Number(b.deposit) : 0
      const chanSum = (...ms: PaymentMethod[]) => sum(paysIn.filter((p) => ms.includes(p.method)).map((p) => Number(p.amount)))
      const eBefore = earnedAt(b, from, listed)
      const eTo = earnedAt(b, to, listed)
      const received = sum(paysIn.map((p) => Number(p.amount))) + depositIn
      const closing = eTo - payBefore - received - refunds
      /** Post-checkout payments inside the period — credit being repaid. */
      const repaid = b.actual_end == null ? [] : paysIn.filter((p) => payTime(p) > b.actual_end!)
      return {
        b,
        room: b.room != null ? roomById.get(b.room) : undefined,
        ckey: clientKey(b),
        opening: eBefore - payBefore,
        earnedIn: eTo - eBefore,
        beforePay: eTo - payBefore,
        chans: { cash: chanSum(...(wdCash ? ['cash', 'withdrawal'] as PaymentMethod[] : ['cash'] as PaymentMethod[])), mpesa: chanSum('mpesa'), visa: chanSum('visa'), bank: chanSum('bank'), withdrawal: chanSum('withdrawal') },
        received,
        /** Each payment keeps its slip — number plus reference when noted —
         *  so the table pairs money with its receipt instead of a loose list.
         *  Zero-amount markers (pay-later) print nothing, so they list none. */
        payList: pays
          .filter((p) => Number(p.amount) > 0)
          .map((p) => ({
            method: p.method,
            label: p.method_label,
            amount: Number(p.amount),
            receipt: p.receipt_number ? (p.reference ? `${p.receipt_number} ${p.reference}` : p.receipt_number) : '',
            settle: b.actual_end != null && payTime(p) > b.actual_end,
          })),
        closing,
        advIn:
          sum(pays.filter((p) => p.prepayment).map((p) => Number(p.amount))) + depositIn,
        creditPaid: sum(repaid.map((p) => Number(p.amount))),
        used: advanceUsed(b, from, to, listed),
        credit: Math.max(0, closing),
        creditWin: closing > 0 ? creditWindow(b, payBefore + received + refunds, to, listed) : null,
      }
    })
    /** Who holds each room right now — an occupied room's cell opens that
     *  client's portal; a free one routes to check-in. */
    const occByRoom = new Map(
      all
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
    /** Every room appears at its live position — its latest stay, or an
     *  empty line while it holds none. A multi-stay room's earlier entries
     *  collect in `repeats` and list at the bottom of the sheet, starred —
     *  the most recent of them first. A room holding nobody now, whose
     *  latest entry already checked out, keeps the empty line at its
     *  position instead — ready for the next entry — and drops every stay
     *  to the bottom with the other past entries. */
    const repeats: Extract<Line, { kind: 'stay' }>[] = []
    const lines: Line[] = (rooms.data ?? [])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .flatMap((room): Line[] => {
        const rs = byRoom.get(room.id)
        const occ = occByRoom.get(room.id)
        if (!rs?.length) return [{ kind: 'room' as const, room, occ }]
        if (!occ && rs[rs.length - 1].b.status !== 'reserved') {
          rs.forEach((s, i) => repeats.push({
            kind: 'stay' as const, s, stays: rs.length,
            ...(rs.length > 1 ? { repeat: { n: i + 1, of: rs.length } } : {}),
          }))
          return [{ kind: 'room' as const, room }]
        }
        rs.slice(0, -1).forEach((s, i) => repeats.push({ kind: 'stay' as const, s, stays: rs.length, repeat: { n: i + 1, of: rs.length } }))
        return [{ kind: 'stay' as const, s: rs[rs.length - 1], stays: rs.length }]
      })
    repeats.sort((x, y) => +new Date(y.s.b.start) - +new Date(x.s.b.start))
    lines.push(...loose.map((s): Line => ({ kind: 'stay' as const, s, stays: 1 })), ...repeats)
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
  }, [bookings.data, activeStays.data, rooms.data, expenses.data, corrections.data, fromD, toD, fromISO, toISO, staffFilter.selected, wdCash])

  /** Period length in days — nights sold ÷ room-nights available = occupancy. */
  const days = Math.max(1, Math.round((+new Date(`${toD}T00:00:00`) - +new Date(`${fromD}T00:00:00`)) / 86400000) + 1)
  const occupancy = report.rows.length && rooms.data?.length ? Math.round((report.nights / (rooms.data.length * days)) * 100) : 0
  /** Sales split — billed share of stays carrying referral commission vs not. */
  const commPct = report.billed ? Math.round((report.billedComm / report.billed) * 100) : 0

  const ready = Boolean(bookings.data && activeStays.data && rooms.data && expenses.data)
  const error = bookings.error || activeStays.error || rooms.error || expenses.error
  const loading = (bookings.loading || activeStays.loading || rooms.loading || expenses.loading) && !ready

  const viewTotal = (pick: (r: StayRow) => number) => sum(report.rows.map(pick))
  /** The footer's Source · Comm. split — each referred row prints either a
   *  due or a paid figure, so the footer counts and sums both buckets. */
  const comms = report.rows.reduce(
    (acc, r) => {
      const v = r.b.referral
      if (!v) return acc
      const due = Math.max(0, Number(v.matured) - Number(v.paid_out))
      if (due > 0) { acc.dueCount += 1; acc.dueAmt += due }
      else { acc.paidCount += 1; acc.paidAmt += Number(v.paid_out) }
      return acc
    },
    { dueCount: 0, dueAmt: 0, paidCount: 0, paidAmt: 0 },
  )
  /** Channel columns — a money channel switched off in branch settings drops
   *  out of the table; 'other' and 'later' money still lands inside Total.
   *  Each column carries the payment methods it collects — withdrawal joins
   *  cash when the branch counts it there, else it holds its own column
   *  while the channel is switched on. */
  const chans = ([
    { key: 'cash' as const, label: 'Cash', hue: CH_HUE.cash, ms: (wdCash ? ['cash', 'withdrawal'] : ['cash']) as PaymentMethod[] },
    { key: 'visa' as const, label: 'Card', hue: CH_HUE.visa, ms: ['visa'] as PaymentMethod[] },
    { key: 'mpesa' as const, label: 'M-Pesa', hue: CH_HUE.mpesa, ms: ['mpesa'] as PaymentMethod[] },
    { key: 'bank' as const, label: 'Bank', hue: CH_HUE.bank, ms: ['bank'] as PaymentMethod[] },
    { key: 'withdrawal' as const, label: 'Withdrawal', hue: CH_HUE.withdrawal, ms: ['withdrawal'] as PaymentMethod[] },
  ]).filter((c) => c.key === 'withdrawal' ? methodOn(profile, 'withdrawal') && !wdCash : methodOn(profile, c.key) || (c.key === 'cash' && wdCash))

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} onRefresh={() => { bookings.reload(); activeStays.reload(); rooms.reload(); expenses.reload(); corrections.reload(); tillsApi.reload() }} ready={ready} title="Room stay report" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} staffFilter={staffFilter} rangeText={rangeText} landscape />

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
              sub={`${scope ? `${scope} · ` : ''}${rangeText}`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
              className="sticky top-16 z-10"
            />
            {!report.lines.length ? (
              <div className="p-5">
                <Empty t={t} icon={DoorOpen} title="No rooms or stays" text="Every room lists here — its stays in the period, or an empty line while it holds none." />
              </div>
            ) : (
              <ListTable className="sheet-scroll" floatHead>
                <table className="w-full min-w-[112rem] border-collapse text-left text-[11px]">
                  <thead className={`sticky top-0 z-[2] ${HEAD_BG}`}>
                    <tr className="h-8 bg-slate-100/90 dark:bg-white/[0.06]">
                      <th colSpan={9} className={`${TH} ${H1}`} />
                      <th colSpan={chans.length + 1} className={`${TH} ${H1} text-center ${t.muted}`}>Payments</th>
                      <th colSpan={6} className={`${TH} ${H1}`} />
                    </tr>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} ${H2} w-8 text-center ${t.muted}`}>#</th>
                      <th className={`${TH} ${H_PIN} ${t.muted}`}>Room · Client</th>
                      <th className={`${TH} ${H2} ${t.muted}`}>Source · Comm.</th>
                      <th className={`${TH} ${H2} ${t.muted}`}>Dates</th>
                      <th className={`${TH} ${H2} text-right ${t.muted}`}>Stays</th>
                      <th className={`${TH} ${H2} text-right ${t.muted}`}>Nights</th>
                      <th className={`${TH} ${H2} text-right ${TXT.slate}`}>Rate</th>
                      <th className={`${TH} ${H2} text-right ${TXT.teal}`}>Invoiced</th>
                      <th className={`${TH} ${H2} text-right ${t.muted}`}>Opening</th>
                      {chans.map((c) => (
                        <th key={c.key} className={`${TH} ${H2} text-right ${TXT[c.hue]}`}>{c.label}</th>
                      ))}
                      <th className={`${TH} ${H2} text-right ${TXT.emerald}`}>Total</th>
                      <th className={`${TH} ${H2} text-right ${t.muted}`}>Before pay</th>
                      <th className={`${TH} ${H2} text-right ${t.muted}`}>Closing</th>
                      <th className={`${TH} ${H2} text-right ${TXT.emerald}`}>Adv. in</th>
                      <th className={`${TH} ${H2} text-right ${TXT.emerald}`}>Credit paid</th>
                      <th className={`${TH} ${H2} text-right ${TXT.violet}`}>Adv. used</th>
                      <th className={`${TH} ${H2} text-right ${TXT.rose}`}>Credit owed</th>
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
                        const status = occ ? 'Occupied' : line.room.status !== 'active' ? line.room.status_label : 'Empty'
                        return (
                          <tr key={`room-${line.room.id}`} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                            <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                            <td className={`${TD} ${PIN_BODY}`}>
                              <CellLink to={occ ? clientDest(me, clientKey(occ)) : checkinDest(me)} title={occ ? 'Open client portal' : 'Check in a client'} className="text-xs font-semibold">{line.room.name}</CellLink>
                              {occ && (
                                <>
                                  <span className={`text-xs ${t.muted}`}> — </span>
                                  <CellLink to={clientDest(me, clientKey(occ))} title="Open client portal" className="text-xs font-medium">{occ.guest_name}</CellLink>
                                </>
                              )}
                              <span className={`block text-[10px] ${t.muted}`}>
                                {[line.room.type_label, status, occ && (occ.guest_phone || occ.guest_email)].filter(Boolean).join(' · ')}
                              </span>
                            </td>
                            {Array.from({ length: 14 + chans.length }, (_, k) => (
                              <td key={k} className={`${TD} ${k >= 2 ? 'text-right' : ''}`}>{dash}</td>
                            ))}
                          </tr>
                        )
                      }
                      const r = line.s
                      const b = r.b
                      const v = b.referral
                      const commDue = v ? Math.max(0, Number(v.matured) - Number(v.paid_out)) : 0
                      /** The room cell opens the room itself, the guest cell
                       *  this stay's client — every line keeps its client's
                       *  name on show, even a departed one's. When the guest
                       *  has left, the sub-line adds the room's live state
                       *  (Empty, or Occupied when a later stay holds it). */
                      const [rowBg, edge, pinBg] = rowTint(r)
                      const occNow = r.room ? report.occByRoom.get(r.room.id) : undefined
                      const guestIn = r.room == null || occNow?.id === b.id
                      const roomNow = r.room == null ? null : occNow ? 'Occupied' : r.room.status !== 'active' ? r.room.status_label : 'Empty'
                      return (
                        <tr key={b.id} className={rowBg}>
                          <td className={`${TD} text-center font-semibold ${t.muted} ${edge}`}>{i + 1}</td>
                          <td className={`${TD} ${PIN} ${pinBg}`}>
                            <CellLink to={roomDest(me, r.room?.id)} title="Open room" className="text-xs font-semibold">{b.room_name ?? r.room?.name ?? '—'}</CellLink>
                            <span className={`text-xs ${t.muted}`}> — </span>
                            <CellLink to={clientDest(me, r.ckey)} title="Open client portal" className="text-xs font-medium">{b.guest_name}</CellLink>
                            <span className={`block text-[10px] ${t.muted}`}>
                              {[r.room?.type_label, b.status_label, b.guest_phone || b.guest_email, !guestIn && roomNow].filter(Boolean).join(' · ') || '—'}
                            </span>
                          </td>
                          <td className={TD}>
                            {v ? (
                              <>
                                <CellLink to={referralDest(me, v.id)} title={`Open voucher ${v.voucher_code}`} className="text-xs font-medium">{v.referrer_name}</CellLink>
                                <span className="block text-[10px]">
                                  <span className={`font-semibold ${TXT.fuchsia}`}>{formatMoney(Number(v.commission))}</span>
                                  <span className={t.muted}> · {commDue > 0 ? `due ${formatMoney(commDue)}` : `paid ${formatMoney(Number(v.paid_out))}`}</span>
                                </span>
                              </>
                            ) : (
                              'Direct'
                            )}
                          </td>
                          <td className={`${TD} whitespace-nowrap`}>
                            <span className="block"><span className={`inline-block w-7 font-semibold ${TXT.emerald}`}>In</span>{formatDate(b.start)}</span>
                            <span className="block"><span className={`inline-block w-7 font-semibold ${TXT.rose}`}>Out</span>{formatDate(b.actual_end ?? b.end)}</span>
                          </td>
                          <td className={`${TD} text-right`}>
                            <span className="block font-medium">{line.stays}</span>
                            {line.repeat ? (
                              <span className="block whitespace-nowrap text-[10px] font-semibold text-amber-500 dark:text-amber-400" title={`${line.repeat.of} entries in this room this period — this is entry ${line.repeat.n}`}>
                                {'★'.repeat(line.repeat.of)} <span className="text-amber-600 dark:text-amber-400">entry {line.repeat.n}/{line.repeat.of}</span>
                              </span>
                            ) : line.stays > 1 ? (
                              <span className="block whitespace-nowrap text-[10px] font-normal text-amber-500 dark:text-amber-400" title={`${line.stays} entries in this room this period — this is the latest`}>
                                {'★'.repeat(line.stays)} <span className="text-amber-600 dark:text-amber-400">latest</span>
                              </span>
                            ) : null}
                            {b.kind !== 'stay' && <span className={`block text-[10px] font-normal ${t.muted}`}>{b.kind_label}</span>}
                          </td>
                          <td className={`${TD} text-right`}>{b.nights}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.slate}`}>{formatMoney(Number(b.nightly))}</td>
                          <td className={`${TD} text-right`}>
                            <span className={`font-semibold ${TXT.teal}`}>{formatMoney(Number(b.bill))}</span>
                            <span className={`block text-[10px] font-normal ${t.muted}`}>{b.tax_reference || 'not invoiced'}</span>
                          </td>
                          <td className={`${TD} text-right`}>{bal(r.opening)}</td>
                          {chans.map((c) => {
                            const slips = r.payList.filter((p) => c.ms.includes(p.method))
                            return (
                              <td key={c.key} className={`${TD} text-right`}>
                                {slips.length
                                  ? slips.map((p, k) => (
                                      <span key={k} className="block">
                                        <span className={`font-semibold ${p.settle ? TXT.rose : TXT[c.hue]}`}>{formatMoney(p.amount)}</span>
                                        {p.settle && <span className={`ml-1 text-[9px] font-bold uppercase ${TXT.rose}`} title="Settled a previous credit">credit</span>}
                                        {p.receipt && <span className={`block font-mono text-[10px] font-normal ${t.muted}`}>{p.receipt}</span>}
                                      </span>
                                    ))
                                  : dash}
                              </td>
                            )
                          })}
                          <td className={`${TD} text-right`}>
                            {money(r.received, 'emerald')}
                            {r.payList.filter((p) => !chans.some((c) => c.ms.includes(p.method))).map((p, k) => (
                              <span key={k} className="block text-[10px]">
                                <span className={`font-semibold ${p.settle ? TXT.rose : TXT.violet}`}>{formatMoney(p.amount)}</span>
                                {p.settle && <span className={`ml-1 text-[9px] font-bold uppercase ${TXT.rose}`} title="Settled a previous credit">credit</span>}
                                <span className={`block font-mono font-normal ${t.muted}`}>{[p.label, p.receipt].filter(Boolean).join(' · ')}</span>
                              </span>
                            ))}
                          </td>
                          <td className={`${TD} text-right`}>{bal(r.beforePay)}</td>
                          <td className={`${TD} text-right`}>{bal(r.closing)}</td>
                          <td className={`${TD} text-right`}>{money(r.advIn, 'emerald')}</td>
                          <td className={`${TD} text-right`}>{money(r.creditPaid, 'emerald')}</td>
                          <td className={`${TD} text-right`}>{money(r.used, 'violet')}</td>
                          <td className={`${TD} text-right`}>
                            {money(r.credit, 'rose')}
                            {r.creditWin && (
                              <span className={`block whitespace-nowrap text-[10px] font-normal ${t.muted}`}>
                                unpaid {shortD(r.creditWin.from)} → {shortD(r.creditWin.to)}
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                      <td className={`border-r ${GRID} px-2 py-2.5`} />
                      {/* The label pins only over the body's one pinned column —
                       *  spanning further would swallow the first totals as the
                       *  sheet scrolls beneath it. */}
                      <td className={`border-r ${GRID} ${PIN} bg-slate-200 px-2 py-2.5 dark:bg-slate-900`}>
                        Total — {report.rows.length} {report.rows.length === 1 ? 'stay' : 'stays'}
                        <span className="block text-[10px] font-normal text-fuchsia-700 dark:text-fuchsia-300">comm. {formatMoney(viewTotal((r) => (r.b.referral ? Number(r.b.referral.commission) : 0)))}</span>
                      </td>
                      <td className={`border-r ${GRID} px-2 py-2.5`}>
                        {comms.dueCount + comms.paidCount > 0 ? (
                          <>
                            <span className="block whitespace-nowrap text-[10px] font-normal">
                              <span className="font-semibold text-fuchsia-700 dark:text-fuchsia-300">{comms.dueCount} due</span>
                              <span className="text-slate-500 dark:text-slate-400"> · {formatMoney(comms.dueAmt)}</span>
                            </span>
                            <span className="block whitespace-nowrap text-[10px] font-normal">
                              <span className="font-semibold text-emerald-700 dark:text-emerald-300">{comms.paidCount} paid</span>
                              <span className="text-slate-500 dark:text-slate-400"> · {formatMoney(comms.paidAmt)}</span>
                            </span>
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className={`border-r ${GRID} px-2 py-2.5`} />
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.rows.length}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{viewTotal((r) => r.b.nights)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.slate}`}>{formatMoney(viewTotal((r) => Number(r.b.nightly)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.teal}`}>
                        {formatMoney(viewTotal((r) => Number(r.b.bill)))}
                        <span className="block text-[10px] font-normal text-teal-700 dark:text-teal-300">charged {formatMoney(viewTotal((r) => r.earnedIn))}</span>
                      </td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{bal(viewTotal((r) => r.opening))}</td>
                      {chans.map((c) => (
                        <td key={c.key} className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[c.hue]}`}>{formatMoney(viewTotal((r) => r.chans[c.key]))}</td>
                      ))}
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.received))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{bal(viewTotal((r) => r.beforePay))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{bal(viewTotal((r) => r.closing))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.advIn))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.creditPaid))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(viewTotal((r) => r.used))}</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(viewTotal((r) => r.credit))}</td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
            {!!report.rows.length && (
              <p className={`flex items-center justify-end gap-3 border-t ${GRID} px-4 py-2.5 text-[11px]`}>
                <span className="mr-auto inline-flex items-center gap-3">
                  <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-rose-300 dark:bg-rose-500/50" /><span className={t.muted}>balance due</span></span>
                  <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-300 dark:bg-emerald-500/50" /><span className={t.muted}>excess — advance held</span></span>
                  <span className="inline-flex items-center gap-1"><span className="text-[10px] leading-none text-amber-500 dark:text-amber-400">★★</span><span className={t.muted}>multi-stay room — stars count the period's entries; earlier entries and checked-out stays list at the bottom (latest first), the room keeps an empty line</span></span>
                </span>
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
            <CorrectionsPanel t={t} me={me} rows={(corrections.data ?? []).filter((c) => forStaff(c.corrected_by))} multi={scope === 'All branches'} />
          </SheetFrame>
        </>
      )}
    </>
  )
}

/** Row tinting — a client still owing at period end paints the whole line
 *  red; one who overpaid (excess held as advance) paints it green; every
 *  other stay keeps the plain stripe (a multi-stay room carries stars for
 *  its entry count instead, and its earlier entries list at the bottom).
 *  Returns [row, index-cell, pinned-cell] classes — the index cell carries a
 *  coloured edge bar so the mark reads at a glance, and the pinned cell
 *  needs a solid match so cells scrolling beneath it can't bleed through. */
const rowTint = (r: StayRow): readonly [string, string, string] =>
  r.credit > 0
    ? ['bg-rose-100/70 hover:bg-rose-200/70 dark:bg-rose-500/20 dark:hover:bg-rose-500/30', 'border-l-4 border-l-rose-500 dark:border-l-rose-400', 'bg-rose-100 dark:bg-[#3b1a2a]']
    : r.closing < 0
      ? ['bg-emerald-100/70 hover:bg-emerald-200/70 dark:bg-emerald-500/20 dark:hover:bg-emerald-500/30', 'border-l-4 border-l-emerald-500 dark:border-l-emerald-400', 'bg-emerald-100 dark:bg-[#1a3b2a]']
      : ['odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]', '', 'bg-white dark:bg-[#111420]']

/** Compact day-month for the credit window's sub-line — the window holds
 *  Dates, not ISO strings, so `fmtD` doesn't apply. */
const shortD = (d: Date) => d.toLocaleDateString([], { day: 'numeric', month: 'short' })

/** A signed ledger balance — owed amounts in rose, money the house holds for
 *  the guest parenthesised in emerald, a settled line left as a dash. */
function bal(v: number) {
  return v > 0
    ? <span className={`font-semibold ${TXT.rose}`}>{formatMoney(v)}</span>
    : v < 0
      ? <span className={`font-semibold ${TXT.emerald}`}>({formatMoney(-v)})</span>
      : <span className="text-slate-300 dark:text-slate-600">—</span>
}
