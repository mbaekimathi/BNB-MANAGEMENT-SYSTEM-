import { AnimatePresence } from 'framer-motion'
import {
  ArrowUpRight, BedDouble, Building2, CalendarClock, Pencil, Phone, Receipt,
  RefreshCw, Search, Users, Wallet,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Empty, ErrorNote, Flash, Loading, PageHeader, Panel, Pill, Select, Stat, type Tone } from '../components/hr/ui'
import { type Employee } from '../lib/api'
import {
  bnb, clientKey, stayLength, type Booking, type BookingStatus,
} from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import { clientPath } from '../lib/roles'
import { EditStay } from './EditStay'
import { RangePanel, useRange } from './accounts/reportTools'
import { participantsOf } from './accounts/reportDoc'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

const fmtDT = (iso: string) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()

const STATUS_TONE: Record<BookingStatus, Tone> = { reserved: 'amber', occupied: 'blue', completed: 'slate', credit: 'amber', cancelled: 'red' }
const KIND_TONE: Record<string, Tone> = { reservation: 'amber', stay: 'blue', day_rest: 'green' }

const STATUS_FILTERS: { value: BookingStatus | ''; label: string }[] = [
  { value: '', label: 'All statuses' },
  { value: 'reserved', label: 'Reserved' },
  { value: 'occupied', label: 'In house' },
  { value: 'completed', label: 'Completed' },
  { value: 'credit', label: 'Credit' },
  { value: 'cancelled', label: 'Cancelled' },
]

const KIND_FILTERS: { value: Booking['kind'] | ''; label: string }[] = [
  { value: '', label: 'All types' },
  { value: 'stay', label: 'Stay' },
  { value: 'reservation', label: 'Reservation' },
  { value: 'day_rest', label: 'Day rest' },
]

/** Every booking transacted at the branch inside the picked period — a stay
 *  overlapping it, or one with something recorded inside it (a registration,
 *  a payment, a package sale, a voucher). Rows open for editing. */
