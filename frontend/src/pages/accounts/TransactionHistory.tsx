import {
  ArrowDownToLine, ArrowUpRight, Banknote, Pencil, Receipt, RefreshCw,
  Search, ShoppingCart, TrendingDown, TrendingUp, Wallet, type LucideIcon,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Empty, ErrorNote, Loading, Panel, Pill, Stat, type Tone } from '../../components/hr/ui'
import { bnb, clientKey, DRAWING_LABEL } from '../../lib/bnb'
import { formatMoney, useApi } from '../../lib/hr'
import type { WorkspaceTheme } from '../../lib/workspaces'
import { CellLink, clientDest, downloadCsv, esc, fmtDT, RangePanel, useReportRange } from './reportTools'
import type { AccountPageProps } from './types'

/** The transaction kinds the history merges — payments and deposits coming
 *  in, expenses, stock buys and till drawings going out, plus the payment
 *  corrections ("edits") that rewrote a money record. */
type TxnKind = 'payment' | 'expense' | 'edit' | 'stock' | 'drawing'

const KIND_META: Record<TxnKind, { label: string; plural: string; icon: LucideIcon; tone: Tone }> = {
  payment: { label: 'Payment', plural: 'Payments', icon: Wallet, tone: 'green' },
  expense: { label: 'Expense', plural: 'Expenses', icon: Banknote, tone: 'red' },
  edit: { label: 'Edit', plural: 'Edits', icon: Pencil, tone: 'amber' },
  stock: { label: 'Stock purchase', plural: 'Stock purchases', icon: ShoppingCart, tone: 'blue' },
  drawing: { label: 'Drawing', plural: 'Drawings', icon: ArrowDownToLine, tone: 'slate' },
}
const KIND_FILTERS: (TxnKind | '')[] = ['', 'payment', 'expense', 'edit', 'stock', 'drawing']

/** One row in the merged ledger. `amount` is signed — money in positive, out
 *  negative, null on rows that moved nothing (a correction's audit entry). */
interface Txn {
  key: string
  at: string
  kind: TxnKind
  title: string
  sub: string
  channel: string
  by: string | null
  amount: number | null
  /** Recorded but unpaid — listed, but excluded from the money-out total. */
  pending?: boolean
  /** Nulled by the manager — listed for the record, excluded from the totals. */
  voided?: boolean
  link: string | null
}

/** Every money record the branch touched in the picked period, merged into
 *  one chronological ledger — filterable by kind and searchable by name,
 *  receipt, supplier or reason. */
