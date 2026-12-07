import { HandCoins, ReceiptText, Users, Wallet } from 'lucide-react'
import { useMemo } from 'react'
import { Empty, ErrorNote, Loading, Panel, Stat, StatGroup } from '../../components/hr/ui'
import { bnb, clientKey, methodOn, withdrawalAsCash, type Booking } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import {
  CellLink, GUEST_HUES, GRID, RangePanel, SheetBoundary, SheetFrame, SheetHead, SOFT, TD, ListTable, TH, TXT,
  clientDest, downloadCsv, esc, fileTime, fmtDT, initials, roomDest, sum, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

/** One withdrawal collection — a payment recorded on the Withdrawal channel,
 *  with the transaction code the guest's slip carried as its reference. */
interface Row {
  key: number
  booking: number
  /** Client key — links the guest cell to their portal. */
  ckey: string
  when: string
  guest: string
  payer: string
  room: string
  /** Room id — links the room cell to its live page. */
  roomId: number | null
  receipt: string
  reference: string
  statusLabel: string
  amount: number
}

/** One client's withdrawal rollup — every payment and the transaction codes
 *  they paid with, merged into a single line. */
interface ClientRow {
  key: string
  name: string
  phone: string
  payments: number
  refs: string
  total: number
}

export default function WithdrawalStatement(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <WithdrawalStatementBody {...props} />
    </SheetBoundary>
  )
}

function rowsOf(bookings: Booking[], inRange: (iso: string) => boolean): Row[] {
  const rows: Row[] = []
  for (const b of bookings)
    for (const p of b.payments ?? []) {
      if (p.method !== 'withdrawal' || p.voided_at || !inRange(fileTime(p))) continue
      rows.push({
        key: p.id, booking: b.id, ckey: clientKey(b), when: fileTime(p), guest: b.guest_name, payer: p.payer,
        room: b.room_name ?? 'Not allocated', roomId: b.room, receipt: p.receipt_number || '—', reference: p.reference || '—',
        statusLabel: b.status_label, amount: Number(p.amount),
      })
    }
  return rows.sort((a, z) => z.when.localeCompare(a.when))
}

function WithdrawalStatementBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, rangeText, profile } = useReportRange(me, branch)
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  /** Stays touched inside the period, bounded server-side — money filed in
   *  the window on a stay outside it still lists, past the latest-500 cap. */
  const bookings = useApi(() => bnb.bookings({ limit: 500, branch, activity_from: fromISO, activity_to: toISO }), [branch, fromISO, toISO])
  /** The fold switch — withdrawals counted as cash still list here; the flag
   *  only decides where their money sits in the channel columns. */
  const asCash = withdrawalAsCash(profile)

  const report = useMemo(() => {
    const all = bookings.data ?? []
    const rows = rowsOf(all, inRange)
    /** Rollup per client — several withdrawals roll into one line holding
     *  every transaction code they used. */
    const byId = new Map(all.map((b) => [b.id, b]))
    const byClient = new Map<string, { name: string; phone: string; payments: number; refs: Set<string>; total: number }>()
    for (const r of rows) {
      const b = byId.get(r.booking)
      if (!b) continue
      const key = clientKey(b)
      const c = byClient.get(key) ?? { name: b.guest_name, phone: b.guest_phone, payments: 0, refs: new Set(), total: 0 }
      c.payments += 1
      if (r.reference !== '—') c.refs.add(r.reference)
      c.total += r.amount
      byClient.set(key, c)
    }
    const clients: ClientRow[] = [...byClient.entries()]
      .map(([key, c]) => ({ key, ...c, refs: [...c.refs].join(', ') }))
      .sort((a, z) => z.total - a.total)
    return {
      rows,
      clients,
      collected: sum(rows.filter((r) => r.amount > 0).map((r) => r.amount)),
      refunded: sum(rows.filter((r) => r.amount < 0).map((r) => -r.amount)),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings.data, fromD, toD, fromISO, toISO])

  const ready = Boolean(bookings.data)
  const error = bookings.error
  const loading = bookings.loading && !ready

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Withdrawal statement,${esc(fromD)} to ${esc(toD)}`)
    lines.push('WITHDRAWALS PER CLIENT')
    lines.push('No,Client,Phone,Payments,References,Total')
    report.clients.forEach((c, i) =>
      lines.push([i + 1, c.name, c.phone, c.payments, c.refs, c.total.toFixed(2)].map(esc).join(',')))
    lines.push(['Total', '', '', report.rows.length, '', (report.collected - report.refunded).toFixed(2)].map(esc).join(','))
    lines.push('')
    lines.push('WITHDRAWAL PAYMENTS LOG')
    lines.push('No,Date,Client,Paid by,Room,Receipt,Transaction code,Booking status,Amount')
    report.rows.forEach((r, i) =>
      lines.push([i + 1, r.when, r.guest, r.payer, r.room, r.receipt, r.reference, r.statusLabel, r.amount.toFixed(2)].map(esc).join(',')))
    downloadCsv(`withdrawal-statement-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <>
      <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title="Withdrawal statement" me={me} item={item} sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText} />

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={bookings.reload} /></Panel>
      ) : profile != null && !methodOn(profile, 'withdrawal') ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={HandCoins}
            title="Withdrawal is switched off"
            text="The Withdrawal channel is disabled under Branch settings → Payments, so this statement has nothing to report on. Switch it back on and withdrawal collections reappear here."
          />
        </Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-4">
            <Stat t={t} i={0} icon={HandCoins} label="Withdrawal payments" value={report.rows.length} />
            <Stat t={t} i={1} icon={Wallet} label="Collected" value={formatMoney(report.collected)} hint={asCash ? 'counted as cash' : undefined} />
            <Stat t={t} i={2} icon={ReceiptText} label="Refunded" value={formatMoney(report.refunded)} hint="reversed collections" />
            <Stat t={t} i={3} icon={Users} label="Clients" value={report.clients.length} hint="paid via withdrawal" />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={HandCoins}
              title="Withdrawal statement"
              sub={`${scope ? `${scope} · ` : ''}${rangeText} · every withdrawal collection and its transaction code, by client${asCash ? ' · counted as cash' : ''}`}
              right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
            />
            {!report.rows.length ? (
              <div className="p-5"><Empty t={t} icon={HandCoins} title="No withdrawals in this period" text="Payments recorded on the Withdrawal channel appear here — each with the transaction code the guest paid with." /></div>
            ) : (
              <>
                {/* Withdrawals per client — every transaction code they paid with, rolled up */}
                <ListTable>
                  <table className="sticky-col-2 w-full min-w-[40rem] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                        <th className={`${TH} ${t.muted}`}>Client</th>
                        <th className={`${TH} text-right ${t.muted}`}>Payments</th>
                        <th className={`${TH} ${t.muted}`}>Transaction codes</th>
                        <th className={`${TH} text-right ${TXT.teal}`}>Total</th>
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
                          <td className={`${TD} text-right`}>{c.payments}</td>
                          <td className={`${TD} font-mono ${t.muted}`}>{c.refs || '—'}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.teal}`}>{formatMoney(c.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                        <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={2}>Total — {report.clients.length} {report.clients.length === 1 ? 'client' : 'clients'}</td>
                        <td className={`border-r ${GRID} px-2 py-2.5 text-right`}>{report.rows.length}</td>
                        <td className={`border-r ${GRID} px-2 py-2.5`} />
                        <td className={`px-2 py-2.5 text-right ${TXT.teal}`}>{formatMoney(report.collected - report.refunded)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </ListTable>

                {/* Withdrawal payments log — each collection with its transaction code */}
                <p className={`border-t ${GRID} ${TXT.teal} bg-teal-500/10 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>Withdrawal payments log</p>
                <ListTable>
                  <table className="sticky-col-3 w-full min-w-[56rem] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                        <th className={`${TH} ${t.muted}`}>Date</th>
                        <th className={`${TH} ${t.muted}`}>Client</th>
                        <th className={`${TH} ${t.muted}`}>Paid by</th>
                        <th className={`${TH} ${t.muted}`}>Room</th>
                        <th className={`${TH} ${t.muted}`}>Receipt</th>
                        <th className={`${TH} ${t.muted}`}>Transaction code</th>
                        <th className={`${TH} ${t.muted}`}>Status</th>
                        <th className={`${TH} text-right ${TXT.teal}`}>Amount</th>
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
                          <td className={`${TD} font-mono ${t.muted}`}>{r.receipt}</td>
                          <td className={`${TD} font-mono`}>{r.reference}</td>
                          <td className={`${TD} ${t.muted}`}>{r.statusLabel}</td>
                          <td className={`${TD} text-right font-semibold ${r.amount < 0 ? 'text-rose-600 dark:text-rose-400' : TXT.teal}`}>{formatMoney(r.amount)}</td>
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