export default function BranchTransactionsPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const { fromD, toD, setFromD, setToD, from, to, inRange } = useRange(null, null, me.id)
  const bookings = useApi(
    () => bnb.bookings({ activity_from: from.toISOString(), activity_to: to.toISOString(), limit: 500 }),
    [fromD, toD],
  )
  const rooms = useApi(bnb.rooms)
  const pkgs = useApi(bnb.packages)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<BookingStatus | ''>('')
  const [kind, setKind] = useState<Booking['kind'] | ''>('')
  const [editing, setEditing] = useState<Booking | null>(null)
  const [flash, setFlash] = useState({ text: '', bad: false })

  const txns = useMemo(
    () => (bookings.data ?? []).slice().sort((a, b) => b.created_at.localeCompare(a.created_at)),
    [bookings.data],
  )
  const match = (b: Booking) =>
    !q ||
    `${b.guest_name} ${b.room_name} ${b.guest_phone} ${b.guest_email} ${b.guest_id_number} ${b.tax_reference} ${(b.companions ?? []).map((c) => `${c.name} ${c.phone}`).join(' ')}`
      .toLowerCase()
      .includes(q.trim().toLowerCase())
  const list = txns.filter(match).filter((b) => (!status || b.status === status) && (!kind || b.kind === kind))
  const billed = list.reduce((s, b) => s + (b.status === 'cancelled' ? 0 : Number(b.bill)), 0)
  const paid = list.reduce((s, b) => s + (b.status === 'cancelled' ? 0 : Number(b.paid)), 0)
  const due = list.reduce((s, b) => s + Math.max(0, Number(b.balance)), 0)
  const th = `px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider ${t.muted}`

  /** The report's participants — each member's share of the money filed in
   *  the window (payment legs plus registration deposits), printed bold
   *  under the title. */
  const participants = useMemo(
    () =>
      participantsOf(
        (bookings.data ?? []).flatMap((b) => [
          ...(b.payments ?? [])
            .filter((p) => !p.voided_at && inRange(p.created_at))
            .map((p) => [p.created_by_name, Number(p.amount)] as const),
          ...(Number(b.deposit ?? 0) > 0 && inRange(b.created_at) ? [[b.created_by_name, Number(b.deposit)] as const] : []),
        ]),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookings.data, fromD, toD],
  )

  const ready = Boolean(bookings.data)
  const error = bookings.error
  const loading = bookings.loading && !ready

  /** A saved booking replaces its row — the edit sheet stays on the fresh copy. */
  const saved = (next: Booking) => {
    bookings.setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
    setEditing(next)
  }

  return (
    <div className="space-y-5">
      <PageHeader t={t} icon={item.icon} title={item.label} text={item.description} />

      {!me.branch ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there are no transactions to show. Ask your manager or IT support to allocate you."
          />
        </Panel>
      ) : (
        <div data-report-root className="space-y-5">
          <RangePanel t={t} fromD={fromD} toD={toD} setFromD={setFromD} setToD={setToD} ready={ready} title="Branch transactions" me={me} item={item} allowFuture participants={participants} />

          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <Stat t={t} i={0} icon={Receipt} label="Transactions" value={bookings.data ? list.length : '—'} hint="stays, reservations & day rests" />
            <Stat t={t} i={1} icon={CalendarClock} label="Billed" value={bookings.data ? formatMoney(billed) : '—'} />
            <Stat t={t} i={2} icon={Wallet} label="Collected" value={bookings.data ? formatMoney(paid) : '—'} />
            <Stat t={t} i={3} icon={Users} label="Still owed" value={bookings.data ? formatMoney(due) : '—'} hint="open balances" />
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="relative sm:max-w-xs sm:flex-1 sm:self-center">
              <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search guest, room, phone or tax ref"
                className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
              />
            </div>
            <div className="flex flex-wrap items-end gap-2 sm:ml-auto">
              <div className="w-36">
                <Select t={t} label="Type" value={kind} onChange={(e) => setKind(e.target.value as Booking['kind'] | '')}>
                  {KIND_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                </Select>
              </div>
              <div className="w-36">
                <Select t={t} label="Status" value={status} onChange={(e) => setStatus(e.target.value as BookingStatus | '')}>
                  {STATUS_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                </Select>
              </div>
              <Button t={t} variant="ghost" onClick={bookings.reload}>
                <RefreshCw className={`size-3.5 ${bookings.loading ? 'animate-spin' : ''}`} /> Refresh
              </Button>
            </div>
          </div>

          <Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />

          {error ? (
            <Panel t={t}><ErrorNote t={t} message={error} onRetry={bookings.reload} /></Panel>
          ) : loading ? (
            <Panel t={t}><Loading t={t} /></Panel>
          ) : (
            <Panel
              t={t}
              title="Transactions"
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
                  text={txns.length ? 'Try a different search or status.' : 'Pick another day, period, month or year above — every booking transacted in the window appears here.'}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[80rem] table-fixed border-collapse">
                    <thead>
                      <tr className={`border-b ${t.sidebarDivider}`}>
                        <th className={th}>Guest</th>
                        <th className={`w-32 ${th}`}>Booking</th>
                        <th className={`w-40 ${th}`}>Room</th>
                        <th className={`w-44 ${th}`}>Stay</th>
                        <th className={`w-40 ${th}`}>Registered</th>
                        <th className={`w-28 ${th} text-right`}>Billed</th>
                        <th className={`w-28 ${th} text-right`}>Paid</th>
                        <th className={`w-28 ${th} text-right`}>Balance</th>
                        <th className={`w-24 ${th} text-right`}><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((b) => (
                        <TxnRow
                          key={b.id} t={t} b={b}
                          to={`${clientPath(me)}/${encodeURIComponent(clientKey(b))}`}
                          onEdit={() => { setFlash({ text: '', bad: false }); setEditing(b) }}
                        />
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className={`border-t ${t.sidebarDivider}`}>
                        <td colSpan={5} className={`px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider ${t.muted}`}>
                          Totals · {list.length} {list.length === 1 ? 'transaction' : 'transactions'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs font-bold tabular-nums">{formatMoney(billed)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{formatMoney(paid)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs font-bold tabular-nums">{formatMoney(due)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </Panel>
          )}
        </div>
      )}

      <AnimatePresence>
        {editing && (
          <EditStay
            key={editing.id} t={t} b={editing} rooms={rooms.data ?? []} packages={(pkgs.data ?? []).filter((x) => x.status === 'active')} me={me}
            onClose={() => setEditing(null)}
            onDone={(next, message) => {
              saved(next)
              if (message) setFlash({ text: message, bad: false })
            }}
          />
        )}
      </AnimatePresence>
    </div>
  )
}

/** One transaction row — the guest, the stay and its money, plus the edit and
 *  client-portal actions. */
function TxnRow({ t, b, to, onEdit }: { t: WorkspaceTheme; b: Booking; to: string; onEdit: () => void }) {
  const balance = Number(b.balance)
  return (
    <tr className={`border-b transition-colors last:border-b-0 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] ${t.sidebarDivider}`}>
      <td className="max-w-0 px-3 py-3 align-top">
        <Link to={to} title={`Open ${b.guest_name}'s portal`} className="group flex min-w-0 gap-3">
          <span className={`grid size-10 shrink-0 place-items-center text-xs font-bold ${t.radius} ${t.iconBox}`}>
            {initials(b.guest_name)}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold group-hover:underline">{b.guest_name}</span>
            {b.guest_phone && (
              <span className={`block truncate text-xs ${t.muted}`}>
                <Phone className="mr-1 inline size-3" />{b.guest_phone}
              </span>
            )}
            <span className={`block truncate text-[11px] ${t.muted}`}>#{b.id}</span>
          </span>
        </Link>
      </td>
      <td className="px-3 py-3 align-top">
        <div className="flex flex-col items-start gap-1.5">
          <Pill tone={KIND_TONE[b.kind] ?? 'slate'}>{b.kind_label}</Pill>
          <Pill tone={STATUS_TONE[b.status] ?? 'slate'}>{b.status_label}</Pill>
        </div>
      </td>
      <td className="px-3 py-3 align-top text-xs">
        <p className={`flex items-center gap-1.5 font-medium ${b.room_name ? '' : 'text-amber-600 dark:text-amber-400'}`}>
          <BedDouble className="size-3.5 shrink-0" /><span className="truncate">{b.room_name ?? 'Not allocated'}</span>
        </p>
        <p className={`mt-1 ${t.muted}`}>
          <Users className="mr-1 inline size-3" />{b.guests} {b.guests === 1 ? 'guest' : 'guests'}
        </p>
      </td>
      <td className="px-3 py-3 align-top text-xs">
        <p className="flex items-center gap-1.5 whitespace-nowrap"><CalendarClock className="size-3.5 shrink-0" />{fmtDT(b.start)}</p>
        <p className="whitespace-nowrap pl-5">→ {fmtDT(b.end)}</p>
        <p className={`mt-0.5 pl-5 ${t.muted}`}>{stayLength(b)}</p>
      </td>
      <td className="px-3 py-3 align-top text-xs">
        <p className="whitespace-nowrap">{fmtDT(b.created_at)}</p>
        {b.created_by_name && <p className={`mt-0.5 truncate ${t.muted}`}>by {b.created_by_name}</p>}
      </td>
      <td className="whitespace-nowrap px-3 py-3 align-top text-right text-xs font-semibold tabular-nums">{formatMoney(b.bill)}</td>
      <td className="whitespace-nowrap px-3 py-3 align-top text-right text-xs font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">{formatMoney(b.paid)}</td>
      <td className={`whitespace-nowrap px-3 py-3 align-top text-right text-xs font-semibold tabular-nums ${balance > 0 ? 'text-amber-600 dark:text-amber-400' : balance < 0 ? 'text-blue-600 dark:text-blue-400' : t.muted}`}>
        {formatMoney(balance)}
      </td>
      <td className="px-3 py-3 align-top">
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button" onClick={onEdit} title="Edit this transaction"
            className={`inline-grid size-9 place-items-center transition hover:brightness-95 dark:hover:brightness-125 ${t.radius} ${t.chip}`}
          >
            <Pencil className="size-4" />
          </button>
          <Link
            to={to}
            title={`Open ${b.guest_name}'s portal`}
            className={`inline-grid size-9 place-items-center ${t.radius} ${t.iconButton}`}
          >
            <ArrowUpRight className="size-4" />
          </Link>
        </div>
      </td>
    </tr>
  )
}
