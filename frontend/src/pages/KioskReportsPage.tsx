import { ArrowDownToLine, ArrowUpFromLine, Banknote, Boxes, Building2, CreditCard, Package, PieChart, ReceiptText, ShoppingCart, Smartphone, TrendingUp, Wallet, type LucideIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Empty, ErrorNote, Loading, PageHeader, Panel, Pill, Stat } from '../components/hr/ui'
import type { Employee } from '../lib/api'
import { bnb, type KioskItem, type KioskMethod, type KioskMovement, type KioskReceipt } from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'
import { BAND, CH_HUE, downloadCsv, esc, fmtDT, RangePanel, SheetBoundary, SheetFrame, SheetHead, sum, TD, TableScroll, TH, TXT, useRange, type Hue } from './accounts/reportTools'

type KioskTab = 'cash' | 'stock' | 'analytics'

const TABS: { id: KioskTab; label: string; icon: LucideIcon; title: string }[] = [
  { id: 'cash', label: 'Cash flow', icon: Wallet, title: 'Kiosk cash flow report' },
  { id: 'stock', label: 'Stock flow', icon: Boxes, title: 'Kiosk stock flow report' },
  { id: 'analytics', label: 'Item analytics', icon: PieChart, title: 'Kiosk item analytics report' },
]

const METHOD_TONE = { cash: 'amber', mpesa: 'green', visa: 'blue', other: 'slate' } as const
/** Payment channel → its colour and icon on the cash-flow report. */
const METHOD_META: Record<KioskMethod, { label: string; icon: LucideIcon; hue: Hue }> = {
  cash: { label: 'Cash', icon: Banknote, hue: CH_HUE.cash },
  mpesa: { label: 'M-Pesa', icon: Smartphone, hue: CH_HUE.mpesa },
  visa: { label: 'Visa', icon: CreditCard, hue: CH_HUE.visa },
  other: { label: 'Other', icon: Wallet, hue: CH_HUE.other },
}

