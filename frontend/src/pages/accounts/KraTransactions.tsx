import { AnimatePresence } from 'framer-motion'
import {
  ArrowDownToLine, ArrowUpRight, Banknote, FileCheck2, HandCoins, KeyRound, Pencil, Printer,
  Receipt, RefreshCw, Search, ShoppingCart, Wallet, type LucideIcon,
} from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import { Button, Empty, ErrorNote, Input, Loading, Panel, Pill, Stat, type Tone } from '../../components/hr/ui'
import { parseApiError } from '../../lib/api'
import { bnb, clientKey, DRAWING_LABEL, type KraTxnKind } from '../../lib/bnb'
import { formatDate, formatMoney, useApi } from '../../lib/hr'
import type { WorkspaceTheme } from '../../lib/workspaces'
import { Dialog, DialogFooter } from './Dialog'
import { printReport, type ReportDocMeta } from './reportDoc'
import {
  CellLink, clientDest, downloadCsv, esc, fmtDT, ListTable, RangePanel,
  SheetBoundary, SheetFrame, SheetHead, TD, TH, TXT, useReportRange,
} from './reportTools'
import type { AccountPageProps } from './types'

/** Every transaction kind that can carry a KRA code — mirrors the record
 *  tables the backend's KraCode kind choices point at. */
const KIND_META: Record<KraTxnKind, { label: string; plural: string; icon: LucideIcon; tone: Tone }> = {
  payment: { label: 'Payment', plural: 'Payments', icon: Wallet, tone: 'green' },
  deposit: { label: 'Deposit', plural: 'Deposits', icon: HandCoins, tone: 'green' },
  expense: { label: 'Expense', plural: 'Expenses', icon: Banknote, tone: 'red' },
  stock: { label: 'Stock purchase', plural: 'Stock purchases', icon: ShoppingCart, tone: 'blue' },
  drawing: { label: 'Drawing', plural: 'Drawings', icon: ArrowDownToLine, tone: 'slate' },
}
const KIND_FILTERS: (KraTxnKind | '')[] = ['', 'payment', 'deposit', 'expense', 'stock', 'drawing']

/** What the table shows — and what Print/PDF/CSV emit. */
type KraView = 'all' | 'kra' | 'missing'
const VIEW_FILTERS: { id: KraView; label: string }[] = [
  { id: 'all', label: 'All transactions' },
  { id: 'kra', label: 'With KRA code' },
  { id: 'missing', label: 'Missing KRA code' },
]

/** One row in the KRA ledger — a real money record plus the code attached
 *  to it (when one was entered). */
interface Txn {
  /** `${kind}:${recordId}` — also the KRA code map key. */
  key: string
  kind: KraTxnKind
  recordId: number
  at: string
  title: string
  sub: string
  channel: string
  by: string | null
  amount: number | null
  pending?: boolean
  link: string | null
}

export default function KraTransactions(props: AccountPageProps) {
  return (
    <SheetBoundary t={props.t}>
      <KraBody {...props} />
    </SheetBoundary>
  )
}