export default function TransactionHistory({ t, me, item }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, from, to, inRange, sessionLabel, sessionFilter, rangeText , tillsApi } = useReportRange(me)
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const bookings = useApi(() => bnb.bookings({ activity_from: fromISO, activity_to: toISO, limit: 500 }), [fromISO, toISO])
  const expenses = useApi(() => bnb.expenses({ from: fromISO, to: toISO, limit: 500 }), [fromISO, toISO])
  const purchases = useApi(() => bnb.purchases({ from: fromISO, to: toISO, limit: 500 }), [fromISO, toISO])
  const corrections = useApi(() => bnb.paymentCorrections({ from: fromISO, to: toISO }), [fromISO, toISO])
  const [kind, setKind] = useState<TxnKind | ''>('')
  const [q, setQ] = useState('')

  const txns = useMemo<Txn[]>(() => {
    const rows: Txn[] = []
    for (const b of bookings.data ?? []) {
      const portal = clientDest(me, clientKey(b))
      for (const p of b.payments ?? []) {
        /** Payments file under their till stamp (`created_at`) — the same
         *  window the holding session's report buckets them in. */
        const at = p.created_at
        if (!inRange(at)) continue
        rows.push({
          key: `pay-${p.id}`,
          at,
          kind: 'payment',
          title: p.payer || b.guest_name,
          sub: `${b.guest_name} · ${b.room_name ?? 'Room not allocated'} · receipt ${p.receipt_number || '—'}${p.paid_at ? ` · paid ${fmtDT(p.paid_at)}` : ''}${p.note ? ` · ${p.note}` : ''}`,
          channel: p.method_label,
          by: null,
          amount: Number(p.amount),
          voided: !!p.voided_at,
          link: portal,
        })
      }
      if (Number(b.deposit ?? 0) > 0 && inRange(b.created_at))
        rows.push({
          key: `dep-${b.id}`,
          at: b.created_at,
          kind: 'payment',
          title: b.guest_name,
          sub: `Deposit on registration · ${b.room_name ?? 'Room not allocated'}`,
          channel: 'Deposit',
          by: b.created_by_name,
          amount: Number(b.deposit),
          link: portal,
        })
    }
    for (const e of expenses.data ?? [])
      rows.push({
        key: `exp-${e.id}`,
        at: e.created_at,
        kind: 'expense',
        title: e.name,
        sub: `${e.category_label} · ${e.supplier_name}`,
        channel: e.method_label ?? e.payment_status_label,
        by: e.created_by_name,
        amount: -Number(e.amount),
        pending: e.payment_status === 'pending',
        link: null,
      })
    for (const s of purchases.data ?? [])
      rows.push({
        key: `stk-${s.id}`,
        at: s.created_at,
        kind: 'stock',
        title: s.item,
        sub: `${s.quantity} × ${formatMoney(s.unit_price)} · ${s.supplier_name}`,
        channel: s.payment_status_label,
        by: s.created_by_name,
        amount: -Number(s.total),
        pending: s.payment_status === 'pending',
        link: null,
      })
    for (const c of corrections.data ?? [])
      rows.push({
        key: `edit-${c.id}`,
        at: c.created_at,
        kind: 'edit',
        title: `${c.guest_name} — payment corrected`,
        sub: [
          `receipt ${c.receipt_number || '—'} — ${Object.keys(c.changes).join(', ')}`,
          c.reason ? `“${c.reason}”` : null,
        ].filter(Boolean).join(' · '),
        channel: c.method_label,
        by: c.corrected_by_name,
        amount: null,
        link: clientDest(me, c.ckey),
      })
    for (const s of sessionFilter.sessions)
      for (const d of s.drawings ?? [])
        if (inRange(d.created_at))
          rows.push({
            key: `drw-${s.id}-${d.id}`,
            at: d.created_at,
            kind: 'drawing',
            title: d.given_to || 'Till drawing',
            sub: `${d.reason || 'Till drawing'} · session #${s.id}`,
            channel: DRAWING_LABEL[d.method] ?? d.method,
            by: d.created_by_name,
            amount: -Number(d.amount),
            link: null,
          })
    return rows.sort((a, b) => b.at.localeCompare(a.at))
  }, [bookings.data, expenses.data, purchases.data, corrections.data, sessionFilter.sessions, inRange, me])

  const counts = useMemo(() => {
    const c: Record<TxnKind, number> = { payment: 0, expense: 0, edit: 0, stock: 0, drawing: 0 }
    for (const x of txns) c[x.kind] += 1
    return c
  }, [txns])

  const query = q.trim().toLowerCase()
  const list = txns
    .filter((x) => !kind || x.kind === kind)
    .filter((x) => !query || `${x.title} ${x.sub} ${x.channel} ${x.by ?? ''}`.toLowerCase().includes(query))

  const totals = useMemo(
    () => ({
      inn: txns.filter((x) => (x.amount ?? 0) > 0 && !x.voided).reduce((s, x) => s + (x.amount ?? 0), 0),
      out: txns.filter((x) => (x.amount ?? 0) < 0 && !x.pending && !x.voided).reduce((s, x) => s - (x.amount ?? 0), 0),
    }),
    [txns],
  )

  const ready = Boolean(bookings.data && expenses.data && purchases.data && corrections.data)
  const error = bookings.error || expenses.error || purchases.error || corrections.error
  const loading = (bookings.loading || expenses.loading || purchases.loading || corrections.loading) && !ready
  const reload = () => { bookings.reload(); expenses.reload(); purchases.reload(); corrections.reload() }
  const th = `px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider ${t.muted}`

  function buildCsv() {
    const lines: string[] = []
    lines.push(`Transaction history,${esc(fromD)} to ${esc(toD)}`)
    lines.push('No,Time,Type,Details,Channel,Recorded by,Amount')
    list.forEach((x, i) =>
      lines.push(
        [i + 1, x.at, KIND_META[x.kind].label, `${x.title} — ${x.sub}`, x.channel, x.by ?? '', x.amount == null ? '' : x.amount]
          .map(esc)
          .join(','),
      ),
    )
    downloadCsv(`transaction-history-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <div data-report-root className="space-y-5">
      <RangePanel
        t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD}
        onCsv={buildCsv} onRefresh={() => { bookings.reload(); expenses.reload(); purchases.reload(); corrections.reload(); tillsApi.reload() }} ready={ready} title="Transaction history" me={me} item={item}
        sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText}
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat t={t} i={0} icon={Receipt} label="Transactions" value={ready ? list.length : '—'} hint="in the picked period" />
        <Stat t={t} i={1} icon={TrendingUp} label="Money in" value={ready ? formatMoney(totals.inn) : '—'} hint="payments & deposits" />
        <Stat t={t} i={2} icon={TrendingDown} label="Money out" value={ready ? formatMoney(totals.out) : '—'} hint="paid expenses, stock & drawings" />
        <Stat t={t} i={3} icon={Pencil} label="Edits" value={ready ? counts.edit : '—'} hint="payment corrections" />
      </div>

      {/* Transaction-type filter */}
      <div className="flex flex-wrap gap-2">
        {KIND_FILTERS.map((k) => {
          const meta = k ? KIND_META[k] : null
          const Icon = meta?.icon ?? Receipt
          const count = k ? counts[k] : txns.length
          return (
            <button
              key={k || 'all'}
              type="button"
              onClick={() => setKind(k)}
              aria-pressed={kind === k}
              className={`inline-flex h-9 items-center gap-2 px-3.5 text-xs font-semibold transition ${t.radius} ${
                kind === k ? `${t.brandMark}` : `${t.chip} hover:brightness-95 dark:hover:brightness-125`
              }`}
            >
              <Icon className="size-3.5" />
              {meta?.plural ?? 'All transactions'}
              <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-[9px] font-bold tabular-nums dark:bg-white/15">{count}</span>
            </button>
          )
        })}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative sm:max-w-xs sm:flex-1">
          <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search guest, supplier, receipt or reason"
            className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
          />
        </div>
        <Button t={t} variant="ghost" className="sm:ml-auto" onClick={reload}>
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      {error ? (
        <Panel t={t}><ErrorNote t={t} message={error} onRetry={reload} /></Panel>
      ) : loading ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <Panel
          t={t}
          title={kind ? KIND_META[kind].plural : 'All transactions'}
          actions={
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold tabular-nums ${t.radius} ${t.chip}`}>
              <span className="size-1.5 rounded-full bg-sky-500" />
              {list.length}
            </span>
          }
        >
          {!list.length ? (
            <Empty
              t={t}
              icon={Receipt}
              title={txns.length ? 'No transactions match your filters' : 'No transactions in this period'}
              text={txns.length ? 'Try a different type or search.' : 'Pick another day, period, month or year above — every money record in the window appears here.'}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[62rem] table-fixed border-collapse">
                <thead>
                  <tr className={`border-b ${t.sidebarDivider}`}>
                    <th className={`w-44 ${th}`}>Time</th>
                    <th className={`w-36 ${th}`}>Type</th>
                    <th className={th}>Details</th>
                    <th className={`w-32 ${th}`}>Channel</th>
                    <th className={`w-40 ${th}`}>Recorded by</th>
                    <th className={`w-32 ${th} text-right`}>Amount</th>
                    <th className={`w-16 ${th} text-right`}><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((x) => (
                    <TxnRow key={x.key} t={t} x={x} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  )
}

/** One merged ledger row — the type pill colours it, the amount column reads
 *  green for money in and rose for money out. Edits carry no amount — they
 *  rewrote a record rather than moving money. */
function TxnRow({ t, x }: { t: WorkspaceTheme; x: Txn }) {
  const meta = KIND_META[x.kind]
  return (
    <tr className={`border-b transition-colors last:border-b-0 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] ${t.sidebarDivider}`}>
      <td className={`whitespace-nowrap px-3 py-3 align-top text-xs ${t.muted}`}>{fmtDT(x.at)}</td>
      <td className="px-3 py-3 align-top">
        <Pill tone={meta.tone}>
          <meta.icon className="mr-1 size-3" /> {meta.label}
        </Pill>
        {x.pending && <span className="mt-1 block text-[10px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">Pending</span>}
        {x.voided && <span className="mt-1 block text-[10px] font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">Voided</span>}
      </td>
      <td className="max-w-0 px-3 py-3 align-top">
        <CellLink to={x.link} title="Open client portal" className="block truncate text-sm font-medium">{x.title}</CellLink>
        <span className={`block truncate text-xs ${t.muted}`}>{x.sub}</span>
      </td>
      <td className={`px-3 py-3 align-top text-xs ${t.muted}`}>{x.channel || '—'}</td>
      <td className={`px-3 py-3 align-top text-xs ${t.muted}`}>{x.by || '—'}</td>
      <td className={`whitespace-nowrap px-3 py-3 align-top text-right text-xs font-semibold ${
        x.amount == null ? t.muted : x.amount > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
      }`}>
        {x.amount == null ? '—' : `${x.amount > 0 ? '+' : '−'}${formatMoney(Math.abs(x.amount))}`}
      </td>
      <td className="px-3 py-3 align-top text-right">
        {x.link && (
          <Link to={x.link} title="Open client portal" className={`inline-grid size-8 place-items-center ${t.radius} ${t.iconButton}`}>
            <ArrowUpRight className="size-4" />
          </Link>
        )}
      </td>
    </tr>
  )
}