export default function KioskReportsPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const [tab, setTab] = useState<KioskTab>('cash')
  const { fromD, toD, setFromD, setToD, from, to, inRange } = useRange(null, null, me.id)
  // Receipts and movements are period-bounded server-side — the page filters
  // the returned rows by the same window.
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const items = useApi(bnb.kioskItems)
  const receipts = useApi(() => bnb.kioskReceipts({ from: fromISO, to: toISO }), [fromISO, toISO])
  const movements = useApi(() => bnb.kioskMovements({ limit: 500, from: fromISO, to: toISO }), [fromISO, toISO])

  const ready = Boolean(items.data && receipts.data && movements.data)
  const error = items.error || receipts.error || movements.error
  const loading = (items.loading || receipts.loading || movements.loading) && !ready
  const active = TABS.find((x) => x.id === tab) ?? TABS[0]

  const inRangeReceipts = useMemo(
    () => (receipts.data ?? []).filter((r) => inRange(r.created_at)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [receipts.data, fromD, toD],
  )
  const inRangeMoves = useMemo(
    () => (movements.data ?? []).filter((m) => inRange(m.created_at)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [movements.data, fromD, toD],
  )

  /** Item analytics — sales rolled up per item for the selected period. */
  const analytics = useMemo(() => {
    const sold = inRangeMoves.filter((m) => m.reason === 'sale')
    const perItem = new Map<number, { name: string; category: string; qty: number; revenue: number; receipts: number }>()
    for (const m of sold) {
      const row = perItem.get(m.item) ?? { name: m.item_name, category: '', qty: 0, revenue: 0, receipts: 0 }
      const it = items.data?.find((x) => x.id === m.item)
      row.category = it?.category_label ?? row.category
      row.qty += m.quantity
      row.revenue += Number(m.amount ?? 0)
      row.receipts += 1
      perItem.set(m.item, row)
    }
    const revenue = sum(sold.map((m) => Number(m.amount ?? 0)))
    const rows = [...perItem.values()].sort((a, b) => b.revenue - a.revenue)
    /** Rollup per category for the breakdown strip. */
    const perCat = new Map<string, { qty: number; revenue: number }>()
    for (const r of rows) {
      const c = perCat.get(r.category || '—') ?? { qty: 0, revenue: 0 }
      c.qty += r.qty
      c.revenue += r.revenue
      perCat.set(r.category || '—', c)
    }
    return {
      rows,
      units: sum(sold.map((m) => m.quantity)),
      revenue,
      best: rows[0] ?? null,
      cats: [...perCat.entries()].map(([category, v]) => ({ category, ...v })).sort((a, b) => b.revenue - a.revenue),
    }
  }, [inRangeMoves, items.data])

  /** Stock flow — current levels plus the period's in/sold/other-out per item. */
  const stock = useMemo(() => {
    const rows = (items.data ?? []).map((i) => {
      const moves = inRangeMoves.filter((m) => m.item === i.id)
      return {
        item: i,
        in: sum(moves.filter((m) => m.kind === 'in').map((m) => m.quantity)),
        sold: sum(moves.filter((m) => m.kind === 'out' && m.reason === 'sale').map((m) => m.quantity)),
        otherOut: sum(moves.filter((m) => m.kind === 'out' && m.reason !== 'sale').map((m) => m.quantity)),
        value: i.quantity * Number(i.price),
      }
    })
    return {
      rows,
      units: sum((items.data ?? []).map((i) => i.quantity)),
      value: sum(rows.map((r) => r.value)),
      low: rows.filter((r) => r.item.quantity <= 5).length,
      in: sum(inRangeMoves.filter((m) => m.kind === 'in').map((m) => m.quantity)),
      out: sum(inRangeMoves.filter((m) => m.kind === 'out').map((m) => m.quantity)),
    }
  }, [items.data, inRangeMoves])

  function buildCsv() {
    const lines: string[] = [`${active.title},${esc(fromD)} to ${esc(toD)}`, '']
    if (tab === 'cash') {
      lines.push('Receipt,Date,Items,Method,Served by,Total')
      for (const r of inRangeReceipts)
        lines.push([r.number, r.created_at, r.lines.map((l) => `${l.item_name} x${l.quantity}`).join('; '), r.method_label, r.created_by_name ?? '', r.total].map(esc).join(','))
      lines.push(['', '', '', '', 'Total', sum(inRangeReceipts.map((r) => Number(r.total))).toFixed(2)].map(esc).join(','))
      lines.push('')
      for (const m of Object.keys(METHOD_META) as KioskMethod[]) {
        const rs = inRangeReceipts.filter((r) => r.method === m)
        lines.push([METHOD_META[m].label, `${rs.length} receipts`, sum(rs.map((r) => Number(r.total))).toFixed(2)].map(esc).join(','))
      }
    } else if (tab === 'stock') {
      lines.push('Item,Category,Price,Stock in,Sold,Other out,On hand,Stock value')
      for (const r of stock.rows)
        lines.push([r.item.name, r.item.category_label, r.item.price, r.in, r.sold, r.otherOut, r.item.quantity, r.value.toFixed(2)].map(esc).join(','))
      lines.push(['Total', '', '', '', '', '', stock.units, stock.value.toFixed(2)].map(esc).join(','))
      lines.push('')
      lines.push('Date,Item,Direction,Reason,Qty,Cost/price,Balance,Ref,By,Note')
      for (const m of inRangeMoves)
        lines.push([m.created_at, m.item_name, m.kind_label, m.reason_label, `${m.kind === 'in' ? '+' : '-'}${m.quantity}`, m.unit_price ?? '', m.balance_after, m.receipt_number ?? m.purchase_number ?? '', m.created_by_name ?? '', m.note].map(esc).join(','))
    } else {
      lines.push('Item,Category,Units sold,Avg price,Revenue,Share')
      for (const r of analytics.rows)
        lines.push([r.name, r.category, r.qty, (r.qty ? r.revenue / r.qty : 0).toFixed(2), r.revenue.toFixed(2), analytics.revenue ? `${((r.revenue / analytics.revenue) * 100).toFixed(1)}%` : '0%'].map(esc).join(','))
      lines.push(['Total', '', analytics.units, '', analytics.revenue.toFixed(2), '100%'].map(esc).join(','))
      lines.push('')
      lines.push('Category,Units sold,Revenue')
      for (const c of analytics.cats) lines.push([c.category, c.qty, c.revenue.toFixed(2)].map(esc).join(','))
    }
    downloadCsv(`kiosk-${tab}-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <div className="space-y-5">
      {!me.branch ? (
        <>
          <PageHeader t={t} icon={item.icon} title={item.label} text={item.description} />
          <Panel t={t}>
            <Empty
              t={t}
              icon={Building2}
              title="No branch allocated yet"
              text="Your account isn't assigned to a BnB branch, so there are no kiosk reports to show. Ask your manager or IT support to allocate you."
            />
          </Panel>
        </>
      ) : (
        <SheetBoundary t={t}>
          <div data-report-root className="space-y-5">
            <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} onCsv={buildCsv} ready={ready} title={active.title} me={me} item={item} />

            <div data-report-toolbar className="flex flex-wrap gap-1.5">
              {TABS.map((x) => (
                <button
                  key={x.id} type="button" onClick={() => setTab(x.id)}
                  className={`inline-flex h-9 items-center gap-1.5 px-3.5 text-xs font-semibold transition ${t.radius} ${tab === x.id ? t.brandMark : `${t.chip} hover:brightness-95 dark:hover:brightness-125`}`}
                >
                  <x.icon className="size-3.5" /> {x.label}
                </button>
              ))}
            </div>

            {error ? (
              <Panel t={t}><ErrorNote t={t} message={error} onRetry={() => { items.reload(); receipts.reload(); movements.reload() }} /></Panel>
            ) : loading ? (
              <Panel t={t}><Loading t={t} /></Panel>
            ) : tab === 'cash' ? (
              <CashFlowTab t={t} receipts={inRangeReceipts} />
            ) : tab === 'stock' ? (
              <StockFlowTab t={t} stock={stock} moves={inRangeMoves} />
            ) : (
              <AnalyticsTab t={t} analytics={analytics} receipts={inRangeReceipts} />
            )}
          </div>
        </SheetBoundary>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Cash flow — every receipt, with the money coloured by its channel   */
/* ------------------------------------------------------------------ */

function CashFlowTab({ t, receipts }: { t: WorkspaceTheme; receipts: KioskReceipt[] }) {
  const total = sum(receipts.map((r) => Number(r.total)))
  const byMethod = (m: KioskMethod) => {
    const rs = receipts.filter((r) => r.method === m)
    return { count: rs.length, amount: sum(rs.map((r) => Number(r.total))) }
  }
  const channels = Object.keys(METHOD_META) as KioskMethod[]
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
        <Stat t={t} i={0} icon={ReceiptText} label="Receipts" value={receipts.length} />
        <Stat t={t} i={1} icon={ShoppingCart} label="Items sold" value={sum(receipts.flatMap((r) => r.lines).map((l) => l.quantity))} />
        <Stat t={t} i={2} icon={TrendingUp} label="Kiosk money" value={formatMoney(total)} />
      </div>

      {/* Kiosk money per payment channel — each tender gets its own colour. */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {channels.map((m) => {
          const meta = METHOD_META[m]
          const v = byMethod(m)
          return (
            <div key={m} className={`flex items-center gap-3 p-3 sm:p-4 ${t.radius} ${t.card}`}>
              <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${BAND[meta.hue]} ${TXT[meta.hue]}`}>
                <meta.icon className="size-5" />
              </span>
              <div className="min-w-0">
                <p className={`truncate text-[10px] font-bold uppercase tracking-wider ${t.muted}`}>{meta.label}</p>
                <p className={`truncate text-base font-bold tabular-nums ${TXT[meta.hue]}`}>{formatMoney(v.amount)}</p>
                <p className={`truncate text-[10px] ${t.muted}`}>{v.count} {v.count === 1 ? 'receipt' : 'receipts'}</p>
              </div>
            </div>
          )
        })}
      </div>

      <SheetFrame t={t}>
        <SheetHead icon={Wallet} title="Kiosk cash flow" sub="Every sale the kiosk has issued in the period — the total is coloured by its payment channel" />
        {!receipts.length ? (
          <div className="p-5">
            <Empty t={t} icon={ReceiptText} title="No money in this period" text="Sales on the Sell page issue a receipt — each one's money lands here under its channel's colour." />
          </div>
        ) : (
          <TableScroll>
            <table className="sticky-col w-full min-w-[48rem] border-collapse text-left text-[11px]">
              <thead>
                <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                  {['Receipt', 'Date', 'Items', 'Method', 'Served by', 'Total'].map((h, i) => (
                    <th key={h} className={`${TH} ${t.muted} ${i === 5 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {receipts.map((r) => (
                  <tr key={r.id} className="align-top odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                    <td className={`${TD} font-mono font-semibold`}>{r.number}</td>
                    <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(r.created_at)}</td>
                    <td className={TD}>
                      {r.lines.map((l) => (
                        <span key={l.id} className="block whitespace-nowrap">
                          {l.item_name} <span className={t.muted}>×{l.quantity} @ {formatMoney(l.unit_price ?? 0)}</span>
                        </span>
                      ))}
                      {r.note && <span className={`block ${t.muted}`}>{r.note}</span>}
                    </td>
                    <td className={TD}><Pill tone={METHOD_TONE[r.method] ?? 'slate'}>{r.method_label}</Pill></td>
                    <td className={`${TD} ${t.muted}`}>{r.created_by_name ?? '—'}</td>
                    <td className={`${TD} text-right font-bold tabular-nums ${TXT[METHOD_META[r.method]?.hue ?? 'slate']}`}>{formatMoney(r.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                  <td className="px-2 py-2.5" colSpan={5}>Total — {receipts.length} {receipts.length === 1 ? 'receipt' : 'receipts'}</td>
                  <td className="px-2 py-2.5 text-right">{formatMoney(total)}</td>
                </tr>
                {/* Per-channel totals — each keeps its colour into the footer. */}
                <tr className="bg-slate-100/90 text-[11px] font-semibold dark:bg-white/[0.06]">
                  <td className="px-2 py-2" colSpan={5}>
                    <span className={t.muted}>By channel — </span>
                    {channels.map((m) => (
                      <span key={m} className="mr-3 inline-flex items-center gap-1">
                        <span className={`inline-block size-2 rounded-full ${BAND[METHOD_META[m].hue].replace('/10', '')}`} />
                        {METHOD_META[m].label}
                      </span>
                    ))}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <span className="grid gap-0.5">
                      {channels.map((m) => {
                        const v = byMethod(m)
                        return v.amount ? <span key={m} className={`tabular-nums ${TXT[METHOD_META[m].hue]}`}>{formatMoney(v.amount)}</span> : null
                      })}
                    </span>
                  </td>
                </tr>
              </tfoot>
            </table>
          </TableScroll>
        )}
      </SheetFrame>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Stock flow — current levels, then every in/out on the ledger        */
/* ------------------------------------------------------------------ */

function StockFlowTab({ t, stock, moves }: {
  t: WorkspaceTheme
  stock: { rows: { item: KioskItem; in: number; sold: number; otherOut: number; value: number }[]; units: number; value: number; low: number; in: number; out: number }
  moves: KioskMovement[]
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat t={t} i={0} icon={ArrowDownToLine} label="Stocked in" value={`${stock.in} units`} />
        <Stat t={t} i={1} icon={ArrowUpFromLine} label="Stocked out" value={`${stock.out} units`} />
        <Stat t={t} i={2} icon={Boxes} label="Units on hand" value={stock.units} hint={`${formatMoney(stock.value)} in stock`} />
        <Stat t={t} i={3} icon={Package} label="Low / out" value={stock.low} hint="5 units or fewer" />
      </div>

      <SheetFrame t={t}>
        <SheetHead icon={Package} title="Kiosk stock levels" sub="Current levels and value, with the period's in/out per item" />
        {!stock.rows.length ? (
          <div className="p-5">
            <Empty t={t} icon={Package} title="No kiosk items" text="Register items on the Items & stock page first." />
          </div>
        ) : (
          <TableScroll>
            <table className="sticky-col w-full min-w-[52rem] border-collapse text-left text-[11px]">
              <thead>
                <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                  {['Item', 'Category', 'Price', 'In (period)', 'Sold (period)', 'Other out', 'On hand', 'Stock value'].map((h, i) => (
                    <th key={h} className={`${TH} ${t.muted} ${i > 1 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stock.rows.map((r) => (
                  <tr key={r.item.id} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                    <td className={TD}>
                      <span className="flex items-center gap-2">
                        {r.item.image
                          ? <img src={r.item.image} alt="" className="size-7 shrink-0 rounded-lg object-cover" />
                          : <span className={`grid size-7 shrink-0 place-items-center rounded-lg ${t.iconBox}`}><Package className="size-3.5" /></span>}
                        <span className="text-xs font-semibold">{r.item.name}</span>
                      </span>
                    </td>
                    <td className={`${TD} ${t.muted}`}>{r.item.category_label}</td>
                    <td className={`${TD} text-right ${t.muted}`}>{formatMoney(r.item.price)}</td>
                    <td className={`${TD} text-right text-emerald-600 dark:text-emerald-300`}>{r.in ? `+${r.in}` : '—'}</td>
                    <td className={`${TD} text-right`}>{r.sold || '—'}</td>
                    <td className={`${TD} text-right ${t.muted}`}>{r.otherOut || '—'}</td>
                    <td className={TD}>
                      <span className="flex justify-end"><Pill tone={r.item.quantity === 0 ? 'red' : r.item.quantity <= 5 ? 'amber' : 'green'}>{r.item.quantity}</Pill></span>
                    </td>
                    <td className={`${TD} text-right font-semibold`}>{formatMoney(r.value)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                  <td className="px-2 py-2.5" colSpan={7}>Total — {stock.rows.length} {stock.rows.length === 1 ? 'item' : 'items'} · {stock.units} units on hand</td>
                  <td className="px-2 py-2.5 text-right">{formatMoney(stock.value)}</td>
                </tr>
              </tfoot>
            </table>
          </TableScroll>
        )}
      </SheetFrame>

      <SheetFrame t={t}>
        <SheetHead icon={Boxes} title="Kiosk stock movement" sub="Every in and out on the stock ledger for the period" />
        {!moves.length ? (
          <div className="p-5">
            <Empty t={t} icon={Boxes} title="No movements in this period" text="Restocks, sales and write-offs appear here as they happen." />
          </div>
        ) : (
          <TableScroll>
            <table className="sticky-col-2 w-full min-w-[56rem] border-collapse text-left text-[11px]">
              <thead>
                <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                  {['Date', 'Item', 'Move', 'Reason', 'Qty', 'Cost/price', 'Balance', 'Ref', 'By', 'Note'].map((h, i) => (
                    <th key={h} className={`${TH} ${t.muted} ${i >= 4 && i <= 6 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {moves.map((m) => (
                  <tr key={m.id} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                    <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(m.created_at)}</td>
                    <td className={`${TD} text-xs font-semibold`}>{m.item_name}</td>
                    <td className={TD}><Pill tone={m.kind === 'in' ? 'green' : 'red'}>{m.kind_label}</Pill></td>
                    <td className={`${TD} ${t.muted}`}>{m.reason_label}</td>
                    <td className={`${TD} text-right font-semibold ${m.kind === 'in' ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>
                      {m.kind === 'in' ? '+' : '−'}{m.quantity}
                    </td>
                    <td className={`${TD} text-right ${t.muted}`}>{m.unit_price ? formatMoney(m.unit_price) : '—'}</td>
                    <td className={`${TD} text-right ${t.muted}`}>{m.balance_after}</td>
                    <td className={`${TD} font-mono ${t.muted}`}>{m.receipt_number ?? m.purchase_number ?? '—'}</td>
                    <td className={`${TD} whitespace-nowrap ${t.muted}`}>{m.created_by_name ?? '—'}</td>
                    <td className={`${TD} ${t.muted}`}>{m.note || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </SheetFrame>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Item analytics — what sold, per item and per category               */
/* ------------------------------------------------------------------ */

function AnalyticsTab({ t, analytics, receipts }: {
  t: WorkspaceTheme
  analytics: {
    rows: { name: string; category: string; qty: number; revenue: number; receipts: number }[]
    units: number
    revenue: number
    best: { name: string; revenue: number } | null
    cats: { category: string; qty: number; revenue: number }[]
  }
  receipts: KioskReceipt[]
}) {
  const maxRevenue = analytics.rows[0]?.revenue ?? 0
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat t={t} i={0} icon={ReceiptText} label="Receipts" value={receipts.length} />
        <Stat t={t} i={1} icon={ShoppingCart} label="Units sold" value={analytics.units} />
        <Stat t={t} i={2} icon={TrendingUp} label="Kiosk revenue" value={formatMoney(analytics.revenue)} />
        <Stat t={t} i={3} icon={PieChart} label="Best seller" value={analytics.best?.name ?? '—'} hint={analytics.best ? formatMoney(analytics.best.revenue) : undefined} />
      </div>

      <SheetFrame t={t}>
        <SheetHead icon={PieChart} title="Kiosk item analytics" sub="What the kiosk sold in the period, per item — units, revenue and share of sales" />
        {!analytics.rows.length ? (
          <div className="p-5">
            <Empty t={t} icon={PieChart} title="No sales in this period" text="Item sales from receipts appear here once the kiosk sells something." />
          </div>
        ) : (
          <TableScroll>
            <table className="sticky-col w-full min-w-[40rem] border-collapse text-left text-[11px]">
              <thead>
                <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                  {['Item', 'Category', 'Units sold', 'Avg price', 'Revenue', 'Share'].map((h, i) => (
                    <th key={h} className={`${TH} ${t.muted} ${i > 1 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {analytics.rows.map((r) => {
                  const share = analytics.revenue ? (r.revenue / analytics.revenue) * 100 : 0
                  return (
                    <tr key={r.name} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                      <td className={`${TD} text-xs font-semibold`}>{r.name}</td>
                      <td className={`${TD} ${t.muted}`}>{r.category || '—'}</td>
                      <td className={`${TD} text-right font-medium`}>{r.qty}</td>
                      <td className={`${TD} text-right ${t.muted}`}>{formatMoney(r.qty ? r.revenue / r.qty : 0)}</td>
                      <td className={`${TD} text-right font-semibold`}>{formatMoney(r.revenue)}</td>
                      <td className={`${TD} w-36`}>
                        <span className="flex items-center justify-end gap-2">
                          <span className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/10">
                            <span
                              className="block h-full rounded-full bg-emerald-500"
                              style={{ width: `${maxRevenue ? Math.max(4, (r.revenue / maxRevenue) * 100) : 0}%` }}
                            />
                          </span>
                          <span className="w-10 text-right tabular-nums">{share.toFixed(1)}%</span>
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                  <td className="px-2 py-2.5" colSpan={2}>Total</td>
                  <td className="px-2 py-2.5 text-right">{analytics.units}</td>
                  <td className="px-2 py-2.5 text-right">—</td>
                  <td className="px-2 py-2.5 text-right">{formatMoney(analytics.revenue)}</td>
                  <td className="px-2 py-2.5 text-right">100%</td>
                </tr>
              </tfoot>
            </table>
          </TableScroll>
        )}
        {/* Category rollup — where the kiosk's money comes from. */}
        {analytics.cats.length > 0 && (
          <div className="grid grid-cols-2 divide-x divide-slate-900/5 sm:grid-cols-4 dark:divide-white/5">
            {analytics.cats.map((c) => (
              <div key={c.category} className="px-4 py-3">
                <p className={`text-[10px] font-bold uppercase tracking-wider ${t.muted}`}>{c.category}</p>
                <p className="mt-0.5 font-mono text-sm font-semibold">{formatMoney(c.revenue)}</p>
                <p className={`text-[10px] ${t.muted}`}>{c.qty} units · {analytics.revenue ? ((c.revenue / analytics.revenue) * 100).toFixed(1) : 0}%</p>
              </div>
            ))}
          </div>
        )}
      </SheetFrame>
    </>
  )
}
