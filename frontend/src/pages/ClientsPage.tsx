import { AnimatePresence, motion } from 'framer-motion'
import {
  AlertTriangle, ArrowLeft, ArrowLeftRight, ArrowUpRight, Ban, Banknote, BedDouble, Building2, CalendarClock,
  CalendarMinus, CalendarPlus, Check, ChevronDown, ChevronRight, Contact, Ellipsis, Equal, Eraser, Globe, Hourglass, IdCard,
  Lock, LogIn, LogOut, Mail, MessageSquare, Minus, MoonStar, Package, PackagePlus, Pencil, Phone, PiggyBank, Plus, Printer, Receipt,
  RefreshCw, Search, Star, Ticket, TrendingDown, TrendingUp, Undo2, UserPlus, Users, Wallet, X,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Button, Empty, ErrorNote, Flash, Input, Loading, PageHeader, Panel, Pill, Select, Stat, Textarea, type Tone } from '../components/hr/ui'
import { EmailInput } from '../components/hr/EmailInput'
import { NatIdInput } from '../components/hr/NationalityInput'
import { PhoneInput } from '../components/hr/PhoneInput'
import { parseApiError, type Employee } from '../lib/api'
import {
  COLLECT_METHODS, GUEST_ID_TYPES, PAYMENT_METHODS, bnb, bookingHasNotes, checkoutRelease, clientKey, enabledMethods, methodNeedsRef, stayLength, unusedNights, useBranchProfile, validMethod,
  type AddPackageResult, type Booking, type BookingPayment, type BookingStatus, type CancelSettle, type CheckoutRequest, type ClientProfileResult,
  type ClientRow, type ConvertStayResult, type CreditTransfer, type ExtraPackage, type GuestIdType, type PaymentMethod, type PaymentVoidResult, type PayResult,
  type Room, type RoomChangeOption, type RoomChangeResult, type Voucher,
} from '../lib/bnb'
import { phoneComplete } from '../lib/countries'
import { homePath } from '../lib/roles'
import { formatDate, formatMoney, thisMonth, todayISO, useApi } from '../lib/hr'
import { depositPayment, printPaymentReceipt, receiptPayment, type ReceiptPayment } from './receiptDoc'
import { AllocateRoomDialog } from './ReservationsPage'
import { EditPayment, EditStay, VoidPayment } from './EditStay'
import { CheckinPayFields, TillPick, backdated, blankCheckinPay, checkinPayRequest, suggestTill, useTillPicks, type CheckinPayState } from './CheckinPay'
import { useNow } from '../lib/time'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

const STATUS_TONE: Record<BookingStatus, Tone> = { reserved: 'amber', occupied: 'blue', completed: 'slate', credit: 'amber', cancelled: 'red' }

const fmtD = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' })
const fmtDT = (iso: string) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
/** `datetime-local` value for a Date, in the browser's timezone. */
const localDT = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()

const idLabel = (t: GuestIdType | '') => GUEST_ID_TYPES.find((x) => x.value === t)?.label ?? 'ID'

/** The row's status pills — in-house house name, money flags, holds. */
function ClientPills({ c, system }: { c: ClientRow; system?: boolean }) {
  if (!(c.in_house || c.stays > 1 || c.suspended || c.has_credit || Number(c.credit) > 0 || c.cleared || c.clear_pending)) return null
  return (
    <p className="flex flex-wrap gap-1">
      {c.in_house && <Pill tone="blue">In house{system && c.in_house_at ? ` · ${c.in_house_at}` : ''}</Pill>}
      {c.has_credit && <Pill tone="amber">Credit</Pill>}
      {Number(c.credit) > 0 && <Pill tone="green">Advance {formatMoney(c.credit)}</Pill>}
      {c.suspended && <Pill tone="red">Suspended</Pill>}
      {c.cleared && <Pill tone="slate">History cleared</Pill>}
      {c.clear_pending && <Pill tone="amber">Clear pending</Pill>}
      {!c.in_house && c.stays > 1 && <Pill tone="green">Repeat</Pill>}
    </p>
  )
}

/** Per-branch stay tally chips — a branch-allocated viewer only ever sees
 *  their own house's count. */
function StaysChips({ t, c }: { t: WorkspaceTheme; c: ClientRow }) {
  if (!c.stays_at.length) return <span className={t.muted}>—</span>
  return (
    <span className="flex flex-wrap gap-1">
      {c.stays_at.map((x) => (
        <span key={x.branch} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${t.chip}`}>
          <Building2 className="size-3 opacity-60" />{x.branch} <b className="tabular-nums">{x.stays}</b>
        </span>
      ))}
    </span>
  )
}

/** Balance display — amber while the guest still owes, blue flagging an
 *  overpayment's excess, 'Settled' only when the bill squares to zero. */
const balClass = (n: number) =>
  n > 0 ? 'text-amber-600 dark:text-amber-400' : n < 0 ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400'
const balText = (n: number) => (n > 0 ? formatMoney(n) : n < 0 ? `Excess ${formatMoney(-n)}` : 'Settled')

interface Txn {
  id: string
  date: string
  /** The record's filing stamp (`created_at`) — the ledger sorts on it so a
   *  just-entered row always tops the list even when the money moved earlier. */
  at: string
  kind: string
  detail: string
  ref: string
  payer: string
  amount: number
  /** The receipt's source — a reprint renders the booking plus this transaction. */
  src?: { b: Booking; p: ReceiptPayment }
  /** The raw payment row — desk money can be corrected; markers and house
   *  credit can't, and deposits live on the booking, not the payments table. */
  pay?: { b: Booking; p: BookingPayment }
  /** A nulled payment — it stays listed for audit but counts as no money. */
  voided?: boolean
}

/** Stay-type filters living as sidebar links under the manager's Guest
 *  history. Client keys always carry an id:/ph:/em:/nm: prefix, so these
 *  slugs can never collide with a portal URL. */
const GUEST_FILTERS = ['reservations', 'in-house', 'day-rest'] as const
type GuestFilter = (typeof GUEST_FILTERS)[number]

const GUEST_FILTER_EMPTY: Record<GuestFilter, [title: string, text: string]> = {
  reservations: ['No upcoming reservations', 'Clients with a booking waiting for check-in will appear here.'],
  'in-house': ['Nobody is in house', 'Clients checked in at the branch will appear here.'],
  'day-rest': ['No day-rest guests', 'Clients who booked a day rest will appear here.'],
}

type RangeMode = 'all' | 'day' | 'period' | 'month' | 'year'

const RANGE_MODES: { value: RangeMode; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: 'day', label: 'Day' },
  { value: 'period', label: 'Period' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
]

const d0 = (iso: string) => new Date(`${iso}T00:00`).getTime()

export default function ClientsPage({ item, t, me, base, system, readOnly }: { item: NavItem; t: WorkspaceTheme; me: Employee; base: string; /** List every client in the system (all branches), not just this house. */ system?: boolean; /** View-only portal — clients open for reading, never checking in or editing. */ readOnly?: boolean }) {
  const rooms = useApi(bnb.rooms)
  const [q, setQ] = useState('')
  const [mode, setMode] = useState<RangeMode>('all')
  const [day, setDay] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [month, setMonth] = useState('')
  const [year, setYear] = useState('')
  const nav = useNavigate()
  const { '*': rest = '' } = useParams()
  const section = base.split('/').pop() ?? 'clients'
  /** The role's dashboard — the "All clients" link now lives in the sidebar
   *  and lands here. */
  const dashboard = base.slice(0, base.lastIndexOf('/'))
  const rawKey = rest.startsWith(`${section}/`) ? rest.slice(section.length + 1) : ''
  const filter: GuestFilter | '' = (GUEST_FILTERS as readonly string[]).includes(rawKey) ? (rawKey as GuestFilter) : ''
  const selKey = filter ? '' : rawKey
  const curYear = useNow(60_000).getFullYear()

  /** Switching modes pre-fills sensible defaults so the filter applies right away. */
  const pick = (m: RangeMode) => {
    setMode(m)
    if (m === 'day' && !day) setDay(todayISO())
    if (m === 'month' && !month) setMonth(thisMonth())
    if (m === 'year' && !year) setYear(String(curYear))
  }

  // The server's bill counts every booked room and any extra packages sold —
  // the local n × rate shortcut misses both.
  const charge = (b: Booking) => Number(b.bill)

  /** [start, end) in ms for the picked filter, or null for All time / incomplete input. */
  const range = useMemo<[number, number] | null>(() => {
    if (mode === 'day' && day) return [d0(day), d0(day) + 86400000]
    if (mode === 'period' && from && to) return [Math.min(d0(from), d0(to)), Math.max(d0(from), d0(to)) + 86400000]
    if (mode === 'month' && month) {
      const s = d0(`${month}-01`)
      const d = new Date(s)
      return [s, new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()]
    }
    if (mode === 'year' && year) return [new Date(Number(year), 0, 1).getTime(), new Date(Number(year) + 1, 0, 1).getTime()]
    return null
  }, [mode, day, from, to, month, year])

  /** The server returns clients already grouped + ranged — the table never
   *  loads the booking ledger, whatever its size. `system` widens the
   *  directory to every branch — guest history is a chain-wide client list. */
  const params = {
    ...(range ? { from: new Date(range[0]).toISOString(), to: new Date(range[1]).toISOString() } : {}),
    ...(system ? { scope: 'all' as const } : {}),
  }
  const { data, error, loading, reload } = useApi(() => bnb.clientRollup(params), [params.from, params.to, system])
  /** The directory's money columns read live — payments landing on another
   *  screen refresh in on the client portal's poll cadence. */
  useEffect(() => {
    const id = setInterval(reload, 30_000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const clients = data?.clients ?? []
  const selected = clients.find((c) => c.key === selKey)
  const ranged = clients.filter((c) => c.in_range)
  const years = useMemo(() => (data?.years.length ? data.years : [curYear]), [data, curYear])

  const scoped = ranged.filter((c) =>
    filter === 'reservations' ? c.has_reservation : filter === 'in-house' ? c.in_house : filter === 'day-rest' ? c.has_day_rest : true,
  )
  const match = (c: ClientRow) =>
    !q || `${c.name} ${c.phone} ${c.email} ${c.id_number} ${c.nationality}`.toLowerCase().includes(q.toLowerCase())
  const list = scoped.filter(match)
  const th = `px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider ${t.muted}`
  const thc = `px-3 py-2.5 text-center text-[11px] font-medium uppercase tracking-wider ${t.muted}`

  if (!me.branch) {
    return (
      <div className="space-y-5">
        <PageHeader t={t} icon={item.icon} title={item.label} text={item.description} />
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there are no clients to show. Ask your manager or IT support to allocate you."
          />
        </Panel>
      </div>
    )
  }

  if (selKey) {
    return (
      <div className="space-y-5">
        {!selected ? (
          <Panel t={t}>
            {loading ? (
              <Loading t={t} />
            ) : (
              <Empty
                t={t}
                icon={Contact}
                title="Client not found"
                text="This client link doesn't match anyone who has booked at this branch."
              />
            )}
            <div className="mt-2 flex justify-center">
              <Link to={dashboard}>
                <Button t={t} variant="ghost"><ArrowLeft className="size-3.5" /> All clients</Button>
              </Link>
            </div>
          </Panel>
        ) : (
          <ClientPortal t={t} c={selected} base={base} charge={charge} th={th} rooms={rooms.data ?? []} me={me} system={system} readOnly={readOnly} onChanged={reload} />
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <PageHeader
        t={t}
        icon={item.icon}
        title={item.label}
        text={item.description}
        actions={
          <Button t={t} variant="ghost" onClick={() => { reload(); rooms.reload() }}>
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3">
        <Stat t={t} i={0} icon={Contact} label="Clients" value={data ? scoped.length : '—'} />
        <Stat t={t} i={1} icon={Users} label="Repeat clients" value={data ? scoped.filter((c) => c.stays > 1).length : '—'} />
        <Stat t={t} i={2} icon={BedDouble} label="In house now" value={data ? scoped.filter((c) => c.in_house).length : '—'} />
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
        <div className="relative sm:max-w-xs sm:flex-1">
          <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, phone, email or ID"
            className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
          />
        </div>
        <div className="flex flex-wrap items-end gap-2 lg:ml-auto">
          <div className="w-32">
            <Select t={t} label="Visits" value={mode} onChange={(e) => pick(e.target.value as RangeMode)}>
              {RANGE_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </Select>
          </div>
          {mode === 'day' && (
            <div className="w-40">
              <Input t={t} label="Day" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
            </div>
          )}
          {mode === 'period' && (
            <>
              <div className="w-40">
                <Input t={t} label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div className="w-40">
                <Input t={t} label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
            </>
          )}
          {mode === 'month' && (
            <div className="w-40">
              <Input t={t} label="Month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
            </div>
          )}
          {mode === 'year' && (
            <div className="w-28">
              <Select t={t} label="Year" value={year} onChange={(e) => setYear(e.target.value)}>
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </Select>
            </div>
          )}
        </div>
      </div>

      {error || rooms.error ? (
        <ErrorNote t={t} message={error || rooms.error} onRetry={() => { reload(); rooms.reload() }} />
      ) : loading && !data ? (
        <Panel t={t}><Loading t={t} /></Panel>
      ) : (
        <Panel t={t} title={filter ? item.label : 'Clients'} actions={<Pill tone="blue">{list.length}</Pill>}>
          {!list.length ? (
            <Empty
              t={t}
              icon={Contact}
              title={
                scoped.length
                  ? 'No clients match your search'
                  : filter
                    ? GUEST_FILTER_EMPTY[filter][0]
                    : clients.length
                      ? 'No visits in this period'
                      : 'No clients yet'
              }
              text={
                scoped.length
                  ? 'Try a different search.'
                  : filter
                    ? GUEST_FILTER_EMPTY[filter][1]
                    : clients.length
                      ? 'Pick a different range or switch back to All time.'
                      : 'Guests registered from Reservations or Register client will appear here.'
              }
            />
          ) : (
            <>
              {/* Small screens — each client is a tappable card; the table
                  needs desktop width so it stays a `lg` feature. */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:hidden">
                {list.map((c, i) => (
                  <motion.button
                    key={c.key}
                    type="button"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
                    onClick={() => nav(`${base}/${encodeURIComponent(c.key)}`)}
                    className={`group flex items-start gap-3 p-3.5 text-left transition ${t.radius} ${t.card} ${t.cardHover}`}
                  >
                    <span className={`grid size-10 shrink-0 place-items-center text-xs font-bold ${t.radius} ${t.iconBox}`}>
                      {initials(c.name)}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate text-sm font-semibold">{c.name}</p>
                        <ArrowUpRight className={`mt-0.5 size-4 shrink-0 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 ${t.muted}`} />
                      </div>
                      <ClientPills c={c} system={system} />
                      <p className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] ${t.muted}`}>
                        {c.phone && <span className="inline-flex items-center gap-1"><Phone className="size-3" />{c.phone}</span>}
                        {c.email && <span className="inline-flex items-center gap-1 break-all"><Mail className="size-3" />{c.email}</span>}
                        {c.id_number && <span className="inline-flex items-center gap-1"><IdCard className="size-3" />{c.id_number}</span>}
                      </p>
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <StaysChips t={t} c={c} />
                        <span className={`inline-flex items-center gap-1 text-[11px] ${t.muted}`}>
                          <CalendarClock className="size-3" />{c.last_visit ? formatDate(c.last_visit) : 'No stays'}
                        </span>
                      </p>
                    </div>
                  </motion.button>
                ))}
              </div>

              <div className="hidden overflow-x-auto lg:block">
                <table className="w-full min-w-[46rem] table-fixed border-collapse">
                  <thead>
                    <tr className={`border-b bg-black/[0.02] dark:bg-white/[0.03] ${t.sidebarDivider}`}>
                      <th className={`${system ? 'w-[23%]' : 'w-[27%]'} ${th}`}>Client</th>
                      <th className={`${system ? 'w-[17%]' : 'w-[21%]'} ${th}`}>Contact</th>
                      <th className={`${system ? 'w-[12%]' : 'w-[15%]'} ${th}`}>ID</th>
                      {system && <th className={`w-[12%] ${th}`}>Branch</th>}
                      <th className={`${system ? 'w-[16%]' : 'w-[18%]'} ${th}`}>Stays</th>
                      <th className={`w-14 ${thc}`}>Visits</th>
                      <th className={th}>Last visit</th>
                      <th className={`w-10 ${th}`}><span className="sr-only">Open</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((c, i) => (
                      <motion.tr
                        key={c.key}
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
                        onClick={() => nav(`${base}/${encodeURIComponent(c.key)}`)}
                        className={`cursor-pointer border-b transition-colors last:border-b-0 hover:bg-black/[0.03] dark:hover:bg-white/[0.03] ${t.sidebarDivider}`}
                      >
                        <td className="max-w-0 px-3 py-3">
                          <div className="flex min-w-0 items-center gap-3">
                            <span className={`grid size-10 shrink-0 place-items-center text-xs font-bold ${t.radius} ${t.iconBox}`}>
                              {initials(c.name)}
                            </span>
                            <div className="min-w-0 space-y-1">
                              <Link
                                to={`${base}/${encodeURIComponent(c.key)}`}
                                onClick={(e) => e.stopPropagation()}
                                className="block truncate text-sm font-semibold hover:underline"
                              >
                                {c.name}
                              </Link>
                              <ClientPills c={c} system={system} />
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top text-xs">
                          <p><Phone className="mr-1 inline size-3" />{c.phone || '—'}</p>
                          {c.email && <p className={`mt-0.5 break-all ${t.muted}`}><Mail className="mr-1 inline size-3" />{c.email}</p>}
                        </td>
                        <td className={`px-3 py-3 align-top text-xs ${t.muted}`}>
                          {c.id_number ? `${idLabel(c.id_type)} ${c.id_number}` : '—'}
                        </td>
                        {system && (
                          <td className={`px-3 py-3 align-top text-xs ${t.muted}`}>
                            {c.branches.length ? c.branches.join(' · ') : '—'}
                          </td>
                        )}
                        <td className="px-3 py-3 align-top"><StaysChips t={t} c={c} /></td>
                        <td className="px-3 py-3 align-top text-center">
                          <span className="text-sm font-semibold tabular-nums">{c.visits}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 align-top text-xs font-medium">{c.last_visit ? formatDate(c.last_visit) : '—'}</td>
                        <td className="px-3 py-3 align-top"><ArrowUpRight className={`size-4 ${t.muted}`} /></td>
                      </motion.tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Panel>
      )}
    </div>
  )
}

/** A client's portal: full profile, money ledger and every stay at this branch.
 *  The row comes from the rollup; the booking ledger loads only for this client.
 *  This is the only place a guest can be checked out — the boards link here. */
