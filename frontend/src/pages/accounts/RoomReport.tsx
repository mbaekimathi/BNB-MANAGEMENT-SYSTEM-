import { Banknote, BedDouble, CalendarCheck, CreditCard, DoorOpen, HandCoins, TrendingUp, Users } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Empty, ErrorNote, Loading, Panel, Pill, Stat, StatGroup, StatPair, type Tone } from '../../components/hr/ui'
import { bnb, clientKey, methodOn, type Booking, type PaymentMethod } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  CH_HUE, CellLink, CorrectionsPanel, GRID, GUEST_HUES, RangePanel, SOFT, SheetBoundary, SheetFrame, SheetHead, TD, ListTable, TH, TXT,
  advanceUsed, clientDest, downloadCsv, esc, initials, money, payTime, referralDest, roomDest, sum, useReportRange,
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
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, overlaps, profile } = useReportRange(me, branch)
  // Bookings stay unbounded — the referral→room map covers payouts landing on
  // stays outside the period. Expenses are period-bounded server-side.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch }), [branch])
  const rooms = useApi(() => bnb.rooms({ branch }), [branch])
  const expenses = useApi(() => bnb.expenses({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  const corrections = useApi(() => bnb.paymentCorrections({ branch, from: fromISO, to: toISO }), [branch, fromISO, toISO])
  /** Grouping — rows per room, or the same period's stays per client. */
  const [view, setView] = useState<'room' | 'client'>('room')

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
    /** Referral id → client — the same payouts attributed per guest. */
    const payoutClient = new Map(
      (bookings.data ?? [])
        .filter((b) => b.referral)
        .map((b) => [b.referral!.id, clientKey(b)]),
    )
    /** The metric block both groupings share — rows differ only in what a
     *  stay groups under: the room it slept in, or the client who booked it. */
    const aggregate = (stays: Booking[]) => {
      const pays = stays.flatMap((b) => (b.payments ?? []).filter((p) => inRange(payTime(p))))
      const by = (...ms: PaymentMethod[]) => sum(pays.filter((p) => ms.includes(p.method)).map((p) => Number(p.amount)))
      const paid = sum(stays.map((b) => Number(b.deposit ?? 0))) + sum(pays.map((p) => Number(p.amount)))
      /** Post-checkout payments on a stay — money filed after the guest left
       *  settles the balance they went out owing (the credit). */
      const repaid = (b: Booking) =>
        b.actual_end == null ? [] : (b.payments ?? []).filter((p) => !p.voided_at && payTime(p) > b.actual_end!)
      /** Who sent the group's guests — deduped referral vouchers for linking. */
      const refs = [...new Map(stays.filter((b) => b.referral).map((b) => [b.referral!.id, b.referral!])).values()]
      return {
        stays: stays.length,
        nights: sum(stays.map((b) => b.nights)),
        billed: sum(stays.map((b) => Number(b.bill))),
        cash: by('cash'),
        mpesa: by('mpesa'),
        visa: by('visa'),
        bank: by('bank'),
        other: by('other'),
        paid,
        /** Matured commission still owed to the stays' referrers — payable, not yet deducted. */
        commissionDue: sum(stays.map((b) => (b.referral ? Math.max(0, Number(b.referral.matured) - Number(b.referral.paid_out)) : 0))),
        /** Advances received in the period — prepayments collected on
         *  reservations plus deposits on bookings created in it; the same
         *  "advances in" money the flow report counts on its Sales line. */
        advIn: sum(stays.map((b) =>
          sum((b.payments ?? []).filter((p) => p.prepayment && !p.voided_at && inRange(payTime(p))).map((p) => Number(p.amount))) +
          (Number(b.deposit ?? 0) > 0 && inRange(b.created_at) ? Number(b.deposit) : 0),
        )),
        /** Advance held — settled money ahead of the nights slept. */
        advance: sum(stays.map((b) => Number(b.held))),
        /** Advance utilised — earlier money earned by this period's nights;
         *  not a new sale, the collections already counted when it moved. */
        used: sum(stays.map((b) => advanceUsed(b, from, to, listed))),
        /** Credit owed — nights slept still past what's settled. */
        credit: sum(stays.map((b) => Number(b.due))),
        /** Credits issued — the full balances the period's checked-out stays
         *  left owing: what's still out plus the slice already repaid since. */
        credits: sum(stays.map((b) => (b.actual_end == null ? 0 : Number(b.due) + sum(repaid(b).map((p) => Number(p.amount)))))),
        /** Credits paid — post-checkout repayments collected inside the period. */
        creditPaid: sum(stays.flatMap((b) => repaid(b).filter((p) => inRange(payTime(p)))).map((p) => Number(p.amount))),
        referrers: [...new Set(refs.map((v) => v.referrer_name))],
        refs,
        /** Each stay's agreed nightly rate in the period — deduped. */
        rates: [...new Set(stays.map((b) => Number(b.nightly)))],
        /** Expected income — booked nights × the agreed nightly rate. */
        expected: sum(stays.map((b) => b.nights * Number(b.nightly))),
      }
    }
    const rows = (rooms.data ?? [])
      .map((room) => {
        const stays = live.filter((b) => b.room === room.id && overlaps(b.start, b.end))
        /** Who's in the room right now — the name cell deep-links to their
         *  client portal; an empty room falls through to the room's own page. */
        const occ = live.find((b) => b.room === room.id && b.status === 'occupied')
        const agg = aggregate(stays)
        /** Referral commission paid out in the period — reported on its own
         *  column, never deducted from the client's paid amount. */
        const commission = sum(payouts.filter((e) => e.referral != null && payoutRoom.get(e.referral) === room.id).map((e) => Number(e.amount)))
        return {
          kind: 'room' as const,
          room,
          ckey: occ ? clientKey(occ) : null,
          ...agg,
          commission,
        }
      })
      .sort((a, b) => a.room.name.localeCompare(b.room.name, undefined, { numeric: true }))
    /** The same period grouped by guest — a stay with no room allocated yet
     *  still belongs to a client, so it counts here even without a room row. */
    const groups = new Map<string, { key: string; name: string; phone: string; email: string; stays: Booking[] }>()
    for (const b of live) {
      if (!overlaps(b.start, b.end)) continue
      const key = clientKey(b)
      const g = groups.get(key) ?? { key, name: b.guest_name, phone: b.guest_phone, email: b.guest_email, stays: [] }
      g.stays.push(b)
      groups.set(key, g)
    }
    const clientRows = [...groups.values()]
      .map((g) => {
        const agg = aggregate(g.stays)
        const commission = sum(payouts.filter((e) => e.referral != null && payoutClient.get(e.referral) === g.key).map((e) => Number(e.amount)))
        /** Rooms the client slept in — id/name pairs for linking, deduped. */
        const roomList = [...new Map(g.stays.filter((b) => b.room != null).map((b) => [b.room as number, b.room_name ?? `#${b.room}`])).entries()]
          .sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }))
        return {
          kind: 'client' as const,
          ...g,
          roomList,
          ...agg,
          commission,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
    return {
      rows,
      clientRows,
      occupied: rows.filter((r) => r.stays > 0).length,
      nights: sum(rows.map((r) => r.nights)),
      expected: sum(rows.map((r) => r.expected)),
      billed: sum(rows.map((r) => r.billed)),
      paid: sum(rows.map((r) => r.paid)),
      commissions: sum(payouts.map((e) => Number(e.amount))),
      commissionDue: sum(rows.map((r) => r.commissionDue)),
      credit: sum(rows.map((r) => r.credit)),
      creditRooms: rows.filter((r) => r.credit > 0).length,
      credits: sum(rows.map((r) => r.credits)),
      creditPaid: sum(rows.map((r) => r.creditPaid)),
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

  /** Rows under the active grouping — the table and its totals follow it. */
  const viewRows = view === 'client' ? report.clientRows : report.rows
  const viewTotal = (pick: (r: (typeof viewRows)[number]) => number) => sum(viewRows.map(pick))
  /** Channel columns — a money channel switched off in branch settings drops
   *  out of the table; the untoggled 'other' method has no column of its own. */
  const chans = ([
    { key: 'cash' as const, label: 'Cash', hue: CH_HUE.cash },
    { key: 'mpesa' as const, label: 'M-Pesa', hue: CH_HUE.mpesa },
    { key: 'visa' as const, label: 'Visa', hue: CH_HUE.visa },
    { key: 'bank' as const, label: 'Bank', hue: CH_HUE.bank },
  ]).filter((c) => methodOn(profile, c.key))

  function buildCsv() {
    const lines: string[] = []
    if (view === 'client') {
      lines.push(`Room summary report by client,${esc(fromD)} to ${esc(toD)}`)
      lines.push(['No', 'Client', 'Phone', 'Email', 'Rooms', 'Stays', 'Nights', 'Rate', 'Billed', ...chans.map((c) => c.label), 'Advance in', 'Advance used', 'Advance held', 'Collected', 'Referred by', 'Commission', 'Commission due', 'Credits', 'Credits paid', 'Credit'].map(esc).join(','))
      report.clientRows.forEach((r, i) => {
        lines.push([
          i + 1, r.name, r.phone, r.email, r.roomList.map(([, n]) => n).join(', '), r.stays, r.nights,
          r.rates.map((n) => n.toFixed(2)).join(', '), r.billed.toFixed(2), ...chans.map((c) => r[c.key].toFixed(2)),
          r.advIn.toFixed(2), r.used.toFixed(2), r.advance.toFixed(2), r.paid.toFixed(2), r.referrers.join(', '), r.commission.toFixed(2), r.commissionDue.toFixed(2),
          r.credits.toFixed(2), r.creditPaid.toFixed(2), r.credit.toFixed(2),
        ].map(esc).join(','))
      })
      lines.push(['Total', '', '', '', '', sum(report.clientRows.map((r) => r.stays)), sum(report.clientRows.map((r) => r.nights)), sum(report.clientRows.map((r) => sum(r.rates))).toFixed(2),
        sum(report.clientRows.map((r) => r.billed)).toFixed(2), ...chans.map((c) => sum(report.clientRows.map((r) => r[c.key])).toFixed(2)),
        sum(report.clientRows.map((r) => r.advIn)).toFixed(2), sum(report.clientRows.map((r) => r.used)).toFixed(2), sum(report.clientRows.map((r) => r.advance)).toFixed(2), sum(report.clientRows.map((r) => r.paid)).toFixed(2), '',
        sum(report.clientRows.map((r) => r.commission)).toFixed(2), sum(report.clientRows.map((r) => r.commissionDue)).toFixed(2),
        sum(report.clientRows.map((r) => r.credits)).toFixed(2), sum(report.clientRows.map((r) => r.creditPaid)).toFixed(2),
        sum(report.clientRows.map((r) => r.credit)).toFixed(2)].map(esc).join(','))
      lines.push('')
      lines.push(`Expected total (nights x agreed rate),${sum(report.clientRows.map((r) => r.expected)).toFixed(2)}`)
      lines.push(`Expenses paid in period (excl. commissions),${report.expenseCount},${report.expenses.toFixed(2)}`)
      downloadCsv(`room-report-by-client-${fromD}-to-${toD}.csv`, lines)
      return
    }
    lines.push(`Room summary report,${esc(fromD)} to ${esc(toD)}`)
    lines.push(['No', 'Room', 'Type', 'Status', 'Stays', 'Nights', 'Rate', 'Billed', ...chans.map((c) => c.label), 'Advance in', 'Advance used', 'Advance held', 'Collected', 'Referred by', 'Commission', 'Commission due', 'Credits', 'Credits paid', 'Credit'].map(esc).join(','))
    report.rows.forEach((r, i) => {
      lines.push([
        i + 1, r.room.name, r.room.type_label, r.room.status_label, r.stays, r.nights,
        r.rates.map((n) => n.toFixed(2)).join(', '), r.billed.toFixed(2), ...chans.map((c) => r[c.key].toFixed(2)),
        r.advIn.toFixed(2), r.used.toFixed(2), r.advance.toFixed(2), r.paid.toFixed(2), r.referrers.join(', '), r.commission.toFixed(2), r.commissionDue.toFixed(2),
        r.credits.toFixed(2), r.creditPaid.toFixed(2), r.credit.toFixed(2),
      ].map(esc).join(','))
    })
    lines.push(['Total', '', '', '', sum(report.rows.map((r) => r.stays)), report.nights, sum(report.rows.map((r) => sum(r.rates))).toFixed(2),
      report.billed.toFixed(2), ...chans.map((c) => sum(report.rows.map((r) => r[c.key])).toFixed(2)),
      sum(report.rows.map((r) => r.advIn)).toFixed(2), sum(report.rows.map((r) => r.used)).toFixed(2), sum(report.rows.map((r) => r.advance)).toFixed(2), report.paid.toFixed(2), '', report.commissions.toFixed(2), report.commissionDue.toFixed(2),
      report.credits.toFixed(2), report.creditPaid.toFixed(2), report.credit.toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push(`Expected total (nights x agreed rate),${report.expected.toFixed(2)}`)
    lines.push(`Expenses paid in period (excl. commissions),${report.expenseCount},${report.expenses.toFixed(2)}`)
    downloadCsv(`room-report-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title={view === 'client' ? 'Room summary report by client' : 'Room summary report'} me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { bookings.reload(); rooms.reload() }} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-5">
            <StatPair
              t={t} i={0}
              a={{ icon: BedDouble, label: 'Rooms', value: report.rows.length, hint: `${report.occupied} occupied` }}
              b={{ icon: CalendarCheck, label: 'Nights sold', value: report.nights, hint: `${occupancy}% occupancy` }}
            />
            <Stat t={t} i={1} icon={TrendingUp} label="Total sales" value={formatMoney(report.paid)} hint={`${formatMoney(report.billed)} billed · ${formatMoney(Math.max(0, report.billed - report.paid))} outstanding`} />
            <Stat t={t} i={2} icon={HandCoins} label="Commissions paid" value={formatMoney(report.commissions)} hint={`${formatMoney(report.commissionDue)} still due`} />
            <Stat t={t} i={3} icon={CreditCard} label="Credit owed" value={formatMoney(report.credit)} hint={`${report.creditRooms} rooms owing`} />
            <Stat t={t} i={4} icon={Banknote} label="Expenses" value={formatMoney(report.expenses)} hint={`${report.expenseCount} paid · excl. commissions`} />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={view === 'client' ? Users : BedDouble}
              title={view === 'client' ? 'Room summary — by client' : 'Room summary report'}
              sub={`${scope ? `${scope} · ` : ''}${formatDate(fromD)} — ${formatDate(toD)}`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            <div data-report-toolbar className={`flex flex-wrap items-center gap-2 border-b ${GRID} px-4 py-3 sm:px-5`}>
              <span className={`text-[11px] font-medium ${t.muted}`}>View by</span>
              {([['room', 'Room', BedDouble], ['client', 'Client', Users]] as const).map(([id, label, Icon]) => (
                <button
                  key={id} type="button" onClick={() => setView(id)}
                  className={`inline-flex h-9 items-center gap-1.5 px-3.5 text-xs font-semibold transition ${t.radius} ${view === id ? t.brandMark : `${t.chip} hover:brightness-95 dark:hover:brightness-125`}`}
                >
                  <Icon className="size-3.5" /> {label}
                </button>
              ))}
            </div>
            {!viewRows.length ? (
              <div className="p-5">
                {view === 'client' ? (
                  <Empty t={t} icon={Users} title="No clients in this period" text="Clients with stays overlapping the selected dates appear here." />
                ) : (
                  <Empty t={t} icon={DoorOpen} title="No rooms registered" text="Rooms appear here once the manager registers them." />
                )}
              </div>
            ) : (
              <ListTable>
                <table className={`sticky-col-2 w-full ${view === 'client' ? 'min-w-[76rem]' : 'min-w-[80rem]'} border-collapse text-left text-[11px]`}>
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                      {view === 'client' ? (
                        <>
                          <th className={`${TH} ${t.muted}`}>Client</th>
                          <th className={`${TH} ${t.muted}`}>Rooms</th>
                        </>
                      ) : (
                        <>
                          <th className={`${TH} ${t.muted}`}>Room</th>
                          <th className={`${TH} ${t.muted}`}>Type</th>
                          <th className={`${TH} ${t.muted}`}>Status</th>
                        </>
                      )}
                      <th className={`${TH} text-right ${t.muted}`}>Stays</th>
                      <th className={`${TH} text-right ${t.muted}`}>Nights</th>
                      <th className={`${TH} text-right ${TXT.slate}`}>Rate</th>
                      <th className={`${TH} text-right ${TXT.teal}`}>Billed</th>
                      {chans.map((c) => (
                        <th key={c.key} className={`${TH} text-right ${TXT[c.hue]}`}>{c.label}</th>
                      ))}
                      <th className={`${TH} text-right ${TXT.emerald}`}>Adv. in</th>
                      <th className={`${TH} text-right ${TXT.violet}`}>Adv. used</th>
                      <th className={`${TH} text-right ${TXT.green}`}>Advance</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Collected</th>
                      <th className={`${TH} ${t.muted}`}>Referred by</th>
                      <th className={`${TH} text-right ${TXT.fuchsia}`}>Commission</th>
                      <th className={`${TH} text-right ${TXT.amber}`}>Credits</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Credits paid</th>
                      <th className={`${TH} text-right ${TXT.rose}`}>Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewRows.map((r, i) => (
                      <tr key={r.kind === 'client' ? r.key : r.room.id} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                        <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                        {r.kind === 'client' ? (
                          <>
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
                            <td className={`${TD} text-xs font-semibold`}>
                              {r.roomList.length
                                ? r.roomList.map(([id, name]) => (
                                    <CellLink key={id} to={roomDest(me, id)} title="Open room" className="block whitespace-nowrap text-xs font-semibold">{name}</CellLink>
                                  ))
                                : <span className="text-slate-300 dark:text-slate-600">—</span>}
                            </td>
                          </>
                        ) : (
                          <>
                            <td className={`${TD} text-xs font-semibold`}>
                              <CellLink to={r.ckey ? clientDest(me, r.ckey) : roomDest(me, r.room.id)} title={r.ckey ? 'Open client portal' : 'Open room'} className="text-xs font-semibold">{r.room.name}</CellLink>
                              {scope === 'All branches' && <span className={`block text-[10px] font-normal ${t.muted}`}>{r.room.branch_name}</span>}
                            </td>
                            <td className={`${TD} font-medium`}>{r.room.type_label}</td>
                            <td className={TD}><Pill tone={ROOM_TONE[r.room.status] ?? 'slate'}>{r.room.status_label}</Pill></td>
                          </>
                        )}
                        <td className={`${TD} text-right`}>{r.stays || <span className="text-slate-300 dark:text-slate-600">—</span>}</td>
                        <td className={`${TD} text-right`}>{r.nights || <span className="text-slate-300 dark:text-slate-600">—</span>}</td>
                        <td className={`${TD} text-right`}>
                          {r.rates.length
                            ? r.rates.map((n) => <span key={n} className={`block font-semibold ${TXT.slate}`}>{formatMoney(n)}</span>)
                            : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                        <td className={`${TD} text-right`}>{money(r.billed, 'teal')}</td>
                        {chans.map((c) => (
                          <td key={c.key} className={`${TD} text-right`}>{money(r[c.key], c.hue)}</td>
                        ))}
                        <td className={`${TD} text-right`}>{money(r.advIn, 'emerald')}</td>
                        <td className={`${TD} text-right`}>{money(r.used, 'violet')}</td>
                        <td className={`${TD} text-right`}>{money(r.advance, 'green')}</td>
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
                        <td className={`${TD} text-right`}>{money(r.credits, 'amber')}</td>
                        <td className={`${TD} text-right`}>{money(r.creditPaid, 'emerald')}</td>
                        <td className={`${TD} text-right`}>{money(r.credit, 'rose')}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                      {view === 'client' ? (
                        <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={3}>Total — {viewRows.length} {viewRows.length === 1 ? 'client' : 'clients'}</td>
                      ) : (
                        <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={4}>Total</td>
                      )}
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{viewTotal((r) => r.stays)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{viewTotal((r) => r.nights)}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.slate}`}>{formatMoney(viewTotal((r) => sum(r.rates)))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(viewTotal((r) => r.billed))}</td>
                      {chans.map((c) => (
                        <td key={c.key} className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT[c.hue]}`}>{formatMoney(viewTotal((r) => r[c.key]))}</td>
                      ))}
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.advIn))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.violet}`}>{formatMoney(viewTotal((r) => r.used))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.green}`}>{formatMoney(viewTotal((r) => r.advance))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.paid))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5`}></td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.fuchsia}`}>{formatMoney(viewTotal((r) => r.commission))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.amber}`}>{formatMoney(viewTotal((r) => r.credits))}</td>
                      <td className={`border-r ${GRID} px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(viewTotal((r) => r.creditPaid))}</td>
                      <td className={`px-2 py-2.5 text-right ${TXT.rose}`}>{formatMoney(viewTotal((r) => r.credit))}</td>
                    </tr>
                  </tfoot>
                </table>
              </ListTable>
            )}
            {!!viewRows.length && (
              <p className={`flex items-center justify-end gap-3 border-t ${GRID} px-4 py-2.5 text-[11px]`}>
                <span className={t.muted}>Expected total — nights × agreed rates</span>
                <span className={`text-sm font-bold ${TXT.teal}`}>{formatMoney(viewTotal((r) => r.expected))}</span>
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
