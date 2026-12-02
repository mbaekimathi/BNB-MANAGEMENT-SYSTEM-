import { ArrowDownToLine, ArrowUpFromLine, Boxes, Building2, Package, ReceiptText, ShoppingCart, TrendingUp, type LucideIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Empty, ErrorNote, Loading, PageHeader, Panel, Pill, Stat } from '../components/hr/ui'
import type { Employee } from '../lib/api'
import { bnb, type KioskItem, type KioskMovement, type KioskReceipt } from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'
import { downloadCsv, esc, fmtDT, RangePanel, SheetBoundary, SheetFrame, SheetHead, sum, TD, TH, useRange } from './accounts/reportTools'

type KioskTab = 'receipts' | 'sales' | 'movements' | 'stock'

const TABS: { id: KioskTab; label: string; icon: LucideIcon; title: string }[] = [
  { id: 'receipts', label: 'Receipts', icon: ReceiptText, title: 'Kiosk receipts' },
  { id: 'sales', label: 'Sales report', icon: TrendingUp, title: 'Kiosk sales report' },
  { id: 'movements', label: 'Stock movement', icon: Boxes, title: 'Kiosk stock movement report' },
  { id: 'stock', label: 'Stock report', icon: Package, title: 'Kiosk stock report' },
]

const METHOD_HUE = { cash: 'amber', mpesa: 'green', visa: 'blue', other: 'slate' } as const

export default function KioskReportsPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const [tab, setTab] = useState<KioskTab>('receipts')
  const { fromD, toD, setFromD, setToD, from, to, inRange } = useRange()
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

  /** Sales rolled up per item for the selected period. */
  const sales = useMemo(() => {
    const sold = inRangeMoves.filter((m) => m.reason === 'sale')
    const perItem = new Map<number, { name: string; category: string; qty: number; revenue: number }>()
    for (const m of sold) {
      const row = perItem.get(m.item) ?? { name: m.item_name, category: '', qty: 0, revenue: 0 }
      const it = items.data?.find((x) => x.id === m.item)
      row.category = it?.category_label ?? row.category
      row.qty += m.quantity
      row.revenue += Number(m.amount ?? 0)
      perItem.set(m.item, row)
    }
    const byMethod = (m: string) => sum(inRangeReceipts.filter((r) => r.method === m).map((r) => Number(r.total)))
    return {
      rows: [...perItem.values()].sort((a, b) => b.revenue - a.revenue),
      units: sum(sold.map((m) => m.quantity)),
      revenue: sum(sold.map((m) => Number(m.amount ?? 0))),
      cash: byMethod('cash'),
      mpesa: byMethod('mpesa'),
      visa: byMethod('visa'),
      other: byMethod('other'),
    }
  }, [inRangeMoves, inRangeReceipts, items.data])

  /** Stock report — current levels plus the period's in/sold/other-out per item. */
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
    }
  }, [items.data, inRangeMoves])

  function buildCsv() {
    const lines: string[] = [`${active.title},${esc(fromD)} to ${esc(toD)}`, '']
    if (tab === 'receipts') {
      lines.push('Receipt,Date,Items,Method,Served by,Total')
      for (const r of inRangeReceipts)
        lines.push([r.number, r.created_at, r.lines.map((l) => `${l.item_name} x${l.quantity}`).join('; '), r.method_label, r.created_by_name ?? '', r.total].map(esc).join(','))
      lines.push(['', '', '', '', 'Total', sum(inRangeReceipts.map((r) => Number(r.total))).toFixed(2)].map(esc).join(','))
    } else if (tab === 'sales') {
      lines.push('Item,Category,Units sold,Revenue')
      for (const r of sales.rows)
        lines.push([r.name, r.category, r.qty, r.revenue.toFixed(2)].map(esc).join(','))
      lines.push(['Total', '', sales.units, sales.revenue.toFixed(2)].map(esc).join(','))
      lines.push('')
      lines.push(`Cash,${sales.cash.toFixed(2)}`, `M-Pesa,${sales.mpesa.toFixed(2)}`, `Visa,${sales.visa.toFixed(2)}`, `Other,${sales.other.toFixed(2)}`)
    } else if (tab === 'movements') {
      lines.push('Date,Item,Direction,Reason,Qty,Cost/price,Balance,Ref,By,Note')
      for (const m of inRangeMoves)
        lines.push([m.created_at, m.item_name, m.kind_label, m.reason_label, `${m.kind === 'in' ? '+' : '-'}${m.quantity}`, m.unit_price ?? '', m.balance_after, m.receipt_number ?? m.purchase_number ?? '', m.created_by_name ?? '', m.note].map(esc).join(','))
    } else {
      lines.push('Item,Category,Price,Stock in,Sold,Other out,On hand,Stock value')
      for (const r of stock.rows)
        lines.push([r.item.name, r.item.category_label, r.item.price, r.in, r.sold, r.otherOut, r.item.quantity, r.value.toFixed(2)].map(esc).join(','))
      lines.push(['Total', '', '', '', '', '', stock.units, stock.value.toFixed(2)].map(esc).join(','))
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
            ) : tab === 'receipts' ? (
              <ReceiptsTab t={t} receipts={inRangeReceipts} />
            ) : tab === 'sales' ? (
              <SalesTab t={t} sales={sales} receipts={inRangeReceipts} />
            ) : tab === 'movements' ? (
              <MovementsTab t={t} moves={inRangeMoves} />
            ) : (
              <StockTab t={t} stock={stock} />
            )}
          </div>
        </SheetBoundary>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Receipts                                                             */