function KraBody({ t, me, item, branch, scope }: AccountPageProps) {
  const { fromD, toD, setFromD, setToD, sessionLabel, sessionFilter, from, to, inRange, rangeText , tillsApi } = useReportRange(me, branch)
  const fromISO = from.toISOString()
  const toISO = to.toISOString()
  const bookings = useApi(() => bnb.bookings({ activity_from: fromISO, activity_to: toISO, limit: 500, branch }), [fromISO, toISO, branch])
  const expenses = useApi(() => bnb.expenses({ from: fromISO, to: toISO, limit: 500, branch }), [fromISO, toISO, branch])
  const purchases = useApi(() => bnb.purchases({ from: fromISO, to: toISO, limit: 500, branch }), [fromISO, toISO, branch])
  const codes = useApi(() => bnb.kraCodes({ branch }), [branch])

  /** Codes entered this session — layered over the fetched set so the table
   *  updates instantly after a save without a refetch. */
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [kind, setKind] = useState<KraTxnKind | ''>('')
  const [kraView, setKraView] = useState<KraView>('all')
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<Txn | null>(null)
  const [printDoc, setPrintDoc] = useState<ReportDocMeta | null>(null)
  const [saving, setSaving] = useState(false)
  const [dlgMsg, setDlgMsg] = useState('')

  const codeMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of codes.data ?? []) m.set(`${c.kind}:${c.record_id}`, c.code)
    return m
  }, [codes.data])
  const codeOf = (x: { kind: KraTxnKind; recordId: number }) =>
    overrides[`${x.kind}:${x.recordId}`] ?? codeMap.get(`${x.kind}:${x.recordId}`) ?? ''

  const txns = useMemo<Txn[]>(() => {
    const rows: Txn[] = []
    for (const b of bookings.data ?? []) {
      const portal = clientDest(me, clientKey(b))
      for (const p of b.payments ?? []) {
        /** Payments file under their till stamp (`created_at`) — the same
         *  window the holding session's report buckets them in. */
        const at = p.created_at
        if (p.voided_at || !inRange(at)) continue
        rows.push({
          key: `payment:${p.id}`, kind: 'payment', recordId: p.id, at,
          title: p.payer || b.guest_name,
          sub: `${b.guest_name} · ${b.room_name ?? 'Room not allocated'} · receipt ${p.receipt_number || '—'}${p.reference ? ` · ref ${p.reference}` : ''}${p.paid_at ? ` · paid ${fmtDT(p.paid_at)}` : ''}${p.note ? ` · ${p.note}` : ''}`,
          channel: p.method_label,
          by: null,
          amount: Number(p.amount),
          link: portal,
        })
      }
      if (Number(b.deposit ?? 0) > 0 && inRange(b.created_at))
        rows.push({
          key: `deposit:${b.id}`, kind: 'deposit', recordId: b.id, at: b.created_at,
          title: b.guest_name,
          sub: `Deposit on registration · ${b.room_name ?? 'Room not allocated'} · booking #${b.id}`,
          channel: 'Deposit',
          by: b.created_by_name,
          amount: Number(b.deposit),
          link: portal,
        })
    }
    for (const e of expenses.data ?? [])
      rows.push({
        key: `expense:${e.id}`, kind: 'expense', recordId: e.id, at: e.created_at,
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
        key: `stock:${s.id}`, kind: 'stock', recordId: s.id, at: s.created_at,
        title: s.item,
        sub: `${s.quantity} × ${formatMoney(s.unit_price)} · ${s.supplier_name}`,
        channel: s.payment_status_label,
        by: s.created_by_name,
        amount: -Number(s.total),
        pending: s.payment_status === 'pending',
        link: null,
      })
    for (const s of sessionFilter.sessions)
      for (const d of s.drawings ?? [])
        if (inRange(d.created_at))
          rows.push({
            key: `drawing:${d.id}`, kind: 'drawing', recordId: d.id, at: d.created_at,
            title: d.given_to || 'Till drawing',
            sub: `${d.reason || 'Till drawing'} · session #${s.id}`,
            channel: DRAWING_LABEL[d.method] ?? d.method,
            by: d.created_by_name,
            amount: -Number(d.amount),
            link: null,
          })
    return rows.sort((a, b) => b.at.localeCompare(a.at))
  }, [bookings.data, expenses.data, purchases.data, sessionFilter.sessions, inRange, me])

  const counts = useMemo(() => {
    let coded = 0
    for (const x of txns) if (codeOf(x)) coded += 1
    return { total: txns.length, coded, missing: txns.length - coded }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txns, codeMap, overrides])

  const query = q.trim().toLowerCase()
  const list = txns
    .filter((x) => !kind || x.kind === kind)
    .filter((x) => (kraView === 'all' ? true : kraView === 'kra' ? !!codeOf(x) : !codeOf(x)))
    .filter((x) => !query || `${x.title} ${x.sub} ${x.channel} ${x.by ?? ''} ${codeOf(x)}`.toLowerCase().includes(query))

  const totals = useMemo(
    () => ({
      inn: txns.filter((x) => (x.amount ?? 0) > 0).reduce((s, x) => s + (x.amount ?? 0), 0),
      out: txns.filter((x) => (x.amount ?? 0) < 0 && !x.pending).reduce((s, x) => s - (x.amount ?? 0), 0),
    }),
    [txns],
  )

  const ready = Boolean(bookings.data && expenses.data && purchases.data && codes.data)
  const error = bookings.error || expenses.error || purchases.error || codes.error
  const loading = (bookings.loading || expenses.loading || purchases.loading || codes.loading) && !ready
  const reload = () => { bookings.reload(); expenses.reload(); purchases.reload(); codes.reload() }

  /** Print opens a scope dialog first — the pick is applied to the table
   *  before the snapshot is taken, so the paper matches the choice. */
  function pickPrint(scopeSel: 'all' | 'kra') {
    const doc = printDoc
    flushSync(() => {
      setKraView(scopeSel)
      setPrintDoc(null)
    })
    if (doc) void printReport(scopeSel === 'kra' ? { ...doc, title: `${doc.title} — KRA-coded only` } : doc)
  }

  async function saveCode(txn: Txn, code: string) {
    setSaving(true)
    setDlgMsg('')
    try {
      await bnb.setKraCode({ kind: txn.kind, record_id: txn.recordId, code: code.trim() })
      setOverrides((prev) => ({ ...prev, [txn.key]: code.trim() }))
      setEditing(null)
    } catch (err) {
      setDlgMsg(parseApiError(err).message)
    } finally {
      setSaving(false)
    }
  }

  function buildCsv() {
    const lines: string[] = []
    lines.push(`KRA transactions,${esc(fromD)} to ${esc(toD)}`)
    lines.push('No,Time,Type,Details,Channel,Recorded by,KRA code,Amount')
    list.forEach((x, i) =>
      lines.push(
        [i + 1, x.at, KIND_META[x.kind].label, `${x.title} — ${x.sub}`, x.channel, x.by ?? '', codeOf(x), x.amount == null ? '' : x.amount]
          .map(esc)
          .join(','),
      ),
    )
    downloadCsv(`kra-transactions-${fromD}-to-${toD}.csv`, lines)
  }

  return (
    <div data-report-root className="space-y-5">
      <RangePanel
        t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD}
        onCsv={buildCsv} onRefresh={() => { bookings.reload(); expenses.reload(); purchases.reload(); codes.reload(); tillsApi.reload() }} onPrint={(doc) => setPrintDoc(doc)} ready={ready}
        title="KRA transactions" me={me} item={item}
        sessionLabel={sessionLabel} sessionFilter={sessionFilter} rangeText={rangeText}
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat t={t} i={0} icon={Receipt} label="Transactions" value={ready ? counts.total : '—'} hint="in the picked period" />
        <Stat t={t} i={1} icon={FileCheck2} label="With KRA code" value={ready ? counts.coded : '—'} hint={`${counts.missing} still missing`} />
        <Stat t={t} i={2} icon={Wallet} label="Money in" value={ready ? formatMoney(totals.inn) : '—'} hint="payments & deposits" />
        <Stat t={t} i={3} icon={Banknote} label="Money out" value={ready ? formatMoney(totals.out) : '—'} hint="paid expenses, stock & drawings" />
      </div>

      {/* KRA view + transaction-type filters — what shows here is what prints */}
      <div className="flex flex-wrap gap-2">
        {VIEW_FILTERS.map((v) => {
          const count = v.id === 'all' ? counts.total : v.id === 'kra' ? counts.coded : counts.missing
          return (
            <button
              key={v.id}
              type="button"
              onClick={() => setKraView(v.id)}
              aria-pressed={kraView === v.id}
              className={`inline-flex h-9 items-center gap-2 px-3.5 text-xs font-semibold transition ${t.radius} ${
                kraView === v.id ? `${t.brandMark}` : `${t.chip} hover:brightness-95 dark:hover:brightness-125`
              }`}
            >
              <KeyRound className="size-3.5" />
              {v.label}
              <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-[9px] font-bold tabular-nums dark:bg-white/15">{count}</span>
            </button>
          )
        })}
        <span className={`mx-1 hidden w-px self-stretch border-l sm:block ${t.sidebarDivider}`} />
        {KIND_FILTERS.map((k) => {
          const meta = k ? KIND_META[k] : null
          const Icon = meta?.icon ?? Receipt
          const count = k ? txns.filter((x) => x.kind === k).length : txns.length
          return (
            <button
              key={k || 'all-kinds'}
              type="button"
              onClick={() => setKind(k)}
              aria-pressed={kind === k}
              className={`inline-flex h-9 items-center gap-2 px-3.5 text-xs font-semibold transition ${t.radius} ${
                kind === k ? `${t.brandMark}` : `${t.chip} hover:brightness-95 dark:hover:brightness-125`
              }`}
            >
              <Icon className="size-3.5" />
              {meta?.plural ?? 'All kinds'}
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
            placeholder="Search guest, supplier, receipt or KRA code"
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
        <SheetFrame t={t}>
          <SheetHead
            icon={KeyRound}
            title="KRA transactions"
            sub={`${scope ? `${scope} · ` : ''}${rangeText} · ${kraView === 'kra' ? 'transactions carrying a KRA code' : kraView === 'missing' ? 'transactions missing a KRA code' : 'every transaction in the period'}${kind ? ` · ${KIND_META[kind].plural.toLowerCase()}` : ''}`}
            right={<span className="text-[11px] text-white/70">Date: <span className="font-semibold text-white">{formatDate(toD)}</span></span>}
          />
          {!list.length ? (
            <div className="p-5">
              <Empty
                t={t}
                icon={Receipt}
                title={txns.length ? 'No transactions match your filters' : 'No transactions in this period'}
                text={txns.length ? 'Try a different filter or search.' : 'Pick another day, period, month or year above — every money record in the window appears here.'}
              />
            </div>
          ) : (
            <ListTable>
              <table className="w-full min-w-[64rem] border-collapse text-left text-[11px]">
                <thead>
                  <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                    <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
                    <th className={`${TH} ${t.muted}`}>Time</th>
                    <th className={`${TH} ${t.muted}`}>Type</th>
                    <th className={`${TH} ${t.muted}`}>Details</th>
                    <th className={`${TH} ${t.muted}`}>Channel</th>
                    <th className={`${TH} ${t.muted}`}>Recorded by</th>
                    <th className={`${TH} ${TXT.teal}`}>KRA code</th>
                    <th className={`${TH} text-right ${t.muted}`}>Amount</th>
                    <th className={`${TH} w-16 text-right ${t.muted}`}><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((x, i) => (
                    <TxnRow key={x.key} t={t} x={x} i={i} code={codeOf(x)} onEdit={() => { setDlgMsg(''); setEditing(x) }} />
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                    <td className="px-2 py-2.5" colSpan={7}>Total — {list.length} {list.length === 1 ? 'transaction' : 'transactions'} · {list.filter((x) => codeOf(x)).length} with KRA code</td>
                    <td className="px-2 py-2.5 text-right">
                      {formatMoney(list.filter((x) => (x.amount ?? 0) > 0).reduce((s, x) => s + (x.amount ?? 0), 0) - list.filter((x) => (x.amount ?? 0) < 0 && !x.pending).reduce((s, x) => s - (x.amount ?? 0), 0))}
                    </td>
                    <td className="px-2 py-2.5" />
                  </tr>
                </tfoot>
              </table>
            </ListTable>
          )}
        </SheetFrame>
      )}

      <AnimatePresence>
        {editing && (
          <CodeDialog
            t={t}
            txn={editing}
            code={codeOf(editing)}
            busy={saving}
            message={dlgMsg}
            onClose={() => setEditing(null)}
            onSave={(code) => void saveCode(editing, code)}
          />
        )}
        {printDoc && (
          <PrintDialog t={t} coded={counts.coded} total={counts.total} onPick={pickPrint} onClose={() => setPrintDoc(null)} />
        )}
      </AnimatePresence>
    </div>
  )
}

/** One ledger row — the KRA code cell is the editable one; clicking it (or
 *  the pencil) opens the code popup. */
function TxnRow({ t, x, i, code, onEdit }: { t: WorkspaceTheme; x: Txn; i: number; code: string; onEdit: () => void }) {
  const meta = KIND_META[x.kind]
  return (
    <tr className="odd:bg-slate-50/70 dark:odd:bg-white/[0.02]">
      <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
      <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(x.at)}</td>
      <td className={TD}>
        <Pill tone={meta.tone}>
          <meta.icon className="mr-1 size-3" /> {meta.label}
        </Pill>
        {x.pending && <span className="mt-1 block text-[10px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">Pending</span>}
      </td>
      <td className={`${TD} max-w-[18rem]`}>
        <CellLink to={x.link} title="Open client portal" className="block truncate text-xs font-semibold">{x.title}</CellLink>
        <span className={`block truncate ${t.muted}`}>{x.sub}</span>
      </td>
      <td className={`${TD} ${t.muted}`}>{x.channel || '—'}</td>
      <td className={`${TD} ${t.muted}`}>{x.by || '—'}</td>
      <td className={TD}>
        <span className="inline-flex max-w-full items-center gap-1.5">
          {/* The code text stays a span — the print clone strips buttons, and
           *  the code must survive onto the paper. */}
          <span className={`truncate font-mono text-[11px] ${code ? `font-semibold ${TXT.teal}` : t.muted}`}>{code || '—'}</span>
          <button
            type="button"
            onClick={onEdit}
            title={code ? 'Edit KRA code' : 'Record the KRA code for this transaction'}
            className={`grid size-6 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}
          >
            <Pencil className="size-3" />
          </button>
        </span>
      </td>
      <td className={`${TD} whitespace-nowrap text-right font-semibold ${
        x.amount == null ? t.muted : x.amount > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
      }`}>
        {x.amount == null ? '—' : `${x.amount > 0 ? '+' : '−'}${formatMoney(Math.abs(x.amount))}`}
      </td>
      <td className={`${TD} text-right`}>
        <span className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={onEdit}
            title="Record KRA code"
            className={`inline-grid size-8 place-items-center ${t.radius} ${t.iconButton}`}
          >
            <Pencil className="size-4" />
          </button>
          {x.link && (
            <Link to={x.link} title="Open client portal" className={`inline-grid size-8 place-items-center ${t.radius} ${t.iconButton}`}>
              <ArrowUpRight className="size-4" />
            </Link>
          )}
        </span>
      </td>
    </tr>
  )
}

/** Popup to type or correct the KRA transaction code on one row — a blank
 *  field clears the stored code. */
function CodeDialog({ t, txn, code, busy, message, onClose, onSave }: {
  t: WorkspaceTheme
  txn: Txn
  code: string
  busy: boolean
  message: string
  onClose: () => void
  onSave: (code: string) => void
}) {
  const [value, setValue] = useState(code)
  const meta = KIND_META[txn.kind]
  return (
    <Dialog
      t={t}
      title="KRA transaction code"
      text={`${meta.label} · ${txn.title} · ${formatMoney(Math.abs(txn.amount ?? 0))}`}
      icon={KeyRound}
      onClose={onClose}
      onSubmit={(e: FormEvent) => { e.preventDefault(); onSave(value) }}
      footer={<DialogFooter t={t} message={message} onClose={onClose} busy={busy} submitLabel="Save code" />}
    >
      <div className="flex flex-col gap-3 overflow-y-auto px-5 py-5">
        <Input
          t={t}
          label="KRA transaction code"
          autoFocus
          placeholder="e.g. the eTIMS / invoice code for this transaction"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <p className={`text-xs ${t.muted}`}>Leave blank to remove the code from this transaction.</p>
      </div>
    </Dialog>
  )
}

/** Print scope picker — what goes on the paper: only transactions carrying
 *  a KRA code, or the whole period. */
function PrintDialog({ t, coded, total, onPick, onClose }: {
  t: WorkspaceTheme
  coded: number
  total: number
  onPick: (scope: 'all' | 'kra') => void
  onClose: () => void
}) {
  return (
    <Dialog
      t={t}
      title="Print KRA transactions"
      text={`${coded} of ${total} transactions carry a KRA code`}
      icon={Printer}
      onClose={onClose}
      onSubmit={(e: FormEvent) => { e.preventDefault(); onPick('kra') }}
      footer={
        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
            <Button t={t} variant="ghost" onClick={() => onPick('all')}>All transactions</Button>
            <Button t={t} type="submit">KRA-coded only</Button>
          </div>
        </footer>
      }
    >
      <p className="px-5 py-5 text-sm leading-relaxed">
        Choose what goes on the printed report — only the transactions that
        already carry a KRA transaction code, or every transaction in the
        picked period.
      </p>
    </Dialog>
  )
}