function ClientPortal({ t, c, base, charge, th, rooms, me, system, readOnly, onChanged }: { t: WorkspaceTheme; c: ClientRow; base: string; charge: (b: Booking) => number; th: string; rooms: Room[]; me: Employee; /** Read the client's chain-wide stay history — other branches' stays render read-only. */ system?: boolean; /** The personal receptionist's portal — every stay reads, nothing acts. */ readOnly?: boolean; onChanged?: () => void }) {
  const { data: bookings, loading, setData, reload: reloadBookings } = useApi(
    () => bnb.bookings({ client: c.key, limit: 500, ...(system ? { scope: 'all' as const } : {}) }),
    [c.key, system],
  )
  /** The branch's live bookings — the re-check-in undo locks once the room a
   *  checked-out stay left is spoken for again. */
  const houseStays = useApi(() => bnb.bookings({ active: '1', limit: 500 }))
  /** A stay this portal can't act on — it belongs to another branch, or the
   *  whole portal is view-only (the personal receptionist's clients). */
  const foreign = (b: Booking) => !!readOnly || (!!system && b.branch !== me.branch)
  const pkgs = useApi(bnb.packages)
  /** Advance-credit offers waiting on a decision — incoming asks this client
   *  to take a checkout's held advance; outgoing waits on the receiver and
   *  the desk can pull it back. */
  const transfers = useApi(() => bnb.creditTransfers({ status: 'pending' }), [c.key])
  /** The ledger polls on the transfers cadence — a payment recorded on
   *  another screen, tab or device reaches this open page on the next tick
   *  instead of waiting on a manual refresh. */
  useEffect(() => {
    const id = setInterval(() => { reloadBookings(); houseStays.reload(); transfers.reload() }, 30_000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const incoming = useMemo(() => (transfers.data ?? []).filter((x) => x.to_key === c.key), [transfers.data, c.key])
  const outgoing = useMemo(() => (transfers.data ?? []).filter((x) => x.from_key === c.key), [transfers.data, c.key])
  /** The accept/decline popup — opens itself when an offer lands on this
   *  client (each new offer pops once); the banner rows below keep showing
   *  what's still waiting. */
  const [transferPop, setTransferPop] = useState(false)
  const popped = useRef<Set<number>>(new Set())
  useEffect(() => {
    const fresh = incoming.filter((x) => !popped.current.has(x.id))
    if (fresh.length) {
      fresh.forEach((x) => popped.current.add(x.id))
      setTransferPop(true)
    }
  }, [incoming])
  const [busy, setBusy] = useState(0)
  /** The stay open in the full edit sheet — dates, billing, payments, packages, referral. */
  const [editingStay, setEditingStay] = useState<Booking | null>(null)
  const [moving, setMoving] = useState<{ b: Booking; dir?: 'up' | 'down' | 'same' } | null>(null)
  const [paying, setPaying] = useState<{ b: Booking; late?: boolean } | null>(null)
  const [editingPay, setEditingPay] = useState<{ b: Booking; p: BookingPayment } | null>(null)
  const [voidingPay, setVoidingPay] = useState<{ b: Booking; p: BookingPayment } | null>(null)
  /** Nulling money is a manager call — receptionists only correct records. */
  const canVoid = me.role === 'branch_manager' || me.role === 'admin' || me.role === 'it_support'
  const [billing, setBilling] = useState<Booking | null>(null)
  const [adding, setAdding] = useState<Booking | null>(null)
  const [cancelling, setCancelling] = useState<Booking | null>(null)
  const [checkingIn, setCheckingIn] = useState<Booking | null>(null)
  const [converting, setConverting] = useState<Booking | null>(null)
  const [allocating, setAllocating] = useState<Booking | null>(null)
  const [checkingOut, setCheckingOut] = useState<Booking | null>(null)
  const [editing, setEditing] = useState(false)
  const [suspending, setSuspending] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [acting, setActing] = useState(false)
  /** The contact/account block folds away behind a dropdown — the card's
   *  default view is just the identity head and the current stay. */
  const [profileOpen, setProfileOpen] = useState(false)
  const [flash, setFlash] = useState({ text: '', bad: false })
  /** Every desk action funnels here — the flash says how it went, and the
   *  portal re-reads its own data (stays, house occupancy, pending transfers)
   *  plus the directory rollup, so the page shows the change without a
   *  browser refresh. */
  const refresh = () => {
    reloadBookings()
    houseStays.reload()
    transfers.reload()
    onChanged?.()
  }
  const nav = useNavigate()
  const location = useLocation()
  /** The sidebar's #cp-* links scroll to the matching section on the page. */
  useEffect(() => {
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [location.hash])
  const now = useNow(30_000).getTime()
  const txns = useMemo(() => {
    const out: Txn[] = []
    for (const b of bookings ?? []) {
      const where = `Booking #${b.id} · ${b.room_name ?? 'Room'}`
      if (b.deposit) out.push({ id: `d${b.id}`, date: b.created_at, at: b.created_at, kind: 'Deposit', detail: where, ref: '', payer: b.guest_name, amount: Number(b.deposit), src: { b, p: depositPayment(b) } })
      for (const p of b.payments ?? []) {
        // Only real money gets a receipt — pay-later markers carry no amount.
        out.push({ id: `p${p.id}`, date: p.paid_at ?? p.created_at, at: p.created_at, kind: p.method_label, detail: where, ref: [p.receipt_number, p.reference, p.note, p.created_by_name && `by ${p.created_by_name}`].filter(Boolean).join(' · '), payer: p.payer, amount: Number(p.amount), src: Number(p.amount) > 0 && !p.voided_at ? { b, p: receiptPayment(p) } : undefined, pay: { b, p }, voided: !!p.voided_at })
      }
    }
    return out.sort((a, b) => b.at.localeCompare(a.at))
  }, [bookings])

  // Live totals come from the booking ledger — the rollup row `c` only refreshes
  // when the directory reloads, so the portal reads its own numbers.
  const live = useMemo(() => {
    const out = { billed: Number(c.billed), paid: Number(c.paid) }
    if (bookings) {
      out.billed = out.paid = 0
      for (const b of bookings) {
        if (b.status === 'cancelled') continue
        out.billed += Number(b.bill)
        out.paid += Number(b.paid)
      }
    }
    return { ...out, balance: out.billed - out.paid }
  }, [bookings, c.billed, c.paid])

  // The stay the guest is on right now — occupied first, else the soonest reservation.
  const current = useMemo(() => {
    const active = (bookings ?? []).filter((b) => b.status === 'occupied' || b.status === 'reserved')
    return active.find((b) => b.status === 'occupied') ?? [...active].sort((a, b) => a.start.localeCompare(b.start))[0] ?? null
  }, [bookings])
  // Nights still to sleep — the booked span less the nights already slept,
  // matching how the bill and the checkout dialog count them.
  const nightsLeft = current ? unusedNights(current, now) : 0
  // The signed position on the bill — what's owed on it, or the advance
  // overpaid past it.
  const todayBal = current ? Number(current.due) - Number(current.held) : 0

  // Credit vouchers across all of the client's bookings — issued by room changes.
  const vouchers = useMemo(() =>
    (bookings ?? [])
      .flatMap((b) => (b.vouchers ?? []).map((v) => ({ ...v, booking: b.id, room: b.room_name ?? 'Room' })))
      .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    [bookings])

  async function doCheckout(b: Booking, req?: CheckoutRequest, movedTo?: string) {
    setBusy(b.id)
    setFlash({ text: '', bad: false })
    try {
      const next = await bnb.checkoutBooking(b.id, req)
      const held = checkoutRelease(b, now)
      setData((l) => l?.map((x) => (x.id === b.id ? next : x)) ?? null)
      if (req?.settle === 'transfer' && next.status === 'occupied') {
        // The offer parks the checkout — the stay waits on the receiver.
        setFlash({
          text: `${formatMoney(held)} offered to ${movedTo ?? 'the other client'} — ${b.guest_name} stays in house until they accept.`,
          bad: false,
        })
      } else {
        const settle = held > 0
          ? req?.settle === 'refund'
            ? ` ${formatMoney(held)} held refunded.`
            : ` The house holds ${formatMoney(held)} as advance credit on their account.`
          : ''
        setFlash({
          text: next.status === 'credit'
            ? `${b.guest_name} checked out of ${b.room_name} on credit — ${formatMoney(next.balance)} still due.`
            : `${b.guest_name} checked out of ${b.room_name}.${settle}`,
          bad: false,
        })
      }
      refresh()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
    } finally {
      setBusy(0)
    }
  }

  /** Spend the client's outstanding house-held credit on a booking — every
   *  unredeemed voucher on their rollup key settles onto the bill. */
  async function redeem(b: Booking) {
    setBusy(b.id)
    setFlash({ text: '', bad: false })
    try {
      const r = await bnb.redeemCredit(b.id)
      setData((l) => l?.map((x) => (x.id === b.id ? r.booking : x)) ?? null)
      setFlash({ text: `${formatMoney(r.applied.amount)} advance credit applied to ${b.guest_name}'s bill.`, bad: false })
      refresh()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
    } finally {
      setBusy(0)
    }
  }

  /** Anything to settle asks first — owed on the bill goes on credit by
   *  choice; the advance an early checkout releases refunds or stays with
   *  the house. */
  function checkout(b: Booking) {
    if (Number(b.due) > 0 || checkoutRelease(b, now) > 0) setCheckingOut(b)
    else void doCheckout(b)
  }

  /** The room the stay left is spoken for again — a guest in house, or a
   *  live booking over the span a re-check-in restores, locks the undo. A
   *  later stay that already ran on the room doesn't show here; the server
   *  still refuses it and the flash says why. */
  const recheckinLocked = (b: Booking) => {
    if (b.room == null) return false
    const end = Math.max(new Date(b.pre_checkout_end ?? b.end).getTime(), now)
    return (houseStays.data ?? []).some((x) =>
      x.id !== b.id && x.room === b.room && (
        x.status === 'occupied' ||
        (new Date(x.start).getTime() < end && new Date(x.end).getTime() > now)
      ))
  }

  /** Undo a mistaken checkout — the stay reopens occupied on its original
   *  span; the server still refuses once the room has moved on. */
  async function recheckin(b: Booking) {
    setBusy(b.id)
    setFlash({ text: '', bad: false })
    try {
      const next = await bnb.recheckinBooking(b.id)
      setData((l) => l?.map((x) => (x.id === b.id ? next : x)) ?? null)
      setFlash({ text: `${b.guest_name} is checked back into ${b.room_name}.`, bad: false })
      refresh()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
    } finally {
      setBusy(0)
    }
  }

  // A stay the client checked out of while still owing — live from the ledger
  // so the pill shows before the directory reloads.
  const hasCredit = c.has_credit || (bookings ?? []).some((b) => b.status === 'credit')
  // What they still owe across those out-on-credit stays — the check-in
  // dialog flags it so the desk knows there's a balance to collect.
  const owed = (bookings ?? [])
    .filter((b) => b.status === 'credit')
    .reduce((s, b) => s + Math.max(0, Number(b.balance)), 0)

  /** The room record behind the live stay — gives the type label and capacity. */
  const roomInfo = current?.room != null ? rooms.find((r) => r.id === current.room) : undefined

  /** Profile edits and suspension fan out to this branch's bookings — a
   *  client whose stays are all elsewhere is read-only here. */
  const local = (bookings ?? []).some((b) => !foreign(b))
  /** Stays this branch can act on — the top-right Actions menu picks among them. */
  const actionable = (bookings ?? []).filter((b) => !foreign(b))

  /** Lift a suspension — the client can book again straight away. */
  async function reinstate() {
    setActing(true)
    setFlash({ text: '', bad: false })
    try {
      await bnb.updateClient(c.key, { status: 'active' })
      setFlash({ text: `${c.name} reinstated — they can make bookings again.`, bad: false })
      refresh()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
    } finally {
      setActing(false)
    }
  }

  /** Take back a reset request still waiting on the manager — the stays
   *  unlock as soon as it leaves the queue. */
  async function cancelReset() {
    setFlash({ text: '', bad: false })
    try {
      await bnb.cancelClientClear(c.key)
      setFlash({ text: `Reset request withdrawn — ${c.name} keeps their history.`, bad: false })
      refresh()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
    }
  }

  /** The receiver's decision on an offered advance — accepting runs the
   *  giver's deferred checkout and lands the voucher on this account;
   *  declining leaves the giver in house with their money. */
  async function decideTransfer(x: CreditTransfer, accept: boolean) {
    setBusy(x.id)
    setFlash({ text: '', bad: false })
    try {
      if (accept) {
        const r = await bnb.acceptTransfer(x.id)
        setFlash({
          text: `${formatMoney(r.moved)} moved onto ${c.name}'s account — ${x.from_name} checked out of ${x.room_name ?? 'their room'}${r.booking_status === 'credit' ? ' on credit' : ''}.`,
          bad: false,
        })
      } else {
        await bnb.declineTransfer(x.id)
        setFlash({ text: `Declined — ${x.from_name}'s ${formatMoney(x.amount)} stays with them and their stay keeps running.`, bad: false })
      }
      transfers.reload()
      refresh()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
      transfers.reload()
    } finally {
      setBusy(0)
    }
  }

  /** Pull back an offer still waiting — the giver's checkout can settle
   *  however the desk likes afterwards. */
  async function withdrawTransfer(x: CreditTransfer) {
    setBusy(x.id)
    setFlash({ text: '', bad: false })
    try {
      await bnb.cancelTransfer(x.id)
      setFlash({ text: `Offer to ${x.to_name} withdrawn — ${x.from_name}'s checkout can settle otherwise.`, bad: false })
      transfers.reload()
      refresh()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
      transfers.reload()
    } finally {
      setBusy(0)
    }
  }

  return (
    <>
      {!readOnly && (actionable.length > 0 || c.clear_pending) && (
        <div className="flex items-center justify-end gap-3">
          <PortalActions
            t={t} bookings={actionable} busy={busy} credit={Number(c.credit)} resetPending={c.clear_pending}
            onCancelReset={() => void cancelReset()}
            onEdit={setEditingStay}
            onCheckin={setCheckingIn}
            onConvert={setConverting}
            onAllocate={setAllocating}
            onMove={(b) => setMoving({ b })}
            onAdd={setAdding}
            onPay={(b) => setPaying({ b })}
            onLate={(b) => setPaying({ b, late: true })}
            onRedeem={redeem}
            onCheckout={checkout}
            onRecheckin={(b) => void recheckin(b)}
            recheckinLocked={recheckinLocked}
            onCancel={setCancelling}
            onReset={() => setClearing(true)}
          />
        </div>
      )}

      <Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />

      {/* Advance-credit offers on this client — incoming asks to accept onto
          their account, outgoing waits on the receiver and can be withdrawn. */}
      {incoming.map((x) => (
        <div key={x.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ring-1 ring-violet-500/50 bg-violet-500/10 ${t.radius}`}>
          <span className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
            <ArrowLeftRight className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">
              {x.from_name} offers <span className="text-violet-600 dark:text-violet-400">{formatMoney(x.amount)}</span> from their checkout
            </p>
            <p className={`text-[11px] ${t.muted}`}>
              Accepting moves it onto this account as advance credit — {x.from_name} checks out of {x.room_name ?? 'their room'}.
              Declining leaves the money and the stay with them.
            </p>
          </div>
          {!readOnly && (
            <div className="flex shrink-0 gap-2">
              <Button t={t} variant="ghost" className="h-8 px-2.5" disabled={busy !== 0} onClick={() => void decideTransfer(x, false)}>Decline</Button>
              <Button t={t} className="h-8 px-2.5" busy={busy === x.id} onClick={() => void decideTransfer(x, true)}>
                <Check className="size-3.5" /> Accept
              </Button>
            </div>
          )}
        </div>
      ))}
      {outgoing.map((x) => (
        <div key={x.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${t.radius} ${t.chip}`}>
          <span className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
            <ArrowLeftRight className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">
              <span className="text-violet-600 dark:text-violet-400">{formatMoney(x.amount)}</span> offered to {x.to_name} — waiting on them
            </p>
            <p className={`text-[11px] ${t.muted}`}>
              {x.from_name} stays in {x.room_name ?? 'house'} until {x.to_name} accepts; withdraw to settle the checkout another way.
            </p>
          </div>
          {!readOnly && (
            <Button t={t} variant="ghost" className="h-8 shrink-0 px-2.5" busy={busy === x.id} disabled={busy !== 0} onClick={() => void withdrawTransfer(x)}>
              <Undo2 className="size-3.5" /> Withdraw
            </Button>
          )}
        </div>
      ))}

      {/* One compact card — the client's identity and flags up top, the
          live stay's essentials as a stat strip and everything else folded
          behind Details. The Balance cell reads "Settled", so no settled pill. */}
      <section id="cp-profile" className={`relative scroll-mt-24 overflow-hidden p-4 sm:p-5 ${t.radius} ${t.card}`}>
        <div className={`pointer-events-none absolute -right-20 -top-24 size-72 rounded-full blur-2xl ${t.glowA}`} />

        {/* Header — who they are, the live flag and the details toggle. */}
        <div className="relative flex items-start gap-3">
          <span className={`grid size-11 shrink-0 place-items-center text-sm font-bold sm:size-12 ${t.radius} ${t.iconBox}`}>
            {initials(c.name)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <h2 className={`truncate text-lg ${t.heading}`}>{c.name}</h2>
              {current && <Pill tone={STATUS_TONE[current.status]}>{current.status_label}</Pill>}
            </div>
            <p className={`mt-0.5 text-xs ${t.muted}`}>
              Client since {formatDate(c.since)} · {c.stays} {c.stays === 1 ? 'stay' : 'stays'}
            </p>
            {(c.suspended || hasCredit || Number(c.credit) > 0 || c.cleared || c.clear_pending
              || (c.in_house && current?.status !== 'occupied')
              || (live.balance > 0 && Number(current?.balance ?? 0) !== live.balance)
              || (current?.packages?.length ?? 0) > 0) && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {c.suspended && <Pill tone="red">Suspended</Pill>}
                {hasCredit && <Pill tone="amber">Out on credit{owed > 0 ? ` · owes ${formatMoney(owed)}` : ''}</Pill>}
                {Number(c.credit) > 0 && <Pill tone="green">Advance {formatMoney(c.credit)}</Pill>}
                {live.balance > 0 && Number(current?.balance ?? 0) !== live.balance && (
                  <Pill tone="amber">Balance {formatMoney(live.balance)}</Pill>
                )}
                {c.in_house && current?.status !== 'occupied' && <Pill tone="blue">In house now</Pill>}
                {c.cleared && <Pill tone="slate">History cleared</Pill>}
                {c.clear_pending && <Pill tone="amber">History clear pending</Pill>}
                {(current?.packages ?? []).map((x) => (
                  <Pill key={x.id} tone="slate"><Package className="mr-1 inline size-3" />{x.name}</Pill>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setProfileOpen((o) => !o)}
            aria-expanded={profileOpen}
            aria-label="Profile details"
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-xs font-semibold transition hover:brightness-95 dark:hover:brightness-125 ${t.radius} ${t.chip}`}
          >
            <Contact className="size-3.5" /><span className="hidden sm:inline">Details</span>
            <ChevronDown className={`size-3.5 transition-transform ${profileOpen ? 'rotate-180' : ''}`} />
          </button>
        </div>

        {/* Live-stay strip — room, dates and money as cells, two-up on
            phones to five across on wide screens. No stay: the strip
            carries the client's all-time figures instead. */}
        <div id="cp-current" className="relative mt-4 scroll-mt-24">
          {current ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <MiniStat
                t={t} icon={BedDouble} label="Room"
                value={current.room_name ?? 'Not allocated'}
                hint={[current.kind_label, roomInfo?.type_label, system ? current.branch_name : ''].filter(Boolean).join(' · ') || undefined}
              />
              <MiniStat
                t={t} icon={CalendarClock} label="Stay"
                value={`${fmtD(current.start)} – ${fmtD(current.end)}`}
                hint={`${stayLength(current)}${current.status === 'occupied' && current.kind !== 'day_rest' ? ` · ${nightsLeft} left` : ''}`}
              />
              <div className={`min-w-0 px-3 py-2.5 ${t.radius} ${t.chip}`}>
                <p className={`flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider ${t.muted}`}>
                  <Receipt className="size-3 shrink-0" /> Billed
                </p>
                <p className="mt-0.5 flex items-center gap-1 text-sm font-semibold tabular-nums">
                  {formatMoney(current.bill)}
                  {!foreign(current) && (
                    <button
                      type="button" onClick={() => setBilling(current)}
                      title="Edit the billing price" aria-label="Edit the billing price"
                      className={`grid size-5 place-items-center ${t.radius} ${t.iconButton}`}
                    >
                      <Pencil className="size-3" />
                    </button>
                  )}
                </p>
              </div>
              <MiniStat t={t} icon={Banknote} label="Paid" value={formatMoney(current.paid)} />
              <MiniStat
                t={t} icon={Wallet} label="Balance"
                value={balText(todayBal)}
                tone={balClass(todayBal)}
                hint={Number(current.balance) !== todayBal ? `as per ${fmtD(current.end)} · ${balText(Number(current.balance))}` : undefined}
              />
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <MiniStat t={t} icon={Receipt} label="Billed" value={formatMoney(live.billed)} />
              <MiniStat t={t} icon={Banknote} label="Paid" value={formatMoney(live.paid)} />
              <MiniStat t={t} icon={Wallet} label="Balance" value={balText(live.balance)} tone={balClass(live.balance)} />
            </div>
          )}

          {/* Reserved stays offer check-in here; a foreign stay just flags
              the branch it lives at. Giving the room to another client opens
              the check-in form on it — only the receptionist's desk has that
              route. */}
          {current && (foreign(current) || current.status === 'reserved') && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {foreign(current) ? (
                <Pill tone="slate"><Building2 className="mr-1 inline size-3" />Stay at {current.branch_name}</Pill>
              ) : (
                <>
                  <Button t={t} onClick={() => setCheckingIn(current)}>
                    <LogIn className="size-3.5" /> Check in
                  </Button>
                  {current.room != null && me.role === 'branch_receptionist' && (
                    <Button
                      t={t} variant="ghost"
                      onClick={() => nav(`${homePath(me)}/register-client/check-in`, { state: { room: current.room } })}
                    >
                      <UserPlus className="size-3.5" /> Check in another client
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Details — the client's contacts, notes and account actions,
            folded behind the header's toggle. Multi-stay clients also get
            their lifetime figures here. */}
        <AnimatePresence initial={false}>
          {profileOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.25 }}
              className="relative overflow-hidden"
            >
              <div className={`mt-4 border-t pt-1 ${t.sidebarDivider}`}>
                {(bookings?.length ?? c.bookings) > 1 && (
                  <p className={`mt-3 text-xs ${t.muted}`}>
                    All stays billed {formatMoney(live.billed)} · paid {formatMoney(live.paid)} · {c.nights} {c.nights === 1 ? 'night' : 'nights'}
                  </p>
                )}
                <ProfileMeta t={t} c={c} />
                {local && (
                  <div className="relative mt-4 flex flex-wrap gap-2">
                    <Button t={t} variant="ghost" onClick={() => setEditing(true)}>
                      <Pencil className="size-3.5" /> Edit details
                    </Button>
                    {c.suspended ? (
                      <Button t={t} variant="ghost" busy={acting} onClick={() => void reinstate()}>
                        <Check className="size-3.5" /> Reinstate account
                      </Button>
                    ) : (
                      <Button t={t} variant="danger" onClick={() => setSuspending(true)}>
                        <Ban className="size-3.5" /> Suspend account
                      </Button>
                    )}
                    <Button t={t} variant="ghost" onClick={() => setClearing(true)} disabled={c.clear_pending}>
                      <Eraser className="size-3.5" /> {c.clear_pending ? 'Reset pending approval' : 'Reset client'}
                    </Button>
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Desk notes on the live stay — the guest's own notes, notes on its
            payments and the referral's note. They only show while the stay is
            live: once the client checks out `current` clears and they fold
            back into the history and transaction rows. */}
        {current && bookingHasNotes(current) && (
          <div className={`relative mt-5 border border-amber-500/40 bg-amber-500/10 px-4 py-3.5 ring-1 ring-inset ring-amber-500/20 dark:border-amber-400/30 dark:bg-amber-400/[0.07] ${t.radius}`}>
            <p className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
              <Star className="size-4 fill-amber-400 text-amber-400" /> Notes on this stay
            </p>
            <ul className="space-y-1.5 text-sm">
              {!!current.guest_notes?.trim() && (
                <li className="flex gap-2">
                  <span className="w-24 shrink-0 font-semibold text-amber-700/80 dark:text-amber-300/70">Guest</span>
                  <span className="min-w-0 font-medium">{current.guest_notes}</span>
                </li>
              )}
              {(current.payments ?? []).filter((p) => !!p.note?.trim()).map((p) => (
                <li key={p.id} className="flex gap-2">
                  <span className="w-24 shrink-0 font-semibold text-amber-700/80 dark:text-amber-300/70">{p.receipt_number || 'Payment'}</span>
                  <span className="min-w-0 font-medium">{p.note}</span>
                </li>
              ))}
              {!!current.referral?.note?.trim() && (
                <li className="flex gap-2">
                  <span className="w-24 shrink-0 font-semibold text-amber-700/80 dark:text-amber-300/70">Referral</span>
                  <span className="min-w-0 font-medium">{current.referral.note}</span>
                </li>
              )}
            </ul>
          </div>
        )}
      </section>

      <div id="cp-history" className="scroll-mt-24">
        <Panel t={t} title="Stay history" actions={<Pill tone="blue">{bookings?.length ?? c.bookings}</Pill>}>
          <HistoryBody
            t={t} bookings={bookings} loading={loading && !bookings} th={th} charge={charge}
            foreign={foreign}
            onEditBill={setBilling}
          />
        </Panel>
      </div>

      <div id="cp-transactions" className="scroll-mt-24">
        <Panel t={t} title="Transactions" actions={<Pill tone="blue">{txns.length}</Pill>}>
          <TxnsBody t={t} txns={txns} loading={loading && !bookings} th={th} foreign={foreign} onEdit={(x) => x.pay && setEditingPay(x.pay)} onVoid={canVoid ? (x) => x.pay && setVoidingPay(x.pay) : undefined} />
        </Panel>
      </div>

      {/* Vouchers only exist when a room change issued them — hide the panel otherwise. */}
      {vouchers.length > 0 && (
        <div id="cp-vouchers" className="scroll-mt-24">
          <Panel t={t} title="Vouchers" actions={<Pill tone="amber">{vouchers.length}</Pill>}>
            <VouchersBody t={t} vouchers={vouchers} loading={loading && !bookings} th={th} ckey={c.key} />
          </Panel>
        </div>
      )}

      <AnimatePresence>
        {checkingIn && (
          <CheckInStay
            t={t} b={checkingIn} rooms={rooms} credit={Number(c.credit)} owed={owed}
            onClose={() => setCheckingIn(null)}
            onDone={(next) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setCheckingIn(null)
              setFlash({ text: `${next.guest_name} checked into ${next.room_name}.`, bad: false })
              refresh()
            }}
          />
        )}
        {converting && (
          <ConvertStay
            t={t} b={converting} rooms={rooms} credit={Number(c.credit)}
            onClose={() => setConverting(null)}
            onDone={(next, applied) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setConverting(null)
              setFlash({
                text: `${next.guest_name}'s day rest became a ${next.nights}-night stay in ${next.room_name} — out ${fmtDT(next.end)}${applied.topup ? ` · collected ${formatMoney(applied.topup)}` : ''}.`,
                bad: false,
              })
              refresh()
            }}
          />
        )}
        {allocating && (
          <AllocateReserved
            t={t} b={allocating}
            onClose={() => setAllocating(null)}
            onDone={(saved) => {
              setData((l) => l?.map((x) => (x.id === saved.id ? saved : x)) ?? null)
              setAllocating(null)
              setFlash({ text: `${saved.guest_name} allocated ${saved.room_name} — they're ready to check in.`, bad: false })
              refresh()
            }}
            onCheckin={(saved) => {
              setData((l) => l?.map((x) => (x.id === saved.id ? saved : x)) ?? null)
              setAllocating(null)
              // The room's held — run them straight through the check-in pay form.
              setCheckingIn(saved)
            }}
          />
        )}
        {moving && (
          <ChangeRoom
            t={t} b={moving.b} dir={moving.dir} rooms={rooms}
            onClose={() => setMoving(null)}
            onDone={(next, applied) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setMoving(null)
              setFlash({ text: moveText(next, applied), bad: false })
              refresh()
            }}
          />
        )}
        {checkingOut && (
          <CheckoutSettle
            t={t} b={checkingOut} busy={busy === checkingOut.id}
            onClose={() => setCheckingOut(null)}
            onConfirm={(req, movedTo) => {
              const b = checkingOut
              setCheckingOut(null)
              void doCheckout(b, req, movedTo)
            }}
          />
        )}
        {!readOnly && transferPop && incoming.length > 0 && (
          <TransferPopup
            t={t} c={c} rows={incoming} busy={busy}
            onDecide={(x, ok) => void decideTransfer(x, ok)}
            onClose={() => setTransferPop(false)}
          />
        )}
        {cancelling && (
          <CancelStay
            t={t} b={cancelling}
            onClose={() => setCancelling(null)}
            onDone={(next, settle, amount) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setCancelling(null)
              setFlash({ text: cancelText(cancelling, settle, amount, next), bad: false })
              refresh()
            }}
          />
        )}
        {paying && (
          <PayStay
            t={t} b={paying.b} late={paying.late} credit={Number(c.credit)}
            onClose={() => setPaying(null)}
            onDone={(next, applied) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setPaying(null)
              setFlash({ text: payText(paying.b, applied, next), bad: false })
              refresh()
            }}
          />
        )}
        {editingStay && (
          <EditStay
            key={editingStay.id} t={t} b={editingStay} rooms={rooms} packages={(pkgs.data ?? []).filter((x) => x.status === 'active')} me={me}
            onClose={() => setEditingStay(null)}
            onDone={(next, message) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setEditingStay(next)
              if (message) setFlash({ text: message, bad: false })
              refresh()
            }}
          />
        )}
        {editingPay && (
          <EditPayment
            t={t} b={editingPay.b} p={editingPay.p}
            onClose={() => setEditingPay(null)}
            onDone={(next, applied) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setEditingPay(null)
              setFlash({ text: `Payment ${editingPay.p.receipt_number} corrected — ${applied.reason}.`, bad: false })
              refresh()
            }}
          />
        )}
        {voidingPay && (
          <VoidPayment
            t={t} b={voidingPay.b} p={voidingPay.p}
            onClose={() => setVoidingPay(null)}
            onDone={(next, applied) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setVoidingPay(null)
              setFlash({ text: voidText(applied), bad: false })
              refresh()
            }}
          />
        )}
        {billing && (
          <EditBill
            t={t} b={billing} rooms={rooms}
            onClose={() => setBilling(null)}
            onDone={(next) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setBilling(null)
              setFlash({ text: `${next.guest_name}'s bill updated — now ${formatMoney(next.bill)}.`, bad: false })
              refresh()
            }}
          />
        )}
        {adding && (
          <AddPackage
            t={t} b={adding}
            onClose={() => setAdding(null)}
            onDone={(next, applied) => {
              setData((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? null)
              setAdding(null)
              setFlash({ text: pkgText(adding, applied), bad: false })
              refresh()
            }}
          />
        )}
        {editing && (
          <EditClient
            t={t} c={c}
            onClose={() => setEditing(false)}
            onDone={(r) => {
              setEditing(false)
              setFlash({ text: `${c.name}'s profile updated.`, bad: false })
              refresh()
              // Profile edits can move the client to a different rollup key.
              if (r.key !== c.key) nav(`${base}/${encodeURIComponent(r.key)}`)
            }}
          />
        )}
        {suspending && (
          <SuspendClient
            t={t} c={c}
            onClose={() => setSuspending(false)}
            onDone={() => {
              setSuspending(false)
              setFlash({ text: `${c.name} suspended — new bookings are blocked.`, bad: false })
              refresh()
            }}
          />
        )}
        {clearing && (
          <ClearClient
            t={t} c={c} me={me}
            onClose={() => setClearing(false)}
            onDone={(cleared) => {
              setClearing(false)
              if (cleared) setData([])
              setFlash({
                text: cleared
                  ? `${c.name} reset — every stay, payment and voucher under them is erased.`
                  : `Reset request sent — ${c.name}'s history wipes once the branch manager approves.`,
                bad: false,
              })
              refresh()
            }}
          />
        )}
      </AnimatePresence>
    </>
  )
}