/* ------------------------------------------------------------------ */

function ReceiptsTab({ t, receipts }: { t: WorkspaceTheme; receipts: KioskReceipt[] }) {
  const total = sum(receipts.map((r) => Number(r.total)))
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
        <Stat t={t} i={0} icon={ReceiptText} label="Receipts" value={receipts.length} />
        <Stat t={t} i={1} icon={ShoppingCart} label="Items sold" value={sum(receipts.flatMap((r) => r.lines).map((l) => l.quantity))} />
        <Stat t={t} i={2} icon={TrendingUp} label="Sales total" value={formatMoney(total)} />
      </div>
      <SheetFrame t={t}>
        <SheetHead icon={ReceiptText} title="Kiosk receipts" sub="Every sale the kiosk has issued in the period" />
        {!receipts.length ? (
          <div className="p-5">
            <Empty t={t} icon={ReceiptText} title="No receipts in this period" text="Sales recorded on the Items & stock page issue a receipt here." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="rtable w-full min-w-[48rem] border-collapse text-left text-[11px]">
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
                    <td className={TD}><Pill tone={METHOD_HUE[r.method] ?? 'slate'}>{r.method_label}</Pill></td>
                    <td className={`${TD} ${t.muted}`}>{r.created_by_name ?? '—'}</td>
                    <td className={`${TD} text-right font-semibold`}>{formatMoney(r.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                  <td className="px-2 py-2.5" colSpan={5}>Total — {receipts.length} {receipts.length === 1 ? 'receipt' : 'receipts'}</td>
                  <td className="px-2 py-2.5 text-right">{formatMoney(total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </SheetFrame>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Sales report                                                         */
/* ------------------------------------------------------------------ */

function SalesTab({ t, sales, receipts }: {
  t: WorkspaceTheme
  sales: { rows: { name: string; category: string; qty: number; revenue: number }[]; units: number; revenue: number; cash: number; mpesa: number; visa: number; other: number }
  receipts: KioskReceipt[]
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat t={t} i={0} icon={ReceiptText} label="Receipts" value={receipts.length} />
        <Stat t={t} i={1} icon={ShoppingCart} label="Units sold" value={sales.units} />
        <Stat t={t} i={2} icon={TrendingUp} label="Kiosk revenue" value={formatMoney(sales.revenue)} />
        <Stat t={t} i={3} icon={Package} label="Items sold" value={sales.rows.length} />
      </div>
      <SheetFrame t={t}>
        <SheetHead icon={TrendingUp} title="Kiosk sales report" sub="What the kiosk sold in the period, per item and per payment channel" />
        {!sales.rows.length ? (
          <div className="p-5">
            <Empty t={t} icon={TrendingUp} title="No sales in this period" text="Item sales from receipts appear here once the kiosk sells something." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="rtable w-full min-w-[36rem] border-collapse text-left text-[11px]">
              <thead>
                <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                  {['Item', 'Category', 'Units sold', 'Revenue'].map((h, i) => (
                    <th key={h} className={`${TH} ${t.muted} ${i > 1 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sales.rows.map((r) => (
                  <tr key={r.name} className="odd:bg-slate-50/70 hover:bg-sky-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                    <td className={`${TD} text-xs font-semibold`}>{r.name}</td>
                    <td className={`${TD} ${t.muted}`}>{r.category || '—'}</td>
                    <td className={`${TD} text-right font-medium`}>{r.qty}</td>
                    <td className={`${TD} text-right font-semibold`}>{formatMoney(r.revenue)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                  <td className="px-2 py-2.5" colSpan={2}>Total</td>
                  <td className="px-2 py-2.5 text-right">{sales.units}</td>
                  <td className="px-2 py-2.5 text-right">{formatMoney(sales.revenue)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {/* Per-channel totals — cash, M-Pesa, Visa and other tenders. */}
        <div className="grid grid-cols-2 divide-x divide-slate-900/5 sm:grid-cols-4 dark:divide-white/5">
          {([['Cash', sales.cash], ['M-Pesa', sales.mpesa], ['Visa', sales.visa], ['Other', sales.other]] as const).map(([label, v]) => (
            <div key={label} className="px-4 py-3">
              <p className={`text-[10px] font-bold uppercase tracking-wider ${t.muted}`}>{label}</p>
              <p className="mt-0.5 font-mono text-sm font-semibold">{formatMoney(v)}</p>
            </div>
          ))}
        </div>
      </SheetFrame>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Stock movement                                                       */
/* ------------------------------------------------------------------ */

function MovementsTab({ t, moves }: { t: WorkspaceTheme; moves: KioskMovement[] }) {
  const inCount = sum(moves.filter((m) => m.kind === 'in').map((m) => m.quantity))
  const outCount = sum(moves.filter((m) => m.kind === 'out').map((m) => m.quantity))
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
        <Stat t={t} i={0} icon={ArrowDownToLine} label="Stocked in" value={`${inCount} units`} />
        <Stat t={t} i={1} icon={ArrowUpFromLine} label="Stocked out" value={`${outCount} units`} />
        <Stat t={t} i={2} icon={Boxes} label="Movements" value={moves.length} />
      </div>
      <SheetFrame t={t}>
        <SheetHead icon={Boxes} title="Kiosk stock movement" sub="Every in and out on the stock ledger for the period" />
        {!moves.length ? (
          <div className="p-5">
            <Empty t={t} icon={Boxes} title="No movements in this period" text="Restocks, sales and write-offs appear here as they happen." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="rtable w-full min-w-[56rem] border-collapse text-left text-[11px]">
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
          </div>
        )}
      </SheetFrame>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Stock report                                                         */
/* ------------------------------------------------------------------ */

function StockTab({ t, stock }: {
  t: WorkspaceTheme
  stock: { rows: { item: KioskItem; in: number; sold: number; otherOut: number; value: number }[]; units: number; value: number; low: number }
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat t={t} i={0} icon={Package} label="Items" value={stock.rows.length} />
        <Stat t={t} i={1} icon={Boxes} label="Units on hand" value={stock.units} />
        <Stat t={t} i={2} icon={TrendingUp} label="Stock value" value={formatMoney(stock.value)} />
        <Stat t={t} i={3} icon={ArrowUpFromLine} label="Low / out" value={stock.low} hint="5 units or fewer" />
      </div>
      <SheetFrame t={t}>
        <SheetHead icon={Package} title="Kiosk stock report" sub="Current levels and value, with the period's in/out per item" />
        {!stock.rows.length ? (
          <div className="p-5">
            <Empty t={t} icon={Package} title="No kiosk items" text="Register items on the Items & stock page first." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="rtable w-full min-w-[52rem] border-collapse text-left text-[11px]">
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
                <tr className="bg-slate-800 text-xs font-bold text-white dark:bg-slate-900">
                  <td className="px-2 py-2.5" colSpan={7}>Total — {stock.rows.length} {stock.rows.length === 1 ? 'item' : 'items'} · {stock.units} units on hand</td>
                  <td className="px-2 py-2.5 text-right">{formatMoney(stock.value)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </SheetFrame>
    </>
  )
}