/** A stat cell in the profile card's strip — a small icon-label over the
 *  value, with an optional muted hint line underneath. `tone` recolours the
 *  value — the balance cell uses it for the amber/excess/settled tones. */
function MiniStat({ t, icon: Icon, label, value, hint, tone }: {
  t: WorkspaceTheme
  icon: LucideIcon
  label: string
  value: ReactNode
  hint?: string
  tone?: string
}) {
  return (
    <div className={`min-w-0 px-3 py-2.5 ${t.radius} ${t.chip}`}>
      <p className={`flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider ${t.muted}`}>
        <Icon className="size-3 shrink-0" /> <span className="truncate">{label}</span>
      </p>
      <p className={`mt-0.5 truncate text-sm font-semibold tabular-nums ${tone ?? ''}`}>{value}</p>
      {hint && <p className={`mt-0.5 truncate text-[10px] ${t.muted}`}>{hint}</p>}
    </div>
  )
}

/** Contact chips, notes and suspension details — the profile's quieter
 *  metadata, shown on the card and in the profile sheet. */
function ProfileMeta({ t, c }: { t: WorkspaceTheme; c: ClientRow }) {
  return (
    <>
      <div className="relative mt-4 flex flex-wrap gap-2 text-xs">
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 ${t.chip}`}>
          <Phone className="size-3.5" /> {c.phone || 'No phone'}
        </span>
        {c.email && (
          <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-3 py-1 ${t.chip}`}>
            <Mail className="size-3.5 shrink-0" /> <span className="truncate">{c.email}</span>
          </span>
        )}
        {c.id_number && (
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 ${t.chip}`}>
            <IdCard className="size-3.5" /> {idLabel(c.id_type)} {c.id_number}
          </span>
        )}
        {c.nationality && (
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 ${t.chip}`}>
            <Globe className="size-3.5" /> {c.nationality}
          </span>
        )}
      </div>
      {c.notes && (
        <p className={`relative mt-3 flex items-start gap-1.5 text-xs ${t.muted}`}>
          <MessageSquare className="mt-0.5 size-3.5 shrink-0" /> {c.notes}
        </p>
      )}
      {c.suspended && c.suspend_reason && (
        <p className="relative mt-3 flex items-start gap-1.5 text-xs text-rose-600 dark:text-rose-300">
          <Ban className="mt-0.5 size-3.5 shrink-0" /> Suspended — {c.suspend_reason}
        </p>
      )}
    </>
  )
}

/** The client's credit vouchers — the same table fills the panel on the
 *  portal page and the vouchers sheet. */
function VouchersBody({ t, vouchers, loading, th, ckey }: {
  t: WorkspaceTheme
  vouchers: (Voucher & { booking: number; room: string })[]
  loading: boolean
  th: string
  /** The viewed client's rollup key — a voucher keyed elsewhere was transferred. */
  ckey: string
}) {
  if (loading) return <Loading t={t} />
  if (!vouchers.length)
    return <Empty t={t} icon={Ticket} title="No vouchers yet" text="Advance payments kept at checkout and credit from room changes appear here — they never expire and redeem on a future stay." />
  return (
    <>
      {/* Small screens — each voucher is a stacked row; the table needs
          desktop width so it stays an `lg` feature. */}
      <div className={`divide-y lg:hidden ${t.sidebarDivider}`}>
        {vouchers.map((v) => (
          <div key={v.id} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 truncate text-xs font-semibold"><Ticket className="mr-1 inline size-3" />{v.code}</p>
              <p className="shrink-0 text-sm font-bold tabular-nums">{formatMoney(v.amount)}</p>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <Pill tone={v.kind === 'advance' ? 'blue' : 'slate'}>{v.kind_label}</Pill>
              {v.redeemed_at
                ? <Pill tone="slate">Redeemed{v.redeemed_booking ? ` on #${v.redeemed_booking}` : ''} {fmtD(v.redeemed_at)}</Pill>
                : <Pill tone="green">Active</Pill>}
            </div>
            <p className={`mt-1.5 text-[11px] ${t.muted}`}>
              Issued {fmtDT(v.created_at)} · Booking #{v.booking} · {v.room}
              {v.key && v.key !== ckey && ` — to ${v.guest_name}`}
            </p>
          </div>
        ))}
      </div>

      <div className="hidden overflow-x-auto lg:block">
      <table className="w-full min-w-[40rem] border-collapse">
        <thead>
          <tr className={`border-b ${t.sidebarDivider}`}>
            <th className={th}>Code</th>
            <th className={th}>Kind</th>
            <th className={th}>Issued</th>
            <th className={th}>From</th>
            <th className={th}>Status</th>
            <th className={`${th} text-right`}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {vouchers.map((v) => (
            <tr key={v.id} className={`border-b last:border-b-0 ${t.sidebarDivider}`}>
              <td className="px-3 py-2.5 text-xs font-semibold"><Ticket className="mr-1 inline size-3" />{v.code}</td>
              <td className="px-3 py-2.5 text-xs"><Pill tone={v.kind === 'advance' ? 'blue' : 'slate'}>{v.kind_label}</Pill></td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">{fmtDT(v.created_at)}</td>
              <td className={`px-3 py-2.5 text-xs ${t.muted}`}>
                Booking #{v.booking} · {v.room}
                {v.key && v.key !== ckey && ` — to ${v.guest_name}`}
              </td>
              <td className="px-3 py-2.5 text-xs">
                {v.redeemed_at
                  ? <Pill tone="slate">Redeemed {v.redeemed_booking ? `on #${v.redeemed_booking} · ` : ''}{fmtD(v.redeemed_at)}</Pill>
                  : <Pill tone="green">Active</Pill>}
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs font-semibold">{formatMoney(v.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </>
  )
}

/** A transaction's action icons — correct, null, reprint. They sit in the
 *  mobile row's corner and in the table's trailing cell. */
function TxnActions({ t, x, foreign, onEdit, onVoid }: {
  t: WorkspaceTheme
  x: Txn
  foreign?: (b: Booking) => boolean
  onEdit?: (x: Txn) => void
  onVoid?: (x: Txn) => void
}) {
  const src = x.src
  return (
    <span className="flex shrink-0 justify-end gap-1">
      {onEdit && x.pay && !x.voided && x.pay.p.method !== 'later' && x.pay.p.method !== 'voucher' && x.pay.p.method !== 'balance' && !foreign?.(x.pay.b) && (
        <button
          type="button" onClick={() => onEdit(x)}
          title="Correct payment" aria-label={`Correct the ${formatMoney(x.amount)} payment`}
          className={`inline-grid size-7 place-items-center ${t.radius} ${t.iconButton}`}
        >
          <Pencil className="size-3.5" />
        </button>
      )}
      {onVoid && x.pay && !x.voided && x.pay.p.method !== 'voucher' && !foreign?.(x.pay.b) && (
        <button
          type="button" onClick={() => onVoid(x)}
          title="Null this payment — it stops counting as money" aria-label={`Null the ${formatMoney(x.amount)} payment`}
          className={`inline-grid size-7 place-items-center text-rose-500 ${t.radius} ${t.iconButton}`}
        >
          <Ban className="size-3.5" />
        </button>
      )}
      {src && (
        <button
          type="button" onClick={() => void printPaymentReceipt(src.b, src.p, { reprint: true })}
          title="Reprint receipt" aria-label={`Reprint the receipt for ${formatMoney(x.amount)}`}
          className={`inline-grid size-7 place-items-center ${t.radius} ${t.iconButton}`}
        >
          <Printer className="size-3.5" />
        </button>
      )}
    </span>
  )
}

/** The client's money ledger — deposits and payments across their bookings.
 *  The same table fills the panel and the transactions sheet. */
function TxnsBody({ t, txns, loading, th, foreign, onEdit, onVoid }: {
  t: WorkspaceTheme
  txns: Txn[]
  loading: boolean
  th: string
  /** A stay from another branch — its payments stay read-only. */
  foreign?: (b: Booking) => boolean
  /** Opens the correction sheet — only desk-money payments can be edited. */
  onEdit?: (x: Txn) => void
  /** Opens the null-payment sheet — the manager's undo for money that should
   *  never have been taken. */
  onVoid?: (x: Txn) => void
}) {
  if (loading) return <Loading t={t} />
  if (!txns.length)
    return <Empty t={t} icon={Wallet} title="No transactions yet" text="Deposits and payments recorded on this client's bookings will appear here." />
  return (
    <>
      {/* Small screens — each transaction is a stacked row; the table needs
          desktop width so it stays an `lg` feature. */}
      <div className={`divide-y lg:hidden ${t.sidebarDivider}`}>
        {txns.map((x) => (
          <div key={x.id} className={`py-3 first:pt-0 last:pb-0 ${x.voided ? 'opacity-60' : ''}`}>
            <div className="flex items-baseline justify-between gap-2">
              <p className="min-w-0 text-xs font-semibold">
                {fmtDT(x.date)}
                {x.at.slice(0, 16) !== x.date.slice(0, 16) && (
                  <span className={`ml-1 font-normal ${t.muted}`}>rec. {fmtDT(x.at)}</span>
                )}
              </p>
              <p className={`shrink-0 text-sm font-bold tabular-nums ${x.voided ? 'line-through' : ''}`}>{formatMoney(x.amount)}</p>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
              <Pill tone={x.kind === 'Deposit' ? 'amber' : 'green'}>{x.kind}</Pill>
              {x.voided && <Pill tone="red">Nulled</Pill>}
              <span className={t.muted}>{x.detail}</span>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <p className={`min-w-0 truncate text-[11px] ${t.muted}`}>
                {[x.ref, x.payer].filter(Boolean).join(' · ') || '—'}
              </p>
              <TxnActions t={t} x={x} foreign={foreign} onEdit={onEdit} onVoid={onVoid} />
            </div>
          </div>
        ))}
      </div>

      <div className="hidden overflow-x-auto lg:block">
      <table className="w-full min-w-[46rem] border-collapse">
        <thead>
          <tr className={`border-b ${t.sidebarDivider}`}>
            <th className={th}>Date</th>
            <th className={th}>Type</th>
            <th className={th}>For</th>
            <th className={th}>Reference</th>
            <th className={th}>Paid by</th>
            <th className={`${th} text-right`}>Amount</th>
            <th className={`${onEdit || onVoid ? 'w-28' : 'w-10'} ${th}`}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {txns.map((x) => (
            <tr key={x.id} className={`border-b last:border-b-0 ${t.sidebarDivider} ${x.voided ? 'opacity-60' : ''}`}>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                {fmtDT(x.date)}
                {x.at.slice(0, 16) !== x.date.slice(0, 16) && (
                  <span className={`block text-[10px] ${t.muted}`}>rec. {fmtDT(x.at)}</span>
                )}
              </td>
              <td className="px-3 py-2.5 text-xs">
                <span className="inline-flex items-center gap-1">
                  <Pill tone={x.kind === 'Deposit' ? 'amber' : 'green'}>{x.kind}</Pill>
                  {x.voided && <Pill tone="red">Nulled</Pill>}
                </span>
              </td>
              <td className={`px-3 py-2.5 text-xs ${t.muted}`}>{x.detail}</td>
              <td className={`px-3 py-2.5 text-xs ${t.muted}`}>{x.ref || '—'}</td>
              <td className="px-3 py-2.5 text-xs">{x.payer}</td>
              <td className={`whitespace-nowrap px-3 py-2.5 text-right text-xs font-semibold ${x.voided ? 'line-through' : ''}`}>{formatMoney(x.amount)}</td>
              <td className="px-1 py-2 text-right">
                <TxnActions t={t} x={x} foreign={foreign} onEdit={onEdit} onVoid={onVoid} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </>
  )
}

/** Every booking the client has made at the branch. Stay actions live in the
 *  portal's single Actions menu — this table is the read-only ledger. */
function HistoryBody({ t, bookings, loading, th, charge, foreign, onEditBill }: {
  t: WorkspaceTheme
  bookings: Booking[] | null
  loading: boolean
  th: string
  charge: (b: Booking) => number
  /** A stay from another branch — its billed figure stays read-only. */
  foreign?: (b: Booking) => boolean
  onEditBill: (b: Booking) => void
}) {
  if (loading) return <Loading t={t} />
  /** Money actually received on the stay — the deposit plus non-voided payments. */
  const paidOf = (b: Booking) =>
    Number(b.deposit ?? 0) + (b.payments ?? []).reduce((n, p) => n + (p.voided_at ? 0 : Number(p.amount)), 0)
  return (
    <>
      {/* Small screens — each stay is a stacked card; the table needs
          desktop width so it stays an `lg` feature. */}
      <div className={`divide-y lg:hidden ${t.sidebarDivider}`}>
        {(bookings ?? []).map((b) => {
          const paid = paidOf(b)
          return (
            <div key={b.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-semibold">
                    <BedDouble className="size-4 shrink-0" /><span className="truncate">{b.room_name}</span>
                  </p>
                  <p className={`mt-0.5 text-[11px] ${t.muted}`}>
                    {b.kind_label}{foreign && b.branch_name ? ` · ${b.branch_name}` : ''}
                  </p>
                </div>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <Pill tone={STATUS_TONE[b.status]}>{b.status_label}</Pill>
                  {(b.vouchers ?? []).map((v) => (
                    <Pill key={v.id} tone="amber"><Ticket className="mr-1 inline size-3" />{v.code}</Pill>
                  ))}
                </span>
              </div>
              <p className={`mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] ${t.muted}`}>
                <span className="inline-flex items-center gap-1">
                  <CalendarClock className="size-3" />{fmtD(b.start)} → {fmtD(b.end)} · {stayLength(b)}
                </span>
                <span
                  className="inline-flex items-center gap-1"
                  title={(b.companions?.length ?? 0) > 0 ? b.companions.map((x) => x.name).join(', ') : undefined}
                >
                  <Users className="size-3" />{b.guests} {b.guests === 1 ? 'guest' : 'guests'}
                  {(b.companions?.length ?? 0) > 0 && ` · with ${b.companions.map((x) => x.name).join(', ')}`}
                </span>
              </p>
              {(b.packages ?? []).map((x) => (
                <p key={x.id} className={`mt-0.5 text-[11px] ${t.muted}`} title={`${x.payer} · ${formatMoney(x.amount)}`}>
                  <Package className="mr-1 inline size-3" />{x.name} — {x.payer}
                </p>
              ))}
              <div className="mt-2 flex items-center justify-between gap-3 text-xs">
                <span className="inline-flex items-center gap-1 font-medium">
                  {b.status === 'cancelled' ? '—' : (
                    <>
                      Billed <span className="tabular-nums">{formatMoney(charge(b))}</span>
                      {!foreign?.(b) && (
                        <button
                          type="button" onClick={() => onEditBill(b)}
                          title={`Edit booking #${b.id}'s billing price`} aria-label={`Edit booking #${b.id}'s billing price`}
                          className={`grid size-5 place-items-center ${t.radius} ${t.iconButton}`}
                        >
                          <Pencil className="size-3" />
                        </button>
                      )}
                    </>
                  )}
                </span>
                <span className="font-semibold tabular-nums">Paid {paid ? formatMoney(paid) : '—'}</span>
              </div>
            </div>
          )
        })}
      </div>

      <div className="hidden overflow-x-auto lg:block">
      <table className="w-full min-w-[60rem] border-collapse">
        <thead>
          <tr className={`border-b ${t.sidebarDivider}`}>
            <th className={th}>Room</th>
            <th className={th}>Period</th>
            <th className={th}>Party</th>
            <th className={`${th} text-right`}>Billed</th>
            <th className={`${th} text-right`}>Paid</th>
            <th className={`${th} text-right`}>Status</th>
          </tr>
        </thead>
        <tbody>
          {(bookings ?? []).map((b) => {
            const paid = paidOf(b)
            return (
              <tr key={b.id} className={`border-b align-top last:border-b-0 ${t.sidebarDivider}`}>
                <td className="px-3 py-3 text-xs">
                  <p className="flex items-center gap-1.5 font-medium"><BedDouble className="size-3.5 shrink-0" />{b.room_name}</p>
                  <p className={`mt-0.5 ${t.muted}`}>{b.kind_label}{foreign && b.branch_name ? ` · ${b.branch_name}` : ''}</p>
                  {(b.packages ?? []).map((x) => (
                    <p key={x.id} className={`mt-0.5 ${t.muted}`} title={`${x.payer} · ${formatMoney(x.amount)}`}>
                      <Package className="mr-1 inline size-3" />{x.name} — {x.payer}
                    </p>
                  ))}
                </td>
                <td className="px-3 py-3 text-xs">
                  <p><CalendarClock className="mr-1 inline size-3" />{fmtD(b.start)} → {fmtD(b.end)}</p>
                  <p className={`mt-0.5 ${t.muted}`}>{stayLength(b)}</p>
                </td>
                <td className="px-3 py-3 text-xs">
                  <p><Users className="mr-1 inline size-3" />{b.guests} {b.guests === 1 ? 'guest' : 'guests'}</p>
                  {(b.companions?.length ?? 0) > 0 && (
                    <p className={`mt-0.5 ${t.muted}`} title={b.companions.map((x) => x.name).join(', ')}>
                      with {b.companions.map((x) => x.name).join(', ')}
                    </p>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-right text-xs font-medium">
                  {b.status === 'cancelled' ? '—' : (
                    <span className="inline-flex items-center justify-end gap-1">
                      {formatMoney(charge(b))}
                      {!foreign?.(b) && (
                        <button
                          type="button" onClick={() => onEditBill(b)}
                          title={`Edit booking #${b.id}'s billing price`} aria-label={`Edit booking #${b.id}'s billing price`}
                          className={`grid size-5 place-items-center ${t.radius} ${t.iconButton}`}
                        >
                          <Pencil className="size-3" />
                        </button>
                      )}
                    </span>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-right text-xs font-medium">{paid ? formatMoney(paid) : '—'}</td>
                <td className="px-3 py-3 text-right">
                  <Pill tone={STATUS_TONE[b.status]}>{b.status_label}</Pill>
                  {(b.vouchers ?? []).map((v) => (
                    <p key={v.id} className="mt-1 flex justify-end"><Pill tone="amber"><Ticket className="mr-1 inline size-3" />{v.code}</Pill></p>
                  ))}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      </div>
    </>
  )
}

/** The portal's edit-details modal — every field fans out to the client's
 *  bookings on save, and the rollup key can move (e.g. a new phone number). */
function EditClient({ t, c, onClose, onDone }: {
  t: WorkspaceTheme
  c: ClientRow
  onClose: () => void
  onDone: (r: ClientProfileResult) => void
}) {
  const [name, setName] = useState(c.name)
  const [phone, setPhone] = useState(c.phone)
  const [email, setEmail] = useState(c.email)
  const [idType, setIdType] = useState<GuestIdType | ''>(c.id_type)
  const [idNumber, setIdNumber] = useState(c.id_number)
  const [nationality, setNationality] = useState(c.nationality || 'Kenya')
  const [notes, setNotes] = useState(c.notes)
  const [err, setErr] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const ok = !!name.trim() && phoneComplete(phone)

  async function confirm() {
    if (!ok) return
    setBusy(true)
    setErr('')
    try {
      const r = await bnb.updateClient(c.key, {
        guest_name: name.trim(),
        guest_phone: phone,
        guest_email: email.trim(),
        guest_id_type: idType,
        guest_id_number: idNumber.trim(),
        guest_nationality: nationality.trim(),
        guest_notes: notes.trim(),
      })
      onDone(r)
    } catch (e) {
      const p = parseApiError(e)
      setErr(p.message)
      setFields(p.fields)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Edit ${c.name}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Pencil className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Edit details</h3>
              <p className={`text-xs ${t.muted}`}>{c.name} — updates all their bookings</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input t={t} label="Full name" required value={name} onChange={(e) => setName(e.target.value.toUpperCase())} error={fields.guest_name} autoComplete="off" />
            <PhoneInput t={t} label="Phone" required value={phone} onChange={setPhone} error={fields.guest_phone} />
            <EmailInput t={t} label="Email" value={email} onChange={setEmail} error={fields.guest_email} />
            <div className="sm:col-span-2">
              <NatIdInput
                t={t}
                nationality={nationality} onNationality={setNationality}
                idType={idType} onIdType={setIdType}
                idNumber={idNumber} onIdNumber={setIdNumber}
                emptyTypeLabel="No ID on file"
                error={fields.guest_nationality || fields.guest_id_number}
              />
            </div>
            <div className="sm:col-span-2">
              <Textarea t={t} label="Notes & special requests" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
            </div>
          </div>
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} busy={busy} disabled={!ok} onClick={() => void confirm()}>
            <Check className="size-4" /> Save details
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Suspend a client — they keep their history but can't make new bookings at
 *  this branch until reinstated. */
function SuspendClient({ t, c, onClose, onDone }: {
  t: WorkspaceTheme
  c: ClientRow
  onClose: () => void
  onDone: () => void
}) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  async function confirm() {
    setBusy(true)
    setErr('')
    try {
      await bnb.updateClient(c.key, { status: 'suspended', reason: reason.trim() })
      onDone()
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Suspend ${c.name}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-md flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Ban className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Suspend account</h3>
              <p className={`text-xs ${t.muted}`}>{c.name}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="space-y-4 px-5 py-5">
          <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            {c.name} won't be able to make new bookings at this branch while suspended. Their stays, transactions and vouchers stay on record, and you can reinstate them any time.
          </p>
          <Input t={t} label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. damaged property, repeated no-shows" autoComplete="off" />
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} variant="danger" busy={busy} onClick={() => void confirm()}>
            <Ban className="size-4" /> Suspend account
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Reset a client — the desk writes why and the request waits for the branch
 *  manager's approval; a manager (or the admin) running it approves right in
 *  the popup, and the admin ticks the branches to wipe. On approval every
 *  stay and transaction under the client at the wiped branches is erased and
 *  only their details remain. */
function ClearClient({ t, c, me, onClose, onDone }: {
  t: WorkspaceTheme
  c: ClientRow
  me: Employee
  onClose: () => void
  /** `cleared` — the viewer approved in the popup, so the wipe already ran. */
  onDone: (cleared: boolean) => void
}) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  /** Managers approve their own branch's requests — theirs can erase at once. */
  const canDecide = me.role === 'admin' || me.role === 'branch_manager'
  /** The admin picks the houses to wipe — every branch the client has
   *  bookings at starts checked. */
  const isAdmin = me.role === 'admin'
  const [checked, setChecked] = useState<Set<string>>(() => new Set(c.branches))
  const staysAt = new Map(c.stays_at.map((s) => [s.branch, s.stays]))

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  function toggleBranch(name: string) {
    setChecked((s) => {
      const next = new Set(s)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  async function confirm() {
    if (!reason.trim()) { setErr('Say why the history should be cleared.'); return }
    if (isAdmin && checked.size === 0) { setErr('Check at least one branch to wipe.'); return }
    setBusy(true)
    setErr('')
    try {
      const req = await bnb.clearClient(c.key, reason.trim())
      if (canDecide) await bnb.decideClearRequest(req.id, 'approve', isAdmin ? [...checked] : undefined)
      onDone(canDecide)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Reset ${c.name}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-md flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Eraser className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Reset client</h3>
              <p className={`text-xs ${t.muted}`}>{c.name}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="space-y-4 px-5 py-5">
          <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            {isAdmin
              ? `Approve the reset — every stay, payment, package and voucher under ${c.name} at the checked branches is erased and only their details remain. This can't be undone.`
              : canDecide
                ? `Approve the reset — every stay, payment, package and voucher under ${c.name} at this branch is erased and only their details remain. This can't be undone.`
                : `Sends ${c.name}'s history for clearing — once the branch manager approves, every stay, payment, package and voucher under them at this branch is erased and only their details remain. This can't be undone.`}
          </p>
          <Textarea t={t} label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="e.g. duplicate client record, guest requested a data reset" />
          {isAdmin && c.branches.length > 0 && (
            <fieldset>
              <legend className={`mb-1.5 text-xs font-semibold ${t.muted}`}>Branches to wipe</legend>
              <ul className={`divide-y divide-slate-900/10 dark:divide-white/10 ${t.radius} ${t.chip}`}>
                {c.branches.map((name) => (
                  <li key={name}>
                    <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        checked={checked.has(name)}
                        onChange={() => toggleBranch(name)}
                        className="size-4 shrink-0 accent-sky-600"
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                      <span className={`shrink-0 text-[11px] ${t.muted}`}>
                        {staysAt.get(name) ?? 0} {staysAt.get(name) === 1 ? 'stay' : 'stays'}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} variant="danger" busy={busy} onClick={() => void confirm()}>
            <Eraser className="size-4" /> {canDecide ? 'Approve & erase now' : 'Send for approval'}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Confirms checking a guest out when there's money to settle — a balance
 *  still owed goes "Out on credit" so the debt stays visible; the advance an
 *  early departure releases (paid money past the repriced bill) refunds
 *  through a channel, stays with the house, or moves onto another client's
 *  account as their advance credit. */
function CheckoutSettle({ t, b, busy, onClose, onConfirm }: {
  t: WorkspaceTheme
  b: Booking
  busy: boolean
  onClose: () => void
  /** The picked client's name comes back with the request so the flash can say
   *  whose account the advance landed on. */
  onConfirm: (req: CheckoutRequest, movedTo?: string) => void
}) {
  const tills = useApi(bnb.currentTill)
  const due = Number(b.due)
  const held = checkoutRelease(b, useNow(60_000).getTime())
  const [settle, setSettle] = useState<'keep' | 'refund' | 'transfer'>('keep')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  /** 'transfer' — the register search and the client picked to recharge. */
  const [query, setQuery] = useState('')
  const [target, setTarget] = useState<ClientRow | null>(null)
  const directory = useApi(() => bnb.clientRollup())
  /** Refund channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker and can't be handed out through it. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, PAYMENT_METHODS), [profile])
  const picked = validMethod(methods, method) as PaymentMethod

  /** Register rows the advance can move to — the guest's own key drops out. */
  const own = clientKey(b)
  const matches = useMemo(() => {
    const list = (directory.data?.clients ?? []).filter((c) => c.key !== own)
    const q = query.trim().toLowerCase()
    return (q
      ? list.filter((c) => `${c.name} ${c.phone} ${c.email} ${c.id_number}`.toLowerCase().includes(q))
      : list
    ).slice(0, 8)
  }, [directory.data, own, query])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  // Refunds leave through the open till — same gate collecting money has.
  const open = tills.data
  const tillBlock = !tills.resolved ? ''
    : !open ? 'The till is closed — open it on the Counter page before handing money out.' : ''

  const refundOff = settle === 'refund' && held > 0 && !!tillBlock
  const transferOff = settle === 'transfer' && !target

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Check ${b.guest_name} out${due > 0 ? ' on credit' : ''}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-md flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <LogOut className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Check out{due > 0 ? ' on credit' : ''}</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · {b.room_name}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="space-y-4 px-5 py-5">
          {due > 0 && (
            <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              {b.guest_name} still owes <b className="text-amber-600 dark:text-amber-400">{formatMoney(due)}</b> on the bill.
              Checking out frees {b.room_name} and marks the stay <b>Out on credit</b> — the balance stays
              on their account and can be settled later, which flips the stay back to completed.
            </p>
          )}
          {held > 0 && (
            <section>
              <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Settle the advance held</legend>
              <p className={`mb-2.5 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                {b.guest_name} paid ahead — <b className="text-violet-600 dark:text-violet-400">{formatMoney(held)}</b> releases
                over the repriced bill. Refund it, hold it as advance credit on their account, or offer it to another client's.
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Settle the advance held">
                {([
                  { id: 'keep' as const, icon: PiggyBank, title: 'House keeps it', detail: `${formatMoney(held)} stays with the house as advance credit — ${b.guest_name.split(' ')[0]} redeems it on their next check-in.`, off: '', span: '' },
                  { id: 'refund' as const, icon: Banknote, title: 'Refund it', detail: `Hand ${formatMoney(held)} back to the guest — pick the channel below.`, off: tillBlock, span: '' },
                  { id: 'transfer' as const, icon: ArrowLeftRight, title: 'Transfer it', detail: `Offer ${formatMoney(held)} to another client — the checkout completes when they accept on their portal.`, off: '', span: 'sm:col-span-2' },
                ]).map((o) => {
                  const sel = settle === o.id
                  return (
                    <button
                      key={o.id} type="button" role="radio" aria-checked={sel}
                      disabled={!!o.off} title={o.off || undefined}
                      onClick={() => setSettle(o.id)}
                      className={`flex flex-col gap-1.5 p-3 text-left transition disabled:cursor-not-allowed ${t.radius} ${o.span} ${
                        sel ? t.navActive : o.off ? `${t.chip} opacity-50` : `${t.chip} ${t.cardHover}`
                      }`}
                    >
                      <span className="flex items-center gap-1.5 text-xs font-semibold"><o.icon className="size-3.5" /> {o.title}</span>
                      <span className={`text-[11px] ${sel ? 'opacity-80' : t.muted}`}>{o.off || o.detail}</span>
                    </button>
                  )
                })}
              </div>
              {settle === 'refund' && !tillBlock && (
                <div className="mt-3">
                  <Select t={t} label="Refund through" value={picked} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                    {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </Select>
                </div>
              )}
              {settle === 'transfer' && (
                <div className="mt-3">
                  <Input
                    t={t} label="Offer it to" placeholder="Search the register — name, phone or ID"
                    value={query} onChange={(e) => { setQuery(e.target.value); setTarget(null) }}
                  />
                  {target ? (
                    <div className={`mt-2 flex items-center gap-2.5 px-3 py-2 ${t.radius} ${t.navActive}`}>
                      <span className={`grid size-7 shrink-0 place-items-center text-[10px] font-bold ${t.radius} ${t.iconBox}`}>{initials(target.name)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{target.name}</span>
                        <span className="block truncate text-xs opacity-80">{target.phone || target.email || target.id_number}</span>
                      </span>
                      <button
                        type="button" onClick={() => setTarget(null)} aria-label="Pick a different client"
                        className={`grid size-7 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  ) : (
                    <ul className={`mt-2 max-h-44 divide-y divide-slate-900/10 overflow-y-auto dark:divide-white/10 ${t.radius} ${t.chip}`}>
                      {directory.loading && !directory.data ? (
                        <li className={`px-3 py-2.5 text-xs ${t.muted}`}>Loading the register…</li>
                      ) : matches.length ? matches.map((c) => (
                        <li key={c.key}>
                          <button
                            type="button" onClick={() => { setTarget(c); setQuery('') }}
                            className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-slate-900/5 dark:hover:bg-white/5"
                          >
                            <span className={`grid size-7 shrink-0 place-items-center text-[10px] font-bold ${t.radius} ${t.iconBox}`}>{initials(c.name)}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-semibold">{c.name}</span>
                              <span className={`block truncate text-xs ${t.muted}`}>{c.phone || c.email || c.id_number || 'No contact on file'}</span>
                            </span>
                            {Number(c.credit) > 0 && <Pill tone="green">Advance {formatMoney(c.credit)}</Pill>}
                          </button>
                        </li>
                      )) : (
                        <li className={`px-3 py-2.5 text-xs ${t.muted}`}>
                          {directory.data
                            ? `No client matches "${query.trim()}" — a transfer needs someone already on the register.`
                            : 'No clients on the register yet.'}
                        </li>
                      )}
                    </ul>
                  )}
                </div>
              )}
            </section>
          )}
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Keep them in</Button>
          <Button
            t={t} busy={busy} disabled={refundOff || transferOff}
            onClick={() => onConfirm({
              settle,
              method: settle === 'refund' ? picked : undefined,
              transfer: settle === 'transfer' ? target?.key : undefined,
            }, target?.name)}
          >
            {settle === 'transfer'
              ? <><ArrowLeftRight className="size-4" /> Send the offer</>
              : <><LogOut className="size-4" /> Check out{due > 0 ? ' on credit' : ''}</>}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** The receiver's pop-up for offered advance — accepting runs the giver's
 *  deferred checkout and lands the voucher on this client's account;
 *  declining leaves the giver in house with their money. Dismissing keeps the
 *  offers listed as banner rows on the portal. */
function TransferPopup({ t, c, rows, busy, onDecide, onClose }: {
  t: WorkspaceTheme
  c: ClientRow
  rows: CreditTransfer[]
  busy: number
  onDecide: (x: CreditTransfer, accept: boolean) => void
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  return (
    <motion.div
      className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Advance credit offered to ${c.name}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-md flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <ArrowLeftRight className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Advance offered</h3>
              <p className={`text-xs ${t.muted}`}>{c.name} · {rows.length} waiting</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <ul className="divide-y divide-slate-900/10 px-5 py-2 dark:divide-white/10">
          {rows.map((x) => (
            <li key={x.id} className="py-3">
              <p className="text-sm font-semibold">{x.from_name}{x.room_name ? ` · ${x.room_name}` : ''}</p>
              <p className={`mt-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                They're checking out and offering <b className="text-violet-600 dark:text-violet-400">{formatMoney(x.amount)}</b> of
                their held advance. Accepting recharges it onto {c.name.split(' ')[0]}'s account as advance credit
                and checks {x.from_name.split(' ')[0]} out — declining leaves the money and the stay with them.
              </p>
              <div className="mt-2 flex justify-end gap-2">
                <Button t={t} variant="ghost" className="h-8 px-2.5" disabled={busy !== 0} onClick={() => onDecide(x, false)}>Decline</Button>
                <Button t={t} className="h-8 px-2.5" busy={busy === x.id} onClick={() => onDecide(x, true)}>
                  <Check className="size-3.5" /> Accept {formatMoney(x.amount)}
                </Button>
              </div>
            </li>
          ))}
        </ul>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy !== 0}>Decide later</Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Success flash for an added package — notes whether the money was collected. */
const pkgText = (b: Booking, a: AddPackageResult['applied']) =>
  a.paid
    ? `Added ${a.name} and collected ${formatMoney(a.paid)} on ${b.guest_name}'s booking.`
    : `Added ${a.name} (${formatMoney(a.amount)}) to ${b.guest_name}'s bill.`

/** The portal's one action menu — a stay picker first (live stays lead, then
 *  the rest), and drilling into a stay shows its action links: room change,
 *  extra packages, payment and checkout. A lone live stay skips the picker —
 *  its links show straight away. A client-level reset sits under the stay
 *  items — it wipes everything once the branch manager approves; while that
 *  request waits the menu locks to a single cancel item.
 *  `position: fixed` so the menu isn't clipped by the card's overflow. */
function PortalActions({ t, bookings, busy, credit, resetPending, onEdit, onCheckin, onConvert, onAllocate, onMove, onAdd, onPay, onLate, onRedeem, onCheckout, onRecheckin, recheckinLocked, onCancel, onReset, onCancelReset }: {
  t: WorkspaceTheme
  /** Stays the desk can act on — foreign-branch bookings never reach this list. */
  bookings: Booking[]
  /** Booking id a checkout/redeem is running for — its item shows progress. */
  busy: number
  /** The client's outstanding house-held credit — the redeem item shows past 0. */
  credit: number
  /** A reset request is already waiting on the manager — the item disables. */
  resetPending: boolean
  onEdit: (b: Booking) => void
  onCheckin: (b: Booking) => void
  onConvert: (b: Booking) => void
  onAllocate: (b: Booking) => void
  onMove: (b: Booking) => void
  onAdd: (b: Booking) => void
  onPay: (b: Booking) => void
  /** Bill the guest for hours stayed past checkout — the desk edits the charge. */
  onLate: (b: Booking) => void
  onRedeem: (b: Booking) => void
  onCheckout: (b: Booking) => void
  /** Undo a mistaken checkout — the stay reopens on its original span. */
  onRecheckin: (b: Booking) => void
  /** The room a checked-out stay left is spoken for again — the undo locks. */
  recheckinLocked: (b: Booking) => boolean
  onCancel: (b: Booking) => void
  /** Client-level reset — asks the branch manager to wipe the whole history. */
  onReset: () => void
  /** Withdraw the pending reset request — unlocks the stays straight away. */
  onCancelReset: () => void
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ top: 0, right: 0 })
  /** The stay drilled into — null lists the pickable stays. */
  const [stay, setStay] = useState<Booking | null>(null)
  const box = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLButtonElement>(null)

  const close = () => { setOpen(false); setStay(null) }

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const el = e.target as Node
      if (box.current?.contains(el) || menu.current?.contains(el)) return
      close()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const toggle = () => {
    if (open) return close()
    if (ref.current) {
      const r = ref.current.getBoundingClientRect()
      setPos({ top: r.bottom + 6, right: window.innerWidth - r.right })
    }
    setOpen(true)
  }

  /** Live stays lead the picker, then the rest in the ledger's own order. */
  const stays = useMemo(() => {
    const live = bookings.filter((b) => b.status === 'occupied' || b.status === 'reserved' || b.status === 'credit')
    const past = bookings.filter((b) => b.status === 'completed' || b.status === 'cancelled')
    return [...live, ...past]
  }, [bookings])
  const live = stays.filter((b) => b.status !== 'completed' && b.status !== 'cancelled')
  /** A lone live stay skips the picker — its items show straight away. */
  const shown = stay ?? (live.length === 1 ? live[0] : stays.length === 1 ? stays[0] : null)
  const item = `flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-xs font-semibold transition ${t.radius} ${t.navIdle}`
  const go = (b: Booking, fn: (b: Booking) => void) => () => { close(); fn(b) }

  const stayItems = (b: Booking) => {
    // Day rests bill by the hour — the nightly-rate change math doesn't apply.
    const active = b.status === 'occupied' || b.status === 'reserved'
    const isBusy = busy === b.id
    // A checked-out stay can come back while its room is still free.
    const checkedOut = b.status === 'completed' || b.status === 'credit'
    const locked = checkedOut && recheckinLocked(b)
    return (
      <>
        <button type="button" role="menuitem" onClick={go(b, onEdit)} className={item}>
          <Pencil className="size-3.5" /> Edit stay
        </button>
        {checkedOut && b.room != null && (
          <button
            type="button" role="menuitem"
            disabled={isBusy || locked}
            title={locked ? `${b.room_name} is reallocated to another guest` : 'Undo the checkout — the guest returns in house'}
            onClick={go(b, onRecheckin)}
            className={`${item} disabled:opacity-50`}
          >
            {locked ? <Lock className="size-3.5" /> : <LogIn className="size-3.5" />}
            {isBusy ? 'Checking in…' : 'Re-check in'}
          </button>
        )}
        {b.status === 'reserved' && (
          <button type="button" role="menuitem" onClick={go(b, onCheckin)} className={item}>
            <LogIn className="size-3.5" /> Check in
          </button>
        )}
        {active && b.kind === 'day_rest' && (
          <button type="button" role="menuitem" onClick={go(b, onConvert)} className={item}>
            <MoonStar className="size-3.5" /> Convert to check-in
          </button>
        )}
        {active && b.kind !== 'day_rest' && (
          <button type="button" role="menuitem" onClick={go(b, b.room == null ? onAllocate : onMove)} className={item}>
            {b.room == null
              ? <><BedDouble className="size-3.5" /> Allocate room</>
              : <><ArrowLeftRight className="size-3.5" /> Change room</>}
          </button>
        )}
        {active && (
          <button type="button" role="menuitem" onClick={go(b, onAdd)} className={item}>
            <PackagePlus className="size-3.5" /> Pay for package
          </button>
        )}
        {active && (
          <button type="button" role="menuitem" onClick={go(b, onPay)} className={item}>
            <Banknote className="size-3.5" /> Pay / extend stay
          </button>
        )}
        {credit > 0 && (active || b.status === 'credit') && (
          <button type="button" role="menuitem" onClick={go(b, onRedeem)} className={item}>
            <Ticket className="size-3.5" /> Apply advance {formatMoney(credit)}
          </button>
        )}
        {b.status === 'credit' && (
          <button type="button" role="menuitem" onClick={go(b, onPay)} className={item}>
            <Banknote className="size-3.5" /> Settle balance
          </button>
        )}
        {b.status === 'occupied' && (
          <button type="button" role="menuitem" onClick={go(b, onLate)} className={item}>
            <Hourglass className="size-3.5" /> Late check out
          </button>
        )}
        {b.status === 'occupied' && (
          <button type="button" role="menuitem" disabled={isBusy} onClick={go(b, onCheckout)} className={`${item} disabled:opacity-50`}>
            <LogOut className="size-3.5" /> {isBusy ? 'Checking out…' : 'Check out'}
          </button>
        )}
        {active && (
          <button type="button" role="menuitem" onClick={go(b, onCancel)} className={`${item} hover:!text-rose-500`}>
            <Ban className="size-3.5" /> Cancel booking
          </button>
        )}
      </>
    )
  }

  return (
    <span ref={box} className="inline-flex">
      <button
        type="button" ref={ref} onClick={toggle} aria-haspopup="menu" aria-expanded={open}
        className={`inline-flex h-9 items-center justify-center gap-1.5 px-3.5 text-xs font-semibold transition ${t.radius} ${t.brandMark} hover:brightness-110`}
      >
        <Ellipsis className="size-3.5" /> Actions <ChevronDown className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {createPortal(
        <AnimatePresence>
          {open && (
          <motion.div
            ref={menu}
            role="menu"
            initial={{ opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={{ duration: 0.15 }}
            style={{ top: pos.top, right: pos.right }}
            className={`fixed z-[70] w-60 origin-top-right overflow-hidden p-1 ${t.radius} ${t.card} shadow-xl shadow-black/10 dark:shadow-black/40`}
          >
            {resetPending ? (
              <>
                <div className={`border-b px-3 pb-2 pt-1.5 ${t.sidebarDivider}`}>
                  <p className="truncate text-xs font-semibold">Reset pending approval</p>
                  <p className={`mt-0.5 text-[10.5px] ${t.muted}`}>Stays stay locked until the manager decides — or the request is cancelled.</p>
                </div>
                <button type="button" role="menuitem" onClick={() => { close(); onCancelReset() }} className={item}>
                  <Undo2 className="size-3.5" /> Cancel reset request
                </button>
              </>
            ) : shown ? (
              <>
                {stays.length > 1 && (
                  <button type="button" role="menuitem" onClick={() => setStay(null)} className={item}>
                    <ArrowLeft className="size-3.5" /> All stays
                  </button>
                )}
                <div className={`border-b px-3 pb-2 pt-1.5 ${t.sidebarDivider}`}>
                  <p className="truncate text-xs font-semibold">{shown.room_name ?? 'Unallocated stay'}</p>
                  <p className={`mt-0.5 text-[10.5px] ${t.muted}`}>{fmtD(shown.start)} → {fmtD(shown.end)} · {shown.status_label}</p>
                </div>
                {stayItems(shown)}
              </>
            ) : (
              <div className="max-h-80 overflow-y-auto">
                {stays.map((b) => (
                  <button key={b.id} type="button" role="menuitem" onClick={() => setStay(b)} className={item}>
                    <BedDouble className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{b.room_name ?? 'Unallocated stay'}</span>
                      <span className={`block text-[10.5px] font-normal ${t.muted}`}>{fmtD(b.start)} → {fmtD(b.end)} · {b.status_label}</span>
                    </span>
                    <ChevronRight className="size-3.5 shrink-0" />
                  </button>
                ))}
              </div>
            )}
            {/* Client-level action — wipes every stay, payment and voucher
                under them once the branch manager approves. While a request
                waits the locked view above replaces this item entirely. */}
            {!resetPending && (
              <div className={`mt-1 border-t pt-1 ${t.sidebarDivider}`}>
                <button
                  type="button" role="menuitem"
                  onClick={() => { close(); onReset() }}
                  className={`${item} hover:!text-rose-500`}
                >
                  <Eraser className="size-3.5" /> Reset — clear everything
                </button>
              </div>
            )}
          </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </span>
  )
}

/** Check a reserved guest in — they take the room the reservation holds, or
 *  the desk swaps it for another free one on the spot. A reservation booked
 *  ahead without a room must pick one here before the check-in goes through. */
function CheckInStay({ t, b, rooms, credit, owed, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  rooms: Room[]
  /** The client's outstanding house-held credit — offered to apply on check-in. */
  credit: number
  /** Still owed on earlier stays checked out on credit — flagged here so the
   *  desk knows to collect it before handing over the room. */
  owed: number
  onClose: () => void
  onDone: (next: Booking) => void
}) {
  const live = useApi(() => bnb.bookings({ active: '1', limit: 500 }))
  const tills = useApi(bnb.currentTill)
  const [room, setRoom] = useState<Room | null>(() => rooms.find((r) => r.id === b.room) ?? null)
  const [roomQ, setRoomQ] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [applyCredit, setApplyCredit] = useState(true)
  const due = Math.max(0, Number(b.balance))
  /** What the arrival collection actually asks for — the bill net of the
   *  credit the desk opted in, which settles first. */
  const collectDue = Math.max(0, due - (applyCredit ? credit : 0))
  const [pay, setPayRaw] = useState<CheckinPayState>(() => blankCheckinPay(collectDue))
  /** The default amount tracks `collectDue` until the desk types over it. */
  const amtTouched = useRef(false)
  const setPay = (p: CheckinPayState) => {
    if (p.amount !== pay.amount) amtTouched.current = true
    setPayRaw(p)
  }
  useEffect(() => {
    setPayRaw((p) => (amtTouched.current || p.method === 'later' ? p : { ...p, amount: collectDue > 0 ? String(collectDue) : '' }))
  }, [collectDue])
  const tillOpen = tills.data != null
  // A bill the credit covers whole skips the pay form — nothing to collect.
  const collectable = collectDue > 0

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const startMs = new Date(b.start).getTime()
  const endMs = new Date(b.end).getTime()
  /** Rooms another live booking holds over this stay's window. */
  const taken = new Set(
    (live.data ?? [])
      .filter((x) => x.id !== b.id && x.room != null && new Date(x.start).getTime() < endMs && new Date(x.end).getTime() > startMs)
      .map((x) => x.room as number),
  )
  const companions = new Set((b.companions ?? []).map((c) => c.room).filter((r): r is number => r != null))
  const freeNow = (r: Room) => r.status === 'active' && !taken.has(r.id) && !companions.has(r.id)
  // Their reserved room pins first, then free rooms, then the ones they can't take.
  const sorted = useMemo(() => {
    const rank = (r: Room) => (r.id === b.room ? 0 : freeNow(r) ? 1 : 2)
    return [...rooms].sort((x, y) => rank(x) - rank(y) || Number(x.price) - Number(y.price) || x.name.localeCompare(y.name, undefined, { numeric: true }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rooms, live.data, b.room])
  const q = roomQ.trim().toLowerCase()
  const shown = sorted.filter((r) => !q || `${r.name} ${r.type_label}`.toLowerCase().includes(q))

  async function confirm() {
    if (!room || busy) return
    if (collectable && tillOpen && !checkinPayRequest(pay)) {
      return setErr('Pick how the guest settles — a payment method or Pay later.')
    }
    setBusy(true)
    setErr('')
    try {
      // A different pick reallocates first — the reservation holds the new
      // room, then the same check-in lands the guest in it.
      if (room.id !== b.room) await bnb.updateBooking(b.id, { room: room.id })
      // A closed till can't take money — the check-in goes through pay-later.
      const req = collectable ? (tillOpen ? checkinPayRequest(pay) ?? undefined : { method: 'later' as PaymentMethod }) : undefined
      let next = (await bnb.checkinBooking(b.id, req)).booking
      // Their house-held credit settles onto the bill when the desk opted it in.
      if (applyCredit && credit > 0) {
        try {
          next = (await bnb.redeemCredit(b.id)).booking
        } catch { /* The check-in stands — the credit stays redeemable. */ }
      }
      onDone(next)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Check ${b.guest_name} in`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <LogIn className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Check in</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* The stay as reserved — the room picked below is what they take. */}
          <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <span className="font-semibold">{b.room_name ?? 'No room reserved'}</span>
            <span className={t.muted}>{fmtD(b.start)} → {fmtD(b.end)}</span>
            <span className={t.muted}>{stayLength(b)}</span>
            <span className={t.muted}>{b.guests} {b.guests === 1 ? 'guest' : 'guests'}</span>
            {Number(b.paid) > 0 && <span className={t.muted}>prepaid {formatMoney(b.paid)}</span>}
          </div>

          {credit > 0 && (
            <label className={`flex cursor-pointer items-start gap-2.5 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              <input
                type="checkbox" checked={applyCredit} onChange={(e) => setApplyCredit(e.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-sky-600"
              />
              <span>
                <span className="block font-semibold text-sky-700 dark:text-sky-300">
                  <Ticket className="mr-1 inline size-3.5" /> {formatMoney(credit)} advance credit on their account
                </span>
                <span className={`mt-0.5 block ${t.muted}`}>
                  Money the house held from an earlier stay — it settles onto this bill as a voucher payment, no money moves.
                </span>
              </span>
            </label>
          )}

          {owed > 0 && (
            <p className={`flex items-start gap-2.5 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
              <span>
                <span className="block font-semibold text-amber-700 dark:text-amber-300">
                  {b.guest_name.split(' ')[0]} still owes {formatMoney(owed)} — checked out on credit last time
                </span>
                <span className={`mt-0.5 block ${t.muted}`}>
                  The balance stays on their account — settle it from the history row below once they're in.
                </span>
              </span>
            </p>
          )}

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>
              {b.room == null ? 'Allocate a room' : 'Room for the stay'}
            </legend>
            <div className="relative mb-2">
              <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
              <input
                value={roomQ}
                onChange={(e) => setRoomQ(e.target.value)}
                placeholder="Search rooms…"
                className={`h-9 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
              />
            </div>
            {live.loading && !live.data ? (
              <Loading t={t} rows={2} />
            ) : !shown.length ? (
              <Empty
                t={t} icon={BedDouble}
                title={q ? 'No rooms match your search' : 'No rooms in this branch'}
                text={q ? 'Try a different search.' : 'Register a room on the Rooms page first.'}
              />
            ) : (
              <div className="grid grid-cols-1 max-h-64 gap-2 overflow-y-auto pr-1 sm:grid-cols-2" role="radiogroup" aria-label="Room for the stay">
                {shown.map((r) => {
                  const sel = room?.id === r.id
                  const free = freeNow(r)
                  const status = r.id === b.room ? 'Reserved for them'
                    : companions.has(r.id) ? 'Held by a guest on this booking'
                    : r.status !== 'active' ? r.status_label
                    : taken.has(r.id) ? 'Booked for that period'
                    : 'Available'
                  return (
                    <button
                      key={r.id} type="button" role="radio" aria-checked={sel}
                      disabled={!free && r.id !== b.room}
                      onClick={() => setRoom(r)}
                      className={`flex items-center gap-3 p-2.5 text-left transition disabled:cursor-not-allowed ${t.radius} ${
                        sel ? t.navActive : free || r.id === b.room ? `${t.chip} ${t.cardHover}` : `${t.chip} opacity-50`
                      }`}
                    >
                      <span className={`grid size-12 shrink-0 place-items-center overflow-hidden ${t.radius} ${sel ? 'bg-white/15' : t.iconBox}`}>
                        {r.photo ? <img src={r.photo} alt="" loading="lazy" className="size-full object-cover" /> : <BedDouble className="size-5" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{r.name}</span>
                        <span className={`block truncate text-[11px] ${sel ? 'opacity-75' : t.muted}`}>
                          {r.type_label} · {formatMoney(r.price)}/night · sleeps {r.capacity}
                        </span>
                        <span className={`mt-0.5 block truncate text-[10px] font-medium uppercase tracking-wide ${
                          free || r.id === b.room ? (sel ? 'opacity-80' : 'text-emerald-600 dark:text-emerald-400') : 'opacity-60'
                        }`}>
                          {status}
                        </span>
                      </span>
                      {sel && <Check className="size-4 shrink-0" />}
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>
              Payment — collect on arrival
            </legend>
            {collectable ? (
              <CheckinPayFields t={t} due={collectDue} pay={pay} setPay={setPay} tillOpen={tillOpen} />
            ) : (
              <p className={`flex items-center gap-2 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                <Wallet className={`size-3.5 shrink-0 ${t.muted}`} />
                {due > 0
                  ? 'The credit on their account covers the bill — nothing left to collect, the guest just takes the room.'
                  : 'Fully settled ahead — nothing left to collect, the guest just takes the room.'}
              </p>
            )}
          </section>
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Not yet</Button>
          <Button t={t} busy={busy} disabled={!room || (collectable && tillOpen && !checkinPayRequest(pay))} onClick={() => void confirm()}>
            <LogIn className="size-4" /> Check in{pay.method === 'later' || (collectable && !tillOpen) ? ' — pays later' : room && room.id !== b.room ? ` into ${room.name}` : ''}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Room picker for a roomless reservation — allocates without checking in.
 *  Wraps the shared dialog with the live bookings its free-room filter needs. */
function AllocateReserved({ t, b, onClose, onDone, onCheckin }: {
  t: WorkspaceTheme
  b: Booking
  onClose: () => void
  onDone: (saved: Booking) => void
  onCheckin: (saved: Booking) => void
}) {
  const live = useApi(() => bnb.bookings({ active: '1', limit: 500 }))
  return <AllocateRoomDialog t={t} b={b} bookings={live.data ?? []} onAllocated={onDone} onCheckin={onCheckin} onClose={onClose} />
}

/** Convert a live day rest into a checked-in stay — the guest keeps the
 *  day-rest room or takes another free one, the desk confirms the nightly
 *  price, and the top-up collects in the same step when the new bill tops
 *  what the day rest already paid. House-held client credit can settle the
 *  shortfall instead of cash. */
function ConvertStay({ t, b, rooms, credit, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  rooms: Room[]
  /** The client's outstanding house-held credit — offered to cover the top-up. */
  credit: number
  onClose: () => void
  onDone: (next: Booking, applied: ConvertStayResult['applied']) => void
}) {
  const tills = useApi(bnb.currentTill)
  const live = useApi(() => bnb.bookings({ active: '1', limit: 500 }))
  const [room, setRoom] = useState<Room | null>(() => rooms.find((r) => r.id === b.room) ?? null)
  const [roomQ, setRoomQ] = useState('')
  const [nights, setNights] = useState(1)
  /** The rate typed in — null follows the picked room's listed price. */
  const [rateTxt, setRateTxt] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [applyCredit, setApplyCredit] = useState(true)
  const now = useNow(30_000).getTime()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const startMs = new Date(b.start).getTime()
  const fromMs = Math.max(now, startMs)
  const newEndMs = startMs + nights * DAY
  /** Rooms another live booking holds over the stay's new window. */
  const taken = new Set(
    (live.data ?? [])
      .filter((x) => x.id !== b.id && x.room != null && new Date(x.start).getTime() < newEndMs && new Date(x.end).getTime() > fromMs)
      .map((x) => x.room as number),
  )
  const companions = new Set((b.companions ?? []).map((c) => c.room).filter((r): r is number => r != null))
  const freeNow = (r: Room) => r.status === 'active' && !taken.has(r.id) && !companions.has(r.id)
  // The day-rest room pins first, then free rooms, then the ones they can't take.
  const sorted = useMemo(() => {
    const rank = (r: Room) => (r.id === b.room ? 0 : freeNow(r) ? 1 : 2)
    return [...rooms].sort((x, y) => rank(x) - rank(y) || Number(x.price) - Number(y.price) || x.name.localeCompare(y.name, undefined, { numeric: true }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rooms, live.data, b.room, nights])
  const q = roomQ.trim().toLowerCase()
  const shown = sorted.filter((r) => !q || `${r.name} ${r.type_label}`.toLowerCase().includes(q))

  /** The confirmed nightly rate — the room's listed price until typed over. */
  const rate = rateTxt ?? String(room?.price ?? '')
  const pkgSum = (b.packages ?? []).reduce((n, p) => n + Number(p.amount), 0)
  const bill = nights * Number(rate || 0) + pkgSum
  const paid = Number(b.paid)
  const due = Math.max(0, bill - paid)
  // Advance credit settles the shortfall first — the desk collects what's left.
  const topupDue = Math.max(0, due - (applyCredit ? credit : 0))
  const [pay, setPay] = useState<CheckinPayState>(() => blankCheckinPay(topupDue))
  /** The amount keeps tracking the computed top-up until the desk types over it. */
  const amtTouched = useRef(false)
  const setPayD = (p: CheckinPayState) => {
    if (p.amount !== pay.amount) amtTouched.current = true
    setPay(p)
  }
  useEffect(() => {
    setPay((p) => (amtTouched.current || p.method === 'later' ? p : { ...p, amount: topupDue > 0 ? String(topupDue) : '' }))
  }, [topupDue])
  const tillOpen = tills.data != null
  // Nothing left to collect once credit covers the shortfall — no pay form.
  const collectable = topupDue > 0
  const ok = !!room && freeNow(room) && newEndMs > now && !(collectable && tillOpen && !checkinPayRequest(pay))

  async function confirm() {
    if (!ok || !room) return
    setBusy(true)
    setErr('')
    try {
      // A closed till can't take money — the conversion goes through pay-later.
      const payReq = collectable ? (tillOpen ? checkinPayRequest(pay) ?? undefined : { method: 'later' as PaymentMethod }) : undefined
      const r = await bnb.convertStay(b.id, {
        room: room.id,
        nights,
        rate: Number(rate) || 0,
        ...(payReq ?? {}),
      })
      // Their house-held credit settles onto the bill when the desk opted it in.
      let next = r.booking
      if (applyCredit && credit > 0) {
        try {
          next = (await bnb.redeemCredit(b.id)).booking
        } catch { /* The conversion stands — the credit stays redeemable. */ }
      }
      // The top-up's receipts print straight away, like a desk payment.
      try {
        const receipts = r.applied.payments?.map((x) => x.receipt) ?? [r.applied.receipt]
        for (const rn of receipts) {
          const p = (next.payments ?? []).find((x) => x.receipt_number === rn)
          if (p && rn) await printPaymentReceipt(next, receiptPayment(p))
        }
      } catch { /* Printing is best-effort — the payment is already recorded. */ }
      onDone(next, r.applied)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Convert ${b.guest_name}'s day rest to a check-in`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <MoonStar className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Convert to check-in</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · day rest → stay</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* The day rest as booked — the stay re-prices it from the same start. */}
          <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <span className="font-semibold">{b.room_name ?? 'No room'}</span>
            <span className={t.muted}>{fmtD(b.start)} → {fmtD(b.end)}</span>
            <span className={t.muted}>{stayLength(b)}</span>
            {paid > 0 && <span className={t.muted}>paid {formatMoney(paid)}</span>}
          </div>

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Room for the stay</legend>
            <div className="relative mb-2">
              <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
              <input
                value={roomQ}
                onChange={(e) => setRoomQ(e.target.value)}
                placeholder="Search rooms…"
                className={`h-9 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
              />
            </div>
            {live.loading && !live.data ? (
              <Loading t={t} rows={2} />
            ) : !shown.length ? (
              <Empty
                t={t} icon={BedDouble}
                title={q ? 'No rooms match your search' : 'No rooms in this branch'}
                text={q ? 'Try a different search.' : 'Register a room on the Rooms page first.'}
              />
            ) : (
              <div className="grid grid-cols-1 max-h-64 gap-2 overflow-y-auto pr-1 sm:grid-cols-2" role="radiogroup" aria-label="Room for the stay">
                {shown.map((r) => {
                  const sel = room?.id === r.id
                  const free = freeNow(r)
                  const status = r.id === b.room
                    ? free ? 'Their day-rest room' : 'Booked past the day rest'
                    : companions.has(r.id) ? 'Held by a guest on this booking'
                    : r.status !== 'active' ? r.status_label
                    : taken.has(r.id) ? 'Booked for that period'
                    : 'Available'
                  return (
                    <button
                      key={r.id} type="button" role="radio" aria-checked={sel}
                      disabled={!free}
                      onClick={() => { setRoom(r); setRateTxt(null) }}
                      className={`flex items-center gap-3 p-2.5 text-left transition disabled:cursor-not-allowed ${t.radius} ${
                        sel ? t.navActive : free ? `${t.chip} ${t.cardHover}` : `${t.chip} opacity-50`
                      }`}
                    >
                      <span className={`grid size-12 shrink-0 place-items-center overflow-hidden ${t.radius} ${sel ? 'bg-white/15' : t.iconBox}`}>
                        {r.photo ? <img src={r.photo} alt="" loading="lazy" className="size-full object-cover" /> : <BedDouble className="size-5" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{r.name}</span>
                        <span className={`block truncate text-[11px] ${sel ? 'opacity-75' : t.muted}`}>
                          {r.type_label} · {formatMoney(r.price)}/night · sleeps {r.capacity}
                        </span>
                        <span className={`mt-0.5 block truncate text-[10px] font-medium uppercase tracking-wide ${
                          free ? (sel ? 'opacity-80' : 'text-emerald-600 dark:text-emerald-400') : 'opacity-60'
                        }`}>
                          {status}
                        </span>
                      </span>
                      {sel && <Check className="size-4 shrink-0" />}
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>The stay & its price</legend>
            <div className={`space-y-3 px-3 py-2.5 ${t.radius} ${t.chip}`}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1">
                  <button type="button" aria-label="Fewer nights" disabled={nights <= 1} onClick={() => setNights((n) => Math.max(1, n - 1))}
                    className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Minus className="size-3.5" /></button>
                  <span className="min-w-20 text-center text-sm font-semibold tabular-nums">{nights} {nights === 1 ? 'night' : 'nights'}</span>
                  <button type="button" aria-label="More nights" disabled={nights >= 365} onClick={() => setNights((n) => Math.min(365, n + 1))}
                    className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Plus className="size-3.5" /></button>
                </div>
                <span className={`text-xs ${t.muted}`}>Checkout {fmtDT(new Date(newEndMs).toISOString())}</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  t={t} label="Nightly rate" type="number" min={0} step="0.01" required
                  value={rate} onChange={(e) => setRateTxt(e.target.value)}
                />
                <div className="grid grid-cols-1 content-end gap-1 text-xs">
                  <p className="flex justify-between"><span className={t.muted}>New bill</span><b>{formatMoney(bill)}</b></p>
                  <p className="flex justify-between"><span className={t.muted}>Paid on the day rest</span><b>{formatMoney(paid)}</b></p>
                  {applyCredit && credit > 0 && (
                    <p className="flex justify-between"><span className={t.muted}>Advance credit</span><b>−{formatMoney(credit)}</b></p>
                  )}
                  <p className="flex justify-between"><span className="font-medium">To top up</span>
                    <b className={balClass(topupDue)}>{topupDue > 0 ? formatMoney(topupDue) : 'Settled'}</b>
                  </p>
                </div>
              </div>
            </div>
            {newEndMs <= now && <p className="mt-1.5 px-1 text-[11px] text-rose-500">That wouldn't reach tonight — add more nights.</p>}
          </section>

          {/* The client's house-held credit can settle the top-up — the desk can
              leave it unredeemed and take cash instead. */}
          {credit > 0 && (
            <label className={`flex cursor-pointer items-start gap-3 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              <input
                type="checkbox" checked={applyCredit} onChange={(e) => setApplyCredit(e.target.checked)}
                className="mt-0.5 size-4 accent-emerald-600"
              />
              <span>
                <b>Apply {formatMoney(credit)} of their advance credit.</b>
                <span className={t.muted}>
                  {' '}It settles onto this bill — the desk collects what's left.
                </span>
              </span>
            </label>
          )}

          {collectable ? (
            <CheckinPayFields t={t} due={topupDue} pay={pay} setPay={setPayD} tillOpen={tillOpen} />
          ) : (
            <p className={`flex items-start gap-2 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              <Wallet className={`mt-0.5 size-4 shrink-0 ${t.muted}`} />
              <span>
                <b>Fully settled.</b>
                <span className={t.muted}>
                  {' '}The day-rest payment{applyCredit && credit > 0 ? ' and their advance credit' : ''} cover the new bill — nothing left to collect.
                </span>
              </span>
            </p>
          )}

          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Not yet</Button>
          <Button t={t} busy={busy} disabled={!ok} onClick={() => void confirm()}>
            <LogIn className="size-4" /> Check in{pay.method === 'later' || (collectable && !tillOpen) ? ' — pays later' : room && room.id !== b.room ? ` into ${room.name}` : ''}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Success flash for a confirmed room change — reads the server's applied summary. */
const moveText = (b: Booking, a: RoomChangeResult['applied']) => {
  const head = `${b.guest_name} moved to ${b.room_name}`
  if (a.refund) return `${head} — refunded ${formatMoney(a.refund)}.`
  if (a.voucher_code) return `${head} — voucher ${a.voucher_code} (${formatMoney(a.voucher_amount ?? 0)}) issued.`
  if (a.option === 'keep') return `${head} — ${formatMoney(a.difference)} stays on the booking as credit — nothing refunded.`
  if (a.extra_nights) return `${head} — ${a.extra_nights} extra ${a.extra_nights === 1 ? 'night' : 'nights'}, out ${fmtDT(b.end)}.`
  if (a.topup) {
    const owing = a.option === 'topup' ? -Number(a.difference) - Number(a.topup) : 0
    return owing > 0
      ? `${head} — collected ${formatMoney(a.topup)}; ${formatMoney(owing)} stays on the bill.`
      : `${head} — collected ${formatMoney(a.topup)}.`
  }
  if (a.option === 'topup') return `${head} — the ${formatMoney(-Number(a.difference))} shortfall stays on the bill.`
  if (a.kept_nights) return `${head} — now checks out ${fmtDT(b.end)}.`
  return `${head}.`
}

const DAY = 86_400_000

/** Success flash for a cancelled booking — how the collected money was settled. */
const cancelText = (b: Booking, settle: CancelSettle, amount: number, next: Booking) => {
  const head = `${b.guest_name}'s ${b.kind_label.toLowerCase()} was cancelled`
  if (settle === 'refund') return `${head} — ${formatMoney(amount)} withdrawn from the till.`
  if (settle === 'voucher') {
    const code = next.vouchers[0]?.code
    return `${head} — voucher ${code ?? ''} (${formatMoney(amount)}) issued for a future stay.`
  }
  return amount > 0 ? `${head} — ${formatMoney(amount)} paid stays on record as a refund due.` : `${head}.`
}

/** Cancelling a live stay — the receptionist picks what happens to money the
 *  guest already paid: withdraw it as a refund through a till channel, turn
 *  it into a redeemable voucher, or keep it on record as a refund due. */
function CancelStay({ t, b, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  onClose: () => void
  onDone: (next: Booking, settle: CancelSettle, amount: number) => void
}) {
  const tills = useApi(bnb.currentTill)
  const paid = Number(b.paid)
  const [settle, setSettle] = useState<CancelSettle>('refund')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  /** Refund channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker and can't be handed out through it. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, PAYMENT_METHODS), [profile])
  const picked = validMethod(methods, method) as PaymentMethod
  const [ref, setRef] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  // Refunds leave through the open till — same gate collecting money has.
  const open = tills.data
  const tillBlock = !tills.resolved ? ''
    : !open ? 'The till is closed — open it on the Counter page before handing money out.' : ''

  const opts: { id: CancelSettle; icon: LucideIcon; title: string; detail: string; off?: string }[] = [
    { id: 'refund', icon: Banknote, title: 'Withdraw the balance', detail: `Hand ${formatMoney(paid)} back to the guest now — pick the channel below.`, off: tillBlock || undefined },
    { id: 'voucher', icon: Ticket, title: 'Take a voucher', detail: `Issue a ${formatMoney(paid)} voucher — the guest redeems it on a future stay. It never expires.` },
    { id: 'keep', icon: Receipt, title: 'Keep it on record', detail: 'Cancel without returning money — the paid amount stays listed as a refund due in accounts.' },
  ]

  async function confirm() {
    if (settle === 'refund' && tillBlock) return
    setBusy(true)
    setErr('')
    try {
      const next = await bnb.cancelBooking(
        b.id,
        paid > 0
          ? { settle, method: settle === 'refund' ? picked : undefined, reference: ref.trim() || undefined }
          : {},
      )
      onDone(next, settle, paid)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Cancel ${b.guest_name}'s booking`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-lg flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-rose-500/12 text-rose-600 dark:text-rose-300">
              <Ban className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Cancel package</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <span className="font-semibold">{b.room_name}</span>
            <span className={t.muted}>{fmtD(b.start)} → {fmtD(b.end)}</span>
            <span className={t.muted}>{stayLength(b)}</span>
            <span className={t.muted}>paid {formatMoney(paid)}</span>
          </div>

          {paid > 0 ? (
            <>
              <section>
                <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Settle the paid balance</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Settle the paid balance">
                  {opts.map((o) => {
                    const sel = settle === o.id
                    return (
                      <button
                        key={o.id} type="button" role="radio" aria-checked={sel}
                        disabled={!!o.off} title={o.off}
                        onClick={() => setSettle(o.id)}
                        className={`flex flex-col gap-1.5 p-3 text-left transition disabled:cursor-not-allowed ${t.radius} ${
                          sel ? t.navActive : o.off ? `${t.chip} opacity-50` : `${t.chip} ${t.cardHover}`
                        }`}
                      >
                        <span className="flex items-center gap-1.5 text-xs font-semibold"><o.icon className="size-3.5" /> {o.title}</span>
                        <span className={`text-[11px] ${sel ? 'opacity-80' : t.muted}`}>{o.off || o.detail}</span>
                      </button>
                    )
                  })}
                </div>
              </section>

              {settle === 'refund' && !tillBlock && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Select t={t} label="Refund through" value={picked} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                    {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </Select>
                  <Input t={t} label="Reference (optional)" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Receipt or transaction ref" />
                </div>
              )}
            </>
          ) : (
            <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              Nothing was collected on this booking — cancelling just frees the room for its period.
            </p>
          )}
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Keep booking</Button>
          <Button t={t} variant="danger" busy={busy} disabled={settle === 'refund' && !!tillBlock && paid > 0} onClick={() => void confirm()}>
            <Ban className="size-4" /> Cancel package
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** The portal's change-room flow — pick a free room, see the credit/cost
 *  difference on the unused nights, settle it, confirm. Money options ask for
 *  the channel they move through; the server re-quotes and applies atomically. */
function ChangeRoom({ t, b, rooms, dir: dir0, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  rooms: Room[]
  /** 'up' starts the picker on pricier rooms (upgrade), 'down' on cheaper
   *  ones (downgrade), 'same' on rooms of the same type — the package popup
   *  launches it with a direction, and the receptionist can still switch it
   *  inside the dialog. */
  dir?: 'up' | 'down' | 'same'
  onClose: () => void
  onDone: (next: Booking, applied: RoomChangeResult['applied']) => void
}) {
  const live = useApi(() => bnb.bookings({ active: '1', limit: 500 }))
  const [dir, setDir] = useState<'up' | 'down' | 'same' | undefined>(dir0)
  const [room, setRoom] = useState<Room | null>(null)
  const [roomQ, setRoomQ] = useState('')
  const [option, setOption] = useState<RoomChangeOption | ''>('')
  const [keep, setKeep] = useState(1)
  const [method, setMethod] = useState<PaymentMethod>('cash')
  /** Settlement channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker and can't settle the difference. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, PAYMENT_METHODS), [profile])
  const picked = validMethod(methods, method) as PaymentMethod
  const [ref, setRef] = useState('')
  /** The new room's agreed nightly rate — tracks its card price until the
   *  desk types over it; `rateDirty` marks it manual like `amtDirty`. */
  const [rateInput, setRateInput] = useState('')
  const [rateDirty, setRateDirty] = useState(false)
  /** The top-up amount tracks the computed shortfall until the desk types
   *  over it — `amtDirty` marks it manual, like `PayStay`'s `dirty`. */
  const [topupAmt, setTopupAmt] = useState('')
  const [amtDirty, setAmtDirty] = useState(false)
  /** Spend the client's house-held advance credit on the top-up — the
   *  vouchers redeem onto the bill first, then the shortfall nets out. */
  const [useCredit, setUseCredit] = useState(true)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const now = useNow(30_000).getTime()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const startMs = new Date(b.start).getTime()
  const endMs = new Date(b.end).getTime()
  // Nights still movable — the nights still to sleep, the same count the
  // server prices the change on. The in-progress night moves too — the guest
  // sleeps it in the new room.
  const nightsLeft = unusedNights(b, now)
  const changeFrom = Math.max(now, startMs)
  // The credit's basis — the agreed rate when the desk settled one, else the
  // room's listed price. The server credits the same, so direction and quote match.
  const curRoom = rooms.find((r) => r.id === b.room)
  const oldRate = Number(b.rate ?? curRoom?.price ?? 0)

  /** Rooms another live booking holds over a window starting at the change. */
  const busyRooms = (end: number) =>
    new Set((live.data ?? [])
      .filter((x) => x.id !== b.id && new Date(x.start).getTime() < end && new Date(x.end).getTime() > changeFrom)
      .map((x) => x.room))
  const blocked = busyRooms(endMs)
  const companions = new Set((b.companions ?? []).map((c) => c.room).filter((r): r is number => r != null))
  const freeNow = (r: Room) => r.status === 'active' && r.id !== b.room && !blocked.has(r.id) && !companions.has(r.id)
  const fits = (r: Room) =>
    !dir || (dir === 'up' ? Number(r.price) > oldRate
      : dir === 'down' ? Number(r.price) < oldRate
      : r.room_type === curRoom?.room_type)
  const sorted = useMemo(
    () => rooms.filter(fits).sort((x, y) => Number(freeNow(y)) - Number(freeNow(x)) || Number(x.price) - Number(y.price) || x.name.localeCompare(y.name, undefined, { numeric: true })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rooms, live.data, changeFrom, endMs, dir],
  )
  const q = roomQ.trim().toLowerCase()
  const shown = sorted.filter((r) => !q || `${r.name} ${r.type_label}`.toLowerCase().includes(q))

  // The new room's rate is the desk's agreed figure once typed over — the
  // card price otherwise. The whole quote and every option re-price off it.
  const newRate = room ? (rateDirty ? Number(rateInput) || 0 : Number(room.price)) : 0
  const rateOk = !room || (Number.isFinite(Number(rateInput)) && Number(rateInput) > 0)
  const credit = nightsLeft * oldRate
  const cost = nightsLeft * newRate
  const diff = credit - cost
  const affordable = newRate ? Math.floor(credit / newRate) : 0
  const top = keep * newRate - credit
  const shortfall = Math.max(0, -diff)
  /** The client's outstanding house-held credit — offered to cover the top-up. */
  const creditQ = useApi(() => bnb.clientCredit(clientKey(b)), [b.id])
  const creditTotal = Number(creditQ.data?.total ?? 0)
  // Money already held on the booking — an overpayment the reprice spends
  // first. The client's advance credit joins it when the desk opts it in.
  const held = Math.max(0, Number(b.held))
  const spendable = held + (useCredit ? creditTotal : 0)
  /** What the desk still has to collect once the held money soaks the shortfall. */
  const topupDue = Math.max(0, shortfall - spendable)
  // Collecting less leaves the rest owing on the bill; more rides on as
  // advance credit; 0 defers the whole shortfall to the held money/checkout.
  const topupShown = amtDirty ? topupAmt : (topupDue > 0 || shortfall ? String(topupDue) : '')
  const amtOk = option !== 'topup' || (topupShown.trim() !== '' && Number.isFinite(Number(topupShown)) && Number(topupShown) >= 0)
  // A top-up the held money already covers collects nothing — no channel to pick.
  const needsMethod = option === 'refund' || (option === 'topup' && Number(topupShown) > 0) || (option === 'split' && top > 0)

  type Opt = { id: RoomChangeOption; icon: LucideIcon; title: string; detail: string; off?: string }
  const left = (a: number) => (a > 0 ? ` Leftover ${formatMoney(a)} stays as credit.` : '')
  const options: Opt[] = !room || nightsLeft < 1 ? []
    : diff === 0 ? [
        { id: 'switch', icon: ArrowLeftRight, title: 'Switch rooms', detail: `Same nightly rate — nothing to settle. Still out ${fmtDT(b.end)}.` },
      ]
    : diff > 0 ? (() => {
        const extra = newRate > 0 ? Math.floor(diff / newRate) : 0
        const extendedEnd = endMs + extra * DAY
        /** A cleared/zero rate leaves newRate 0 — the balance can't buy a
         *  night, and an unpriceable one (too tiny) lands past the date
         *  range; either way Extend drops off with a reason instead of
         *  formatting an invalid date. */
        const checksOut = Number.isFinite(extendedEnd) ? fmtDT(new Date(extendedEnd).toISOString()) : null
        return [
          { id: 'refund', icon: Banknote, title: 'Refund the balance', detail: `Hand ${formatMoney(diff)} back to the guest — pick the channel below.` },
          { id: 'extend', icon: CalendarPlus, title: 'Extend the stay',
            detail: `The balance buys ${extra} extra ${extra === 1 ? 'night' : 'nights'} — checks out ${checksOut}.${left(diff - extra * newRate)}`,
            off: extra < 1 || !checksOut
              ? `The balance can't buy one night in ${room.name} — refund it or take a voucher.`
              : busyRooms(extendedEnd).has(room.id) ? `${room.name} is booked during the extra nights.` : undefined },
          { id: 'voucher', icon: Ticket, title: 'Take a voucher', detail: `Issue a ${formatMoney(diff)} voucher — the guest redeems it on a future stay. It never expires.` },
          { id: 'keep', icon: PiggyBank, title: 'Keep it — no refund', detail: `No money back — the ${formatMoney(diff)} difference stays on the booking as credit.` },
        ]
      })()
    : [
        { id: 'topup', icon: Wallet, title: 'Top up the shortfall', detail: `Collect ${formatMoney(-diff)} to keep all ${nightsLeft} nights — still out ${fmtDT(b.end)}.${spendable > 0 ? ` ${formatMoney(Math.min(spendable, -diff))} held money covers it first.` : ''} The amount is editable below.` },
        { id: 'shorten', icon: CalendarMinus, title: 'Shorten the stay',
          detail: `The credit covers ${affordable} of ${nightsLeft} nights — checks out ${fmtDT(new Date(endMs - (nightsLeft - affordable) * DAY).toISOString())}.${left(credit - affordable * newRate)}`,
          off: affordable < 1 ? `The credit doesn't cover one night in ${room.name} — pick another room.` : undefined },
        { id: 'split', icon: CalendarClock, title: 'Shorten & top up', detail: 'Keep some nights, pay for the rest — set the split below.' },
      ]

  const pickRoom = (r: Room) => {
    setRoom(r)
    setOption('')
    setErr('')
    setRateInput(String(r.price))
    setRateDirty(false)
    setAmtDirty(false)
    setTopupAmt('')
    setKeep(Math.max(1, Math.min(nightsLeft, Math.floor(credit / Number(r.price)) + 1)))
  }

  /** Switching direction re-filters the list — a picked room may no longer
   *  fit, so the selection (and its settlement) resets. */
  const pickDir = (d?: 'up' | 'down' | 'same') => {
    if (d === dir) return
    setDir(d)
    setRoom(null)
    setOption('')
    setRateInput('')
    setRateDirty(false)
    setAmtDirty(false)
    setTopupAmt('')
    setErr('')
  }

  async function confirm() {
    if (!room || !option) return
    setBusy(true)
    setErr('')
    try {
      // Credit the desk opted in redeems onto the bill first — its voucher
      // row grows the money the top-up's shortfall settles from.
      if (option === 'topup' && useCredit && creditTotal > 0) {
        await bnb.redeemCredit(b.id)
      }
      const r = await bnb.changeRoom(b.id, {
        room: room.id,
        option,
        nights: option === 'split' ? keep : undefined,
        rate: rateDirty && Number(rateInput) !== Number(room.price) ? Number(rateInput) : undefined,
        amount: option === 'topup' ? Number(topupShown) : undefined,
        method: needsMethod ? picked : undefined,
        reference: ref.trim() || undefined,
      })
      onDone(r.booking, r.applied)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`${dir === 'up' ? 'Upgrade' : dir === 'down' ? 'Downgrade' : 'Change'} room for ${b.guest_name}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              {dir === 'up' ? <TrendingUp className="size-5" /> : dir === 'down' ? <TrendingDown className="size-5" /> : dir === 'same' ? <Equal className="size-5" /> : <ArrowLeftRight className="size-5" />}
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>{dir === 'up' ? 'Upgrade room' : dir === 'down' ? 'Downgrade room' : dir === 'same' ? 'Same-type swap' : 'Change room'}</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* The stay as it stands — nights already slept don't reprice. */}
          <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <span className="font-semibold">{b.room_name}</span>
            <span className={t.muted}>{fmtD(b.start)} → {fmtD(b.end)}</span>
            <span className={t.muted}>{nightsLeft} of {b.nights} {b.nights === 1 ? 'night' : 'nights'} left</span>
            <span className={t.muted}>{formatMoney(oldRate)}/night{b.rate ? ' · agreed rate' : ''}</span>
          </div>

          {nightsLeft < 1 ? (
            <Empty t={t} icon={CalendarClock} title="Stay ended" text="This booking has no unused nights left to move." />
          ) : (
            <>
              <section>
                <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>
                  {dir === 'up' ? 'Pricier rooms' : dir === 'down' ? 'Cheaper rooms' : dir === 'same' ? `${curRoom?.type_label ?? 'Same-type'} rooms` : 'New room'}
                </legend>
                <div className="mb-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Move direction">
                  {([
                    { id: undefined, icon: ArrowLeftRight, label: 'All rooms' },
                    { id: 'same', icon: Equal, label: 'Same type' },
                    { id: 'up', icon: TrendingUp, label: 'Upgrade' },
                    { id: 'down', icon: TrendingDown, label: 'Downgrade' },
                  ] as { id?: 'up' | 'down' | 'same'; icon: LucideIcon; label: string }[]).map((d) => (
                    <button
                      key={d.label} type="button" role="radio" aria-checked={dir === d.id}
                      onClick={() => pickDir(d.id)}
                      className={`flex h-8 items-center gap-1.5 px-3 text-xs font-semibold transition ${t.radius} ${dir === d.id ? t.navActive : t.chip}`}
                    >
                      <d.icon className="size-3.5" /> {d.label}
                    </button>
                  ))}
                </div>
                <div className="relative mb-2">
                  <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
                  <input
                    value={roomQ}
                    onChange={(e) => setRoomQ(e.target.value)}
                    placeholder="Search rooms…"
                    className={`h-9 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
                  />
                </div>
                {live.loading && !live.data ? (
                  <Loading t={t} rows={2} />
                ) : !sorted.length ? (
                  <Empty t={t} icon={BedDouble}
                    title={dir === 'up' ? 'No pricier rooms' : dir === 'down' ? 'No cheaper rooms' : dir === 'same' ? `No other ${curRoom?.type_label ?? 'same-type'} rooms` : 'No other rooms'}
                    text={dir === 'same' ? 'Pick All rooms above to widen the search.' : dir ? 'Pick All rooms above for a like-for-like swap.' : 'There is no other room in this branch to move into.'} />
                ) : !shown.length ? (
                  <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>No rooms match your search.</p>
                ) : (
                  <div className="grid grid-cols-1 max-h-64 gap-2 overflow-y-auto pr-1 sm:grid-cols-2" role="radiogroup" aria-label="New room">
                    {shown.map((r) => {
                      const free = freeNow(r)
                      const sel = room?.id === r.id
                      const status = r.id === b.room ? 'Current room'
                        : companions.has(r.id) ? 'Held by a guest on this booking'
                        : r.status !== 'active' ? r.status_label
                        : blocked.has(r.id) ? 'Booked for that period'
                        : 'Available'
                      return (
                        <button
                          key={r.id} type="button" role="radio" aria-checked={sel}
                          disabled={!free && !sel}
                          onClick={() => pickRoom(r)}
                          className={`flex items-center gap-3 p-2.5 text-left transition disabled:cursor-not-allowed ${t.radius} ${
                            sel ? t.navActive : free ? `${t.chip} ${t.cardHover}` : `${t.chip} opacity-50`
                          }`}
                        >
                          <span className={`grid size-12 shrink-0 place-items-center overflow-hidden ${t.radius} ${sel ? 'bg-white/15' : t.iconBox}`}>
                            {r.photo ? <img src={r.photo} alt="" loading="lazy" className="size-full object-cover" /> : <BedDouble className="size-5" />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{r.name}</span>
                            <span className={`block truncate text-[11px] ${sel ? 'opacity-75' : t.muted}`}>
                              {r.type_label} · {formatMoney(r.price)}/night · sleeps {r.capacity}
                            </span>
                            <span className={`mt-0.5 block truncate text-[10px] font-medium uppercase tracking-wide ${
                              free ? (sel ? 'opacity-80' : 'text-emerald-600 dark:text-emerald-400') : 'opacity-60'
                            }`}>
                              {status}
                            </span>
                          </span>
                          {sel && <Check className="size-4 shrink-0" />}
                        </button>
                      )
                    })}
                  </div>
                )}
              </section>

              {room && (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Input
                      t={t} label={`${room.name} nightly rate`} type="number" min={0.01} step="0.01" required
                      value={rateDirty ? rateInput : String(room.price)}
                      onChange={(e) => { setRateDirty(true); setRateInput(e.target.value) }}
                    />
                    {rateDirty && Number(rateInput) !== Number(room.price) && (
                      <p className={`self-end px-1 pb-2 text-[11px] ${t.muted}`}>
                        Listed {formatMoney(room.price)}/night — the agreed rate prices the unused nights and stays on the booking.
                      </p>
                    )}
                  </div>
                  {!rateOk ? (
                    <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>Enter a nightly rate above zero — the move's quote prices the unused nights off it.</p>
                  ) : (
                    <>
                  {/* The quote — the server re-runs the same math before applying. */}
                  <div className={`grid grid-cols-1 gap-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                    <p className="flex justify-between"><span className={t.muted}>Remaining credit · {nightsLeft} {nightsLeft === 1 ? 'night' : 'nights'} × {formatMoney(oldRate)}</span><b>{formatMoney(credit)}</b></p>
                    <p className="flex justify-between"><span className={t.muted}>New room cost · {nightsLeft} × {formatMoney(newRate)}</span><b>{formatMoney(cost)}</b></p>
                    <p className="flex justify-between"><span className="font-medium">Difference</span>
                      <b className={diff > 0 ? 'text-emerald-600 dark:text-emerald-400' : diff < 0 ? 'text-amber-600 dark:text-amber-400' : ''}>
                        {diff === 0 ? 'Even — nothing to settle' : diff > 0 ? `${formatMoney(diff)} back to the guest` : `${formatMoney(-diff)} to collect`}
                      </b>
                    </p>
                  </div>

                  <section>
                    <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>
                      {diff === 0 ? 'Confirm the move' : 'Settle the difference'}
                    </legend>
                    <div className={`grid gap-2 ${options.length > 3 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`} role="radiogroup" aria-label="Settle the difference">
                      {options.map((o) => {
                        const sel = option === o.id
                        return (
                          <button
                            key={o.id} type="button" role="radio" aria-checked={sel}
                            disabled={!!o.off} title={o.off}
                            onClick={() => setOption(o.id)}
                            className={`flex flex-col gap-1.5 p-3 text-left transition disabled:cursor-not-allowed ${t.radius} ${
                              sel ? t.navActive : o.off ? `${t.chip} opacity-50` : `${t.chip} ${t.cardHover}`
                            }`}
                          >
                            <span className="flex items-center gap-1.5 text-xs font-semibold"><o.icon className="size-3.5" /> {o.title}</span>
                            <span className={`text-[11px] ${sel ? 'opacity-80' : t.muted}`}>{o.off || o.detail}</span>
                          </button>
                        )
                      })}
                    </div>
                  </section>

                  {option === 'split' && (
                    <div className={`flex flex-wrap items-center gap-3 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                      <span className={t.muted}>Nights to keep in {room.name}</span>
                      <div className="flex items-center gap-1">
                        <button type="button" aria-label="Fewer nights" disabled={keep <= 1} onClick={() => setKeep((k) => Math.max(1, k - 1))}
                          className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Minus className="size-3.5" /></button>
                        <span className="min-w-14 text-center text-sm font-semibold tabular-nums">{keep} {keep === 1 ? 'night' : 'nights'}</span>
                        <button type="button" aria-label="More nights" disabled={keep >= nightsLeft} onClick={() => setKeep((k) => Math.min(nightsLeft, k + 1))}
                          className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Plus className="size-3.5" /></button>
                      </div>
                      <span className={t.muted}>
                        Checks out {fmtDT(new Date(endMs - (nightsLeft - keep) * DAY).toISOString())}
                        {' · '}{top > 0 ? `top up ${formatMoney(top)}` : `leftover ${formatMoney(-top)} stays as credit`}
                      </span>
                    </div>
                  )}

                  {needsMethod && (
                    <div className={`grid gap-3 ${option === 'topup' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
                      {option === 'topup' && (
                        <Input
                          t={t} label="Top-up amount" type="number" min={0} step="0.01" required
                          value={topupShown}
                          onChange={(e) => { setAmtDirty(true); setTopupAmt(e.target.value) }}
                        />
                      )}
                      <Select t={t} label={option === 'refund' ? 'Refund through' : 'Paid via'} value={picked} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                        {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                      </Select>
                      <Input t={t} label="Reference (optional)" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Receipt or transaction ref" />
                    </div>
                  )}
                  {option === 'topup' && creditTotal > 0 && (
                    <label className={`flex w-fit cursor-pointer items-center gap-2.5 px-3 py-2.5 text-xs font-semibold ${t.radius} ${t.chip}`}>
                      <input type="checkbox" checked={useCredit} onChange={(e) => setUseCredit(e.target.checked)} className="size-4 shrink-0 accent-violet-600" />
                      <span className={t.muted}>
                        <Ticket className="mr-1 inline size-3.5" /> Apply {b.guest_name.split(' ')[0]}'s {formatMoney(creditTotal)} advance credit —
                        it settles onto the bill as a voucher payment, no money moves.
                      </span>
                    </label>
                  )}
                  {option === 'topup' && spendable > 0 && (
                    <p className={`-mt-1 px-1 text-[11px] ${t.muted}`}>
                      {shortfall <= spendable
                        ? `${formatMoney(Math.min(spendable, shortfall))} held money covers the whole shortfall — nothing to collect.`
                        : `${formatMoney(spendable)} held money covers part — collect ${formatMoney(topupDue)}.`}
                    </p>
                  )}
                  {option === 'topup' && amtOk && Number(topupShown) !== topupDue && (
                    <p className={`-mt-3 px-1 text-[11px] ${t.muted}`}>
                      {Number(topupShown) < topupDue
                        ? `${formatMoney(topupDue - Number(topupShown))} of the shortfall stays owing on the bill.`
                        : `${formatMoney(Number(topupShown) - topupDue)} over the shortfall stays on the booking as advance credit.`}
                    </p>
                  )}
                    </>
                  )}
                </>
              )}
            </>
          )}
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} busy={busy} disabled={!room || !option || !amtOk || !rateOk} onClick={() => void confirm()}>
            <Check className="size-4" /> Confirm change
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Success flash for a recorded payment — mentions the nights when the stay
 *  stretched and the channel split when the guest paid two ways. */
const payText = (b: Booking, a: PayResult['applied'], next: Booking) => {
  const split = a.payments?.length === 2
    ? ` — split ${a.payments.map((p) => `${formatMoney(p.amount)} via ${COLLECT_METHODS.find((o) => o.value === p.method)?.label ?? p.method}`).join(' + ')}`
    : ''
  return a.method === 'voucher'
    ? `${formatMoney(a.amount)} advance credit applied to ${b.guest_name}'s bill.`
    : a.method === 'later'
    ? a.extra_nights
      ? `${b.guest_name} pays later — stays ${a.extra_nights} extra ${a.extra_nights === 1 ? 'night' : 'nights'}, out ${fmtDT(next.end)}.`
      : a.late_hours
        ? `${b.guest_name} pays later — a ${a.late_hours}h late check-out charge of ${formatMoney(a.late_charge ?? 0)} sits on the bill.`
        : `${b.guest_name} pays later — the amount stays on the bill.`
    : a.method === 'balance'
    ? a.extra_nights
      ? `The held balance covered it — ${b.guest_name} stays ${a.extra_nights} extra ${a.extra_nights === 1 ? 'night' : 'nights'}, out ${fmtDT(next.end)}.`
      : a.late_hours
        ? `The held balance covered ${b.guest_name}'s ${a.late_hours}h late check-out charge of ${formatMoney(a.late_charge ?? 0)}.`
        : `The held balance settled ${b.guest_name}'s bill.`
    : a.late_hours
      ? `Collected ${formatMoney(a.amount)}${split} — ${b.guest_name} billed ${formatMoney(a.late_charge ?? 0)} for ${a.late_hours}h past checkout.`
      : a.extra_nights
      ? `Collected ${formatMoney(a.amount)}${split} — ${b.guest_name} stays ${a.extra_nights} extra ${a.extra_nights === 1 ? 'night' : 'nights'}, out ${fmtDT(next.end)}.`
      : b.status === 'credit' && next.status === 'completed'
        ? `Collected ${formatMoney(a.amount)}${split} — ${b.guest_name}'s balance is settled and the stay shows completed.`
        : `Collected ${formatMoney(a.amount)}${split} on ${b.guest_name}'s booking.`
}

/** The void's outcome line — what the nulled payment pulled back with it. */
const voidText = (a: PaymentVoidResult['applied']) => {
  const bits = [`Payment ${a.receipt} nulled — ${a.reason}.`]
  if (a.nights_deducted) bits.push(`${a.nights_deducted} ${a.nights_deducted === 1 ? 'night' : 'nights'} pulled off the checkout.`)
  if (a.package_removed) bits.push(`${a.package_removed} came off the bill.`)
  if (a.commission_reverted) bits.push(`${formatMoney(a.commission_reverted)} referral commission clawed back.`)
  if (a.status === 'credit') bits.push('The stay is back out on credit.')
  return bits.join(' ')
}

/** One sheet for the stay's money — record a payment, buy extra nights on the
 *  same room at its nightly rate, or redeem the client's held/advance balance.
 *  Money needs the counter till open and, for a receptionist, it must be their
 *  own session. `late` pre-sets the hours overstayed past checkout — the
 *  "Late check out" menu action. */
function PayStay({ t, b, late, credit, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  /** Bill hours overstayed past checkout — a charge row lands on the bill and
   *  this payment settles it; the desk edits the amount. */
  late?: boolean
  /** The client's outstanding house-held credit — offered to settle the charge. */
  credit?: number
  onClose: () => void
  onDone: (next: Booking, applied: PayResult['applied']) => void
}) {
  const tills = useApi(bnb.currentTill)
  const live = useApi(() => bnb.bookings({ active: '1', limit: 500 }))
  const [extra, setExtra] = useState(0)
  /** Hours past the booked checkout — prefilled from the clock, the desk can adjust. */
  const [lateHrs, setLateHrs] = useState(() =>
    Math.max(1, Math.ceil((Date.now() - new Date(b.end).getTime()) / 3_600_000)))
  const [amount, setAmount] = useState('')
  const [dirty, setDirty] = useState(false)
  const [method, setMethod] = useState<PaymentMethod | ''>('')
  const [ref, setRef] = useState('')
  // Split across two channels — the guest pays part one way, part the other.
  const [split, setSplit] = useState(false)
  const [method2, setMethod2] = useState<PaymentMethod | ''>('')
  const [leg1, setLeg1] = useState('')
  const [leg2, setLeg2] = useState('')
  const [ref2, setRef2] = useState('')
  const [note, setNote] = useState('')
  const [paidAt, setPaidAt] = useState('')
  const [till, setTill] = useState<string | undefined>(undefined)
  /** Spend the client's house-held advance credit on this charge — the
   *  vouchers redeem onto the bill first, then the held balance settles it. */
  const [useCredit, setUseCredit] = useState(true)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const now = useNow(30_000).getTime()
  // Time paid defaults to now (ticking until the receptionist overrides it).
  const shownPaidAt = paidAt || localDT(new Date(now))

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  /** Collect channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker; a stale pick clears so nothing
   *  disabled is submitted. The clearing effect sits below `methods`. */
  const profile = useBranchProfile().data
  const collectMethods = useMemo(() => enabledMethods(profile, COLLECT_METHODS), [profile])

  // 'later' and 'balance' move no money — both are marker rows.
  const marker = method === 'later' || method === 'balance'
  const open = tills.data
  // Money paid earlier files into the session that held it — the pick names
  // that session when the paid time falls outside the open till's window,
  // and stands in for an open till entirely while the counter is shut.
  const tillPicks = useTillPicks(marker ? null : shownPaidAt)
  const tillNeeded = !!method && !marker && backdated(open ?? null, shownPaidAt)
  const tillSug = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!tillNeeded) {
      tillSug.current = undefined
      if (till !== undefined) setTill(undefined)
      return
    }
    const suggested = suggestTill(open ?? null, tillPicks.sessions, shownPaidAt)
    // Keep the desk's own pick — only re-suggest while the field still holds
    // our last suggestion (or hasn't been touched yet).
    if (till === undefined || till === tillSug.current) {
      tillSug.current = suggested
      if (till !== suggested) setTill(suggested)
    } else {
      tillSug.current = suggested
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tillNeeded, shownPaidAt, till, open?.id, tillPicks.sessions])
  // A picked session stands in for an open till; only a shut counter with no
  // session picked blocks collecting — another receptionist's live till
  // doesn't (the collection files under this updater's name).
  const tillBlock = !tills.resolved ? ''
    : !open ? (till ? '' : 'The till is closed — pick the session this money was received in.')
    : ''

  const endMs = new Date(b.end).getTime()
  // Extra nights bill at the stay's effective rate — the agreed rate when the
  // desk settled one (unless the branch bills listed prices only), else the
  // room's card price. The server charges the same, so the quote matches.
  const rate = Number(b.nightly)
  /** Late check-out bills by the hour — the nightly rate prorated over a day. */
  const hourly = Math.round((rate / 24) * 100) / 100
  const lateCost = Math.round(lateHrs * hourly * 100) / 100
  const diff = Number(b.bill) - Number(b.paid)
  const due = Math.max(0, diff)
  // Money already held on the booking — an overpayment the new charge spends
  // first. The client's advance credit joins it when the desk opts it in.
  const held = Math.max(0, -diff)
  const spendable = held + (useCredit ? Number(credit ?? 0) : 0)
  const extCost = extra * rate
  const newEndMs = endMs + extra * DAY
  // Another live booking on the same room blocks the extension window.
  const extClash = extra > 0 && b.room != null && (live.data ?? []).some(
    (x) => x.id !== b.id && x.room === b.room && new Date(x.start).getTime() < newEndMs && new Date(x.end).getTime() > endMs,
  )
  const extShort = extra > 0 && newEndMs <= now

  // Prefills — the late-checkout charge or extension cost, else the balance
  // still due — until typed over. The held balance soaks the charge first,
  // so the default collect drops to just the shortfall. For "Held balance"
  // the field is the charge itself — the set bill auto-filled, editable.
  const target = late ? (dirty ? Number(amount) || 0 : lateCost)
    : extra > 0 ? (method === 'balance' && dirty ? Number(amount) || 0 : extCost)
    : due
  const restDue = Math.max(0, target - spendable)
  const shown = dirty ? amount : (late ? String(lateCost) : restDue > 0 ? String(restDue) : target > 0 ? '0' : '')
  // For a late check-out `shown` is the charge, not the collection — the
  // balance still soaks it, so what the desk actually collects nets out.
  const collectAmt = late ? restDue : Number(shown) || 0
  // "Held balance" settles the charge without collecting — offered whenever
  // there's balance to spend on a charge; a shortfall stays due on the bill.
  const balOk = target > 0 && spendable > 0
  // The deduction auto-fills with the set bill — the extension's cost, the
  // late charge, or the slice of the bill the balance covers — until typed
  // over. A settle can't deduct more than the balance holds; a charge can
  // outrun it and leave the shortfall owing.
  const balShown = dirty ? amount : String((late ? lateCost : extra > 0 ? extCost : Math.min(due, spendable)) || '')
  const balAmt = Number(balShown) || 0
  const balAmtOk = extra > 0
    ? balShown.trim() !== '' && Number.isFinite(Number(balShown)) && balAmt >= 0
    : late ? Number(shown) > 0
    : balAmt > 0 && balAmt <= spendable
  // What the typed deduction leaves on the bill — a charge's shortfall past
  // the spendable balance, or the due left after a part-settle.
  const balLeft = late || extra > 0 ? Math.max(0, balAmt - spendable) : Math.max(0, due - balAmt)
  const methods = useMemo(
    () => (balOk ? [...collectMethods, { value: 'balance' as PaymentMethod, label: `Held balance (${formatMoney(spendable)})` }] : collectMethods),
    [collectMethods, balOk, spendable],
  )
  useEffect(() => {
    if (method && !methods.some((m) => m.value === method)) setMethod('')
    if (method2 && !collectMethods.some((m) => m.value === method2)) setMethod2('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectMethods, methods])
  const needsRef = methodNeedsRef
  const legLabel = (m: PaymentMethod | '') => COLLECT_METHODS.find((o) => o.value === m)?.label ?? 'Amount'
  // Split legs — a leg the desk hasn't typed into auto-fills to the rest of
  // the target total; typing either side settles the other to the remainder.
  const l1Touched = useRef(false)
  const l2Touched = useRef(false)
  const rest = (v: string) => String(Math.max(0, Math.round((Number(shown || 0) - (Number(v) || 0)) * 100) / 100))
  useEffect(() => {
    if (!split) return
    const a1 = l1Touched.current ? leg1 : rest(leg2)
    const a2 = l2Touched.current ? leg2 : rest(a1)
    if (a1 !== leg1 || a2 !== leg2) { setLeg1(a1); setLeg2(a2) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, split])

  const n1 = Number(leg1) || 0, n2 = Number(leg2) || 0
  const splitTotal = n1 + n2
  // A marker moves no money — no amount needed and the till can stay shut. A
  // picked session stands in for an open till when collecting late money.
  const tillOk = marker || !!open || !!till
  // Nothing to charge and nothing to collect, but the desk opted the client's
  // advance credit in — the sheet then just drops it onto the stay.
  const redeemOnly = !late && extra === 0 && target === 0 && !method
    && !(dirty && Number(amount) > 0) && useCredit && Number(credit ?? 0) > 0
  const ok = redeemOnly || (split
    ? !!method && method !== 'later' && !!method2 && n1 > 0 && n2 > 0 && !tillBlock && tillOk
      && (!needsRef(method) || !!ref.trim()) && (!needsRef(method2) || !!ref2.trim())
      && !extClash && !extShort && (!late || Number(shown) > 0)
    : !!method && (marker ? method !== 'balance' || balAmtOk : (collectAmt > 0 && !tillBlock && tillOk)) && (!needsRef(method) || !!ref.trim()) && !extClash && !extShort && (!late || Number(shown) > 0))

  async function confirm() {
    if (busy || !ok || (!method && !redeemOnly)) return
    setBusy(true)
    setErr('')
    try {
      // Nothing else to do — just drop the client's advance credit on the stay.
      if (redeemOnly) {
        const r = await bnb.redeemCredit(b.id)
        onDone(r.booking, r.applied)
        return
      }
      if (!method) {
        setBusy(false)
        return
      }
      // "Held balance" on a plain settle deducts the typed figure — the
      // client's credit redeems just that slice, a smaller figure leaving
      // the rest owing on the voucher row alone.
      const isBalSettle = method === 'balance' && !late && extra === 0
      const balDeduct = Math.min(balAmt, spendable)
      // Credit the desk opted in lands first — its voucher row grows the held
      // balance the marker (or a smaller money leg) settles the charge with.
      if (useCredit && Number(credit ?? 0) > 0) {
        const r = await bnb.redeemCredit(b.id, isBalSettle ? { amount: balDeduct } : undefined)
        // A part-settle stands on the voucher row alone — and a settle that
        // spends every shilling held has nothing left for the marker to
        // document; the voucher row is the record either way.
        if (isBalSettle && (balDeduct < due || Number(r.booking.held) <= 0)) {
          onDone(r.booking, r.applied)
          return
        }
      }
      const r = await bnb.payBooking(b.id, split ? {
        payments: [
          { amount: n1, method, reference: ref.trim() || undefined },
          { amount: n2, method: method2 as PaymentMethod, reference: ref2.trim() || undefined },
        ],
        note: note.trim() || undefined,
        paid_at: new Date(shownPaidAt).toISOString(),
        till: till ? Number(till) : undefined,
        extend_nights: extra > 0 ? extra : undefined,
        late_hours: late ? lateHrs : undefined,
        late_charge: late ? Number(shown) : undefined,
      } : {
        amount: marker ? 0 : collectAmt,
        method,
        reference: method === 'cash' || marker ? undefined : ref.trim() || undefined,
        note: note.trim() || undefined,
        paid_at: marker ? undefined : new Date(shownPaidAt).toISOString(),
        till: marker ? undefined : (till ? Number(till) : undefined),
        extend_nights: extra > 0 ? extra : undefined,
        extend_charge: extra > 0 && method === 'balance' ? balAmt : undefined,
        late_hours: late ? lateHrs : undefined,
        late_charge: late ? Number(shown) : undefined,
      })
      // The paid receipts print straight away — the same copies the
      // transactions list can reprint later. A marker prints nothing.
      try {
        const receipts = r.applied.payments?.map((x) => x.receipt) ?? [r.applied.receipt]
        for (const rn of receipts) {
          const p = (r.booking.payments ?? []).find((x) => x.receipt_number === rn)
          if (p && !marker) await printPaymentReceipt(r.booking, receiptPayment(p))
        }
      } catch { /* Printing is best-effort — the payment is already recorded. */ }
      onDone(r.booking, r.applied)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`${late ? 'Late check-out for' : 'Pay or extend the stay for'} ${b.guest_name}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              {late ? <Hourglass className="size-5" /> : <Banknote className="size-5" />}
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>{late ? 'Late check-out' : 'Pay / extend stay'}</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* The stay and where the money stands. */}
          <div className={`grid grid-cols-1 gap-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <p className="flex justify-between"><span className={t.muted}>{b.room_name} · {fmtD(b.start)} → {fmtD(b.end)}</span><span className={t.muted}>{formatMoney(rate)}/night</span></p>
            <p className="flex justify-between"><span className={t.muted}>Billed</span><b>{formatMoney(b.bill)}</b></p>
            <p className="flex justify-between"><span className={t.muted}>Paid so far</span><b>{formatMoney(b.paid)}</b></p>
            <p className="flex justify-between"><span className="font-medium">Balance due</span>
              <b className={balClass(diff)}>{balText(diff)}</b>
            </p>
          </div>

          {late && (
            <section>
              <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Late check-out</legend>
              <div className={`flex flex-wrap items-center gap-3 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                <div className="flex items-center gap-1">
                  <button type="button" aria-label="Fewer hours" disabled={lateHrs <= 1} onClick={() => setLateHrs((n) => Math.max(1, n - 1))}
                    className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Minus className="size-3.5" /></button>
                  <span className="min-w-20 text-center text-sm font-semibold tabular-nums">
                    {lateHrs} {lateHrs === 1 ? 'hour' : 'hours'} late
                  </span>
                  <button type="button" aria-label="More hours" disabled={lateHrs >= 72} onClick={() => setLateHrs((n) => Math.min(72, n + 1))}
                    className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Plus className="size-3.5" /></button>
                </div>
                <span className={t.muted}>
                  Due out {fmtDT(b.end)} · {formatMoney(hourly)}/h · {formatMoney(lateCost)}
                </span>
              </div>
            </section>
          )}

          {!late && b.kind !== 'day_rest' && b.status !== 'credit' && (
            <section>
              <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Extend the stay</legend>
              <div className={`flex flex-wrap items-center gap-3 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                <div className="flex items-center gap-1">
                  <button type="button" aria-label="Fewer nights" disabled={extra <= 0} onClick={() => setExtra((n) => Math.max(0, n - 1))}
                    className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Minus className="size-3.5" /></button>
                  <span className="min-w-20 text-center text-sm font-semibold tabular-nums">
                    {extra ? `${extra} extra ${extra === 1 ? 'night' : 'nights'}` : 'No extension'}
                  </span>
                  <button type="button" aria-label="More nights" disabled={extra >= 365} onClick={() => setExtra((n) => Math.min(365, n + 1))}
                    className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Plus className="size-3.5" /></button>
                </div>
                {extra > 0 && (
                  <span className={t.muted}>
                    New checkout {fmtDT(new Date(newEndMs).toISOString())} · {formatMoney(extCost)}
                  </span>
                )}
              </div>
              {extClash && <p className="mt-1.5 px-1 text-[11px] text-rose-500">{b.room_name} is booked after the current checkout — can't stretch into those nights.</p>}
              {extShort && <p className="mt-1.5 px-1 text-[11px] text-rose-500">That wouldn't reach tonight — add more nights or check the guest out.</p>}
            </section>
          )}

          {(held > 0 || Number(credit ?? 0) > 0) && (
            <section className={`grid grid-cols-1 gap-2 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              {held > 0 && (
                <p className={t.muted}>
                  This booking holds <b className="text-emerald-600 dark:text-emerald-400">{formatMoney(held)}</b>
                  {target > 0 ? ' — it settles the charge first.' : ' — it settles the next charge on this stay.'}
                </p>
              )}
              {Number(credit ?? 0) > 0 && (
                <label className="flex cursor-pointer items-center gap-2.5 font-semibold">
                  <input
                    type="checkbox" checked={useCredit}
                    onChange={(e) => setUseCredit(e.target.checked)}
                    className="size-4 shrink-0 accent-sky-600"
                  />
                  Apply {formatMoney(credit ?? 0)} advance credit on {b.guest_name.split(' ')[0]}'s account
                </label>
              )}
              {spendable > 0 && target > 0 && (
                <p className={t.muted}>
                  {method === 'balance'
                    ? `${formatMoney(Math.min(balAmt, spendable))} comes off the held balance${balLeft > 0 ? ` — ${formatMoney(balLeft)} stays due` : ''}.`
                    : restDue > 0
                    ? `${formatMoney(Math.min(spendable, target))} comes from the balance — collect ${formatMoney(restDue)}.`
                    : 'The balance covers it — settle with "Held balance", nothing to collect.'}
                </p>
              )}
              {redeemOnly && (
                <p className={t.muted}>Nothing to collect — the credit lands on the stay as held balance.</p>
              )}
            </section>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              t={t} label={split ? 'Method 1' : 'Method'} value={method} required
              onChange={(e) => {
                const m = e.target.value as PaymentMethod | ''
                setMethod(m)
                if (m === 'cash' || m === 'later' || m === 'balance') setRef('')
                if (m === 'later' || m === 'balance') {
                  setSplit(false)
                  setMethod2(''); setRef2(''); setLeg2('')
                }
              }}
            >
              <option value="" disabled>Pick a method</option>
              {methods.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
            {split ? (
              <Input
                t={t} label={`${legLabel(method)} amount`} type="number" min={0} step="0.01" required
                value={leg1}
                onChange={(e) => {
                  l1Touched.current = true
                  setLeg1(e.target.value)
                  if (!l2Touched.current) setLeg2(rest(e.target.value))
                }}
              />
            ) : (
              <Input
                t={t} label={late ? 'Late check-out charge' : method === 'balance' ? 'Deduct from balance' : 'Amount received'} type="number" min={0} step="0.01" required
                disabled={method === 'later' && !late}
                value={method === 'balance' && !late ? balShown : method === 'later' && !late ? '0' : shown} onChange={(e) => { setAmount(e.target.value); setDirty(true); l1Touched.current = true }}
              />
            )}
          </div>
          {method !== '' && method !== 'cash' && !marker && (
            <Input
              t={t} label={needsRef(method) ? (split ? 'Reference 1' : 'Reference') : (split ? 'Reference 1 (optional)' : 'Reference (optional)')} required={needsRef(method)}
              value={ref} onChange={(e) => setRef(e.target.value.toUpperCase())}
              placeholder="Transaction / M-Pesa code" autoComplete="off"
            />
          )}
          {method !== '' && !marker && (
            <label className={`flex cursor-pointer items-center gap-2.5 px-3 py-2.5 text-xs font-semibold ${t.radius} ${t.chip}`}>
              <input
                type="checkbox" checked={split}
                onChange={(e) => {
                  const on = e.target.checked
                  setSplit(on)
                  if (on) {
                    // An amount the desk already typed stays manual; leg 2
                    // auto-fills to the rest until it's overridden too.
                    l1Touched.current = dirty
                    l2Touched.current = false
                    setLeg1(shown)
                    setLeg2('0')
                    setMethod2(''); setRef2('')
                  }
                }}
                className="size-4 shrink-0 accent-sky-600"
              />
              Split across two methods — e.g. M-Pesa + cash
            </label>
          )}
          {split && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Select
                  t={t} label="Method 2" value={method2} required
                  onChange={(e) => {
                    const m = e.target.value as PaymentMethod | ''
                    setMethod2(m)
                    if (m === 'cash') setRef2('')
                  }}
                >
                  <option value="" disabled>Pick a method</option>
                  {collectMethods.filter((o) => o.value !== 'later').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
                <Input
                  t={t} label={`${legLabel(method2)} amount`} type="number" min={0} step="0.01" required
                  value={leg2} disabled={method2 === ''}
                  onChange={(e) => {
                    l2Touched.current = true
                    setLeg2(e.target.value)
                    if (!l1Touched.current) setLeg1(rest(e.target.value))
                  }}
                />
              </div>
              {method2 !== '' && method2 !== 'cash' && (
                <Input
                  t={t} label={needsRef(method2) ? 'Reference 2' : 'Reference 2 (optional)'} required={needsRef(method2)}
                  value={ref2} onChange={(e) => setRef2(e.target.value.toUpperCase())}
                  placeholder="Transaction / M-Pesa code" autoComplete="off"
                />
              )}
              {method2 !== '' && splitTotal !== Number(shown || 0) && (
                <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                  {splitTotal < Number(shown || 0)
                    ? `${formatMoney(splitTotal)} collected now — ${formatMoney(Number(shown || 0) - splitTotal)} stays on the bill.`
                    : `${formatMoney(splitTotal)} collected — ${formatMoney(splitTotal - Number(shown || 0))} over the amount due, held as advance.`}
                </p>
              )}
            </>
          )}
          <Input
            t={t} label="Time paid" type="datetime-local" disabled={marker}
            value={shownPaidAt} onChange={(e) => setPaidAt(e.target.value)}
          />
          {tillNeeded && (
            <TillPick
              t={t} open={open ?? null} sessions={tillPicks.sessions}
              value={till ?? ''} onChange={setTill} required={!open} dayIso={shownPaidAt}
            />
          )}
          <Input
            t={t} label="Note (optional)"
            value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. paid through a relative" autoComplete="off" maxLength={200}
          />

          {tillBlock && !marker && <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>{tillBlock}</p>}
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} busy={busy} disabled={!ok} onClick={() => void confirm()}>
            {redeemOnly ? <Ticket className="size-4" /> : late ? <Hourglass className="size-4" /> : extra > 0 ? <CalendarPlus className="size-4" /> : <Banknote className="size-4" />} {redeemOnly ? 'Apply credit' : extra > 0 ? 'Extend stay' : method === 'later' ? 'Mark pay later' : method === 'balance' ? 'Settle from balance' : late ? 'Bill late check-out' : 'Record payment'}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Correct a recorded payment — amount, channel, reference or the time it was
 *  paid. The `reason` is required and lands on the correction's audit row, so
 *  the money ledger never changes without a note. Markers and house credit
 *  don't come through here — only desk money gets an edit button. */
/** Sell an extra package on a live stay — pick from the branch catalogue, say
 *  who it's for, and collect the price on the spot (or leave it on the bill).
 *  Collecting needs the counter till open and, for a receptionist, their own
 *  session — same rule as a top-up. */
function AddPackage({ t, b, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  onClose: () => void
  onDone: (next: Booking, applied: AddPackageResult['applied']) => void
}) {
  const tills = useApi(bnb.currentTill)
  const catalogue = useApi(bnb.packages)
  const [pkg, setPkg] = useState<ExtraPackage | null>(null)
  const [qty, setQty] = useState(1)
  const [guest, setGuest] = useState(0)
  const [payNow, setPayNow] = useState(true)
  const [method, setMethod] = useState<PaymentMethod | ''>('')
  const [ref, setRef] = useState('')
  /** The slice of the sale "Held balance" covers — auto-fills the total;
   *  typed lower it trims the credit slice (the booking's held always soaks). */
  const [balAmt, setBalAmt] = useState('')
  /** Spend the client's house-held advance credit on the sale — the vouchers
   *  redeem onto the bill first, then the held balance settles what's covered. */
  const [useCredit, setUseCredit] = useState(true)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  /** Collect channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker; a stale pick clears so nothing
   *  disabled is submitted. */
  const profile = useBranchProfile().data
  const collectMethods = useMemo(() => enabledMethods(profile, COLLECT_METHODS), [profile])

  /** The client's outstanding house-held credit — offered to settle the sale. */
  const creditQ = useApi(() => bnb.clientCredit(clientKey(b)), [b.id])
  const creditTotal = Number(creditQ.data?.total ?? 0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const open = tills.data
  const tillBlock = !tills.resolved ? ''
    : !open ? 'The till is closed — open it on the Counter page before collecting money.' : ''

  const sellable = (catalogue.data ?? []).filter((p) => p.status === 'active')
  const party = [b.guest_name, ...(b.companions ?? []).map((c) => c.name)]
  const lineTotal = pkg ? Number(pkg.amount) * qty : 0
  const needsRef = methodNeedsRef
  // Money already held on the booking — an overpayment the sale spends first.
  // The client's advance credit joins it when the desk opts it in.
  const held = Math.max(0, Number(b.held))
  const spendable = held + (useCredit ? creditTotal : 0)
  /** What a money channel still has to collect after the held money soaks the sale. */
  const collectAmt = Math.max(0, lineTotal - spendable)
  // "Held balance" settles the sale without collecting — offered whenever
  // there's balance to spend; a shortfall just stays due on the bill.
  const balOk = lineTotal > 0 && spendable > 0
  // The deduction auto-fills the sale total, editable down to what the
  // booking's own held money would soak anyway — only the credit slice trims.
  const balFloor = Math.min(held, lineTotal)
  const balDeduct = balAmt === '' ? Math.min(lineTotal, spendable)
    : Math.min(Math.max(Number(balAmt) || 0, balFloor), Math.min(lineTotal, spendable))
  const balRedeem = Math.min(Math.max(balDeduct - held, 0), creditTotal)
  const methods = useMemo(
    () => (balOk ? [...collectMethods, { value: 'balance' as PaymentMethod, label: `Held balance (${formatMoney(spendable)})` }] : collectMethods),
    [collectMethods, balOk, spendable],
  )
  useEffect(() => {
    if (method && !methods.some((m) => m.value === method)) setMethod('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methods])
  // "Pay later" collects nothing — the package just stays on the bill; the
  // 'balance' marker settles it from the advance the booking already holds.
  const ok = !!pkg && (!payNow || (!!method && (method === 'later' || (method === 'balance' ? balDeduct > 0 : ((!needsRef(method) || !!ref.trim()) && !tillBlock)))))

  async function confirm() {
    if (!pkg || !ok) return
    setBusy(true)
    setErr('')
    try {
      if (payNow && method === 'balance') {
        // The typed deduction — the credit slice redeems capped at it, while
        // the booking's own held money always soaks its share of the sale.
        if (useCredit && creditTotal > 0 && balRedeem > 0) {
          await bnb.redeemCredit(b.id, { amount: balRedeem })
        }
        const r = await bnb.addPackage(b.id, { package: pkg.id, guest, quantity: qty })
        // The marker documents a settle the balance still stands behind —
        // a part-cover or an exact one leaves nothing held, so the voucher
        // row (or the soak itself) is the record.
        if (held + balRedeem > lineTotal) {
          const p = await bnb.payBooking(b.id, { amount: 0, method: 'balance' })
          onDone(p.booking, r.applied)
          return
        }
        onDone(r.booking, r.applied)
        return
      }
      // Credit the desk opted in lands first — its voucher row grows the held
      // balance the sale settles from. A money method collects just
      // the shortfall after the held money soaks its share.
      if (payNow && useCredit && creditTotal > 0) {
        await bnb.redeemCredit(b.id)
      }
      if (payNow && method && method !== 'later' && collectAmt > 0 && collectAmt < lineTotal) {
        // Partial cover — the package goes on the bill and the money leg
        // collects only what the held balance didn't.
        const r = await bnb.addPackage(b.id, { package: pkg.id, guest, quantity: qty })
        const p = await bnb.payBooking(b.id, {
          amount: collectAmt, method, reference: method === 'cash' ? undefined : ref.trim() || undefined,
        })
        try {
          const pay = (p.booking.payments ?? []).find((x) => x.receipt_number === p.applied.receipt)
          if (pay) await printPaymentReceipt(p.booking, receiptPayment(pay))
        } catch { /* Printing is best-effort — the sale is already recorded. */ }
        onDone(p.booking, r.applied)
        return
      }
      const r = await bnb.addPackage(b.id, {
        package: pkg.id,
        guest,
        quantity: qty,
        method: payNow && method !== 'later' ? (method as PaymentMethod) : undefined,
        reference: payNow && method !== 'cash' && method !== 'later' ? ref.trim() || undefined : undefined,
      })
      // Money collected on the spot gets its receipt printed, like a top-up.
      try {
        const p = (r.booking.payments ?? []).find((x) => x.receipt_number === r.applied.receipt)
        if (p) await printPaymentReceipt(r.booking, receiptPayment(p))
      } catch { /* Printing is best-effort — the sale is already recorded. */ }
      onDone(r.booking, r.applied)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Add a package for ${b.guest_name}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <PackagePlus className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Add package</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* The stay the package lands on. */}
          <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <span className="font-semibold">{b.room_name}</span>
            <span className={t.muted}>{fmtD(b.start)} → {fmtD(b.end)}</span>
            <span className={t.muted}>{stayLength(b)}</span>
          </div>

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Package</legend>
            {catalogue.loading && !catalogue.data ? (
              <Loading t={t} rows={2} />
            ) : !sellable.length ? (
              <Empty t={t} icon={Package} title="No packages on sale" text="The branch catalogue is empty — the manager registers packages under Extra packages." />
            ) : (
              <div className="grid grid-cols-1 max-h-56 gap-2 overflow-y-auto pr-1 sm:grid-cols-2" role="radiogroup" aria-label="Package">
                {sellable.map((p) => {
                  const sel = pkg?.id === p.id
                  return (
                    <button
                      key={p.id} type="button" role="radio" aria-checked={sel}
                      onClick={() => setPkg(p)}
                      className={`flex items-center gap-3 p-2.5 text-left transition ${t.radius} ${
                        sel ? t.navActive : `${t.chip} ${t.cardHover}`
                      }`}
                    >
                      <span className={`grid size-11 shrink-0 place-items-center overflow-hidden ${t.radius} ${sel ? 'bg-white/15' : t.iconBox}`}>
                        {p.image ? <img src={p.image} alt="" loading="lazy" className="size-full object-cover" /> : <Package className="size-5" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{p.name}</span>
                        <span className={`block truncate text-[11px] ${sel ? 'opacity-75' : t.muted}`}>
                          {p.category_label} · {formatMoney(p.amount)}
                        </span>
                      </span>
                      {sel && <Check className="size-4 shrink-0" />}
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          {pkg && (
            <section>
              <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Quantity</legend>
              <div className={`flex flex-wrap items-center gap-3 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
                <div className="flex items-center gap-1">
                  <button type="button" aria-label="Fewer" disabled={qty <= 1} onClick={() => setQty((n) => Math.max(1, n - 1))}
                    className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Minus className="size-3.5" /></button>
                  <span className="min-w-16 text-center text-sm font-semibold tabular-nums">×{qty}</span>
                  <button type="button" aria-label="More" disabled={qty >= 50} onClick={() => setQty((n) => Math.min(50, n + 1))}
                    className={`grid size-7 place-items-center disabled:opacity-40 ${t.radius} ${t.iconButton}`}><Plus className="size-3.5" /></button>
                </div>
                <span className={t.muted}>{formatMoney(pkg.amount)} each — total {formatMoney(lineTotal)}</span>
              </div>
            </section>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {party.length > 1 && (
              <Select t={t} label="For" value={guest} onChange={(e) => setGuest(Number(e.target.value))}>
                {party.map((name, i) => <option key={i} value={i}>{name}{i === 0 ? ' — main guest' : ''}</option>)}
              </Select>
            )}
            <label className={`flex cursor-pointer items-center gap-2.5 px-3 py-2.5 text-xs font-semibold ${t.radius} ${t.chip} ${party.length > 1 ? '' : 'sm:col-span-2'}`}>
              <input type="checkbox" checked={payNow} onChange={(e) => setPayNow(e.target.checked)} className="size-4 shrink-0 accent-sky-600" />
              Collect {pkg ? formatMoney(lineTotal) : 'payment'} now
              {!payNow && <span className={`font-normal ${t.muted}`}>— stays on the bill</span>}
            </label>
          </div>

          {payNow && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Select
                t={t} label="Method" value={method} required
                onChange={(e) => {
                  const m = e.target.value as PaymentMethod | ''
                  setMethod(m)
                  if (m === 'cash' || m === 'later' || m === 'balance') setRef('')
                  if (m === 'balance') setBalAmt('')
                }}
              >
                <option value="" disabled>Pick a method</option>
                {methods.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
              {method === 'balance' && (
                <Input
                  t={t} label="Deduct from balance" type="number" min={0} step="0.01" required
                  value={balAmt === '' ? String(Math.min(lineTotal, spendable)) : balAmt}
                  onChange={(e) => setBalAmt(e.target.value)}
                />
              )}
              {method !== '' && method !== 'cash' && method !== 'later' && method !== 'balance' && (
                <Input
                  t={t} label={needsRef(method) ? 'Reference' : 'Reference (optional)'} required={needsRef(method)}
                  value={ref} onChange={(e) => setRef(e.target.value)}
                  placeholder="Transaction / M-Pesa code" autoComplete="off"
                />
              )}
            </div>
          )}

          {payNow && creditTotal > 0 && (
            <label className={`flex cursor-pointer items-center gap-2.5 px-3 py-2.5 text-xs font-semibold ${t.radius} ${t.chip}`}>
              <input type="checkbox" checked={useCredit} onChange={(e) => setUseCredit(e.target.checked)} className="size-4 shrink-0 accent-violet-600" />
              <span className={t.muted}>
                <Ticket className="mr-1 inline size-3.5" /> {formatMoney(creditTotal)} advance credit on their account —
                settles onto this bill as a voucher payment, no money moves.
              </span>
            </label>
          )}
          {payNow && method !== 'later' && method !== 'balance' && useCredit && collectAmt > 0 && collectAmt < lineTotal && (
            <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              {formatMoney(lineTotal - collectAmt)} held money covers part — {formatMoney(collectAmt)} collects now{method ? ` via ${methods.find((m) => m.value === method)?.label ?? method}` : ''}.
            </p>
          )}

          {payNow && method !== 'later' && method !== 'balance' && tillBlock && <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>{tillBlock}</p>}
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} busy={busy} disabled={!ok} onClick={() => void confirm()}>
            <PackagePlus className="size-4" /> {payNow && pkg && method === 'balance' ? `Add — ${formatMoney(balDeduct)} from balance` : payNow && pkg && method !== 'later' ? `Add & collect ${formatMoney(collectAmt > 0 && collectAmt < lineTotal ? collectAmt : lineTotal)}` : 'Add to bill'}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Re-price a booking — the pen beside a Billed figure opens this. The typed
 *  total rewrites the room's agreed rate (nightly for a stay, the flat house
 *  charge for a day rest); extras already on the bill stay on top. Landing the
 *  total on the room's listed price clears the override instead of pinning it. */
function EditBill({ t, b, rooms, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  rooms: Room[]
  onClose: () => void
  onDone: (next: Booking) => void
}) {
  const dayRest = b.kind === 'day_rest'
  const days = dayRest ? 1 : b.nights
  const room = rooms.find((r) => r.id === b.room)
  const listed = room ? Number(dayRest ? (room.day_rest_price ?? room.price) : room.price) : null
  // The bill is rooms + extras — extras are extra packages (snapshot when sold)
  // plus any companion rooms. When the main room's effective rate is known the
  // extras are exact; without it the packages sum is the floor.
  const effRate = b.rate != null ? Number(b.rate) : listed
  const extras = effRate != null
    ? Number(b.bill) - effRate * days
    : (b.packages ?? []).reduce((n, p) => n + Number(p.amount), 0)
  const [total, setTotal] = useState(String(Number(b.bill)))
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const target = total.trim() === '' ? NaN : Number(total)
  // The rate the total implies — the server keeps two decimals on the rate, so
  // odd totals can land the bill a cent off what was typed; the preview says so.
  const rawRate = (target - extras) / days
  const rate = Number.isFinite(rawRate) ? Math.round(rawRate * 100) / 100 : NaN
  const valid = Number.isFinite(target) && target >= 0 && rawRate >= 0
  const nextBill = valid ? rate * days + extras : NaN
  const ok = valid && Math.abs(nextBill - Number(b.bill)) > 0.005

  async function confirm() {
    if (!ok) return
    setBusy(true)
    setErr('')
    try {
      const next = await bnb.updateBooking(b.id, { rate: listed != null && rate === listed ? null : rate })
      onDone(next)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Edit the billing price for ${b.guest_name}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-md flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Pencil className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Edit billing</h3>
              <p className={`text-xs ${t.muted}`}>{b.guest_name} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* The stay and where the money stands. */}
          <div className={`grid grid-cols-1 gap-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <p className="flex justify-between"><span className={t.muted}>{b.room_name} · {fmtD(b.start)} → {fmtD(b.end)}</span><span className={t.muted}>{stayLength(b)}</span></p>
            <p className="flex justify-between"><span className={t.muted}>Billed now</span><b>{formatMoney(b.bill)}</b></p>
            <p className="flex justify-between"><span className={t.muted}>Paid so far</span><b>{formatMoney(b.paid)}</b></p>
          </div>

          <Input
            t={t} label="New billing total" type="number" min={0} step="0.01" required
            value={total} onChange={(e) => { setTotal(e.target.value); setErr('') }}
          />

          {valid ? (
            <div className={`grid grid-cols-1 gap-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
              <p className="flex justify-between">
                <span className={t.muted}>
                  {dayRest ? `House charge ${formatMoney(rate)}` : `${days} ${days === 1 ? 'night' : 'nights'} × ${formatMoney(rate)}`}
                  {extras > 0 ? ` + extras ${formatMoney(extras)}` : ''}
                </span>
                <b>{formatMoney(nextBill)}</b>
              </p>
              {listed != null && rate !== listed && (
                <p className={t.muted}>{b.room_name} lists at {formatMoney(listed)}{dayRest ? '' : ' / night'} — a total of {formatMoney(listed * days + extras)} reverts to it.</p>
              )}
            </div>
          ) : (
            <p className={`px-3 py-2.5 text-xs text-rose-500 ${t.radius} ${t.chip}`}>
              {Number.isFinite(target) && target < extras
                ? `The bill can't go below the extras already on it (${formatMoney(extras)}).`
                : 'Enter the new billing total.'}
            </p>
          )}
          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} busy={busy} disabled={!ok} onClick={() => void confirm()}>
            <Check className="size-4" /> Save billing
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}
