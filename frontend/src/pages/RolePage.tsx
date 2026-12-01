import { motion } from 'framer-motion'
import { ArrowUpRight, BadgeCheck, BedDouble, BedSingle, Bookmark, Briefcase, Building2, CalendarCheck, Columns2, Construction, Contact, Crown, DoorOpen, Gem, Hash, History, Hourglass, LayoutGrid, List, Lock, Mail, MapPin, Minus, MoveHorizontal, Phone, Search, Sofa, Sparkles, Ticket, TrendingDown, TrendingUp, Users, UsersRound, Wallet, Wrench, type LucideIcon } from 'lucide-react'
import { lazy, Suspense, useMemo, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { Empty, Loading } from '../components/hr/ui'
import { Avatar } from '../components/workspace/Avatar'
import { WorkspaceLayout } from '../components/workspace/WorkspaceLayout'
import { useAuth } from '../context/AuthContext'
import type { Employee } from '../lib/api'
import { clientPath, isBranchRole, rolePath } from '../lib/roles'
import { greetingFor, useNow } from '../lib/time'
import { NOTIFICATIONS_ITEM, PROFILE_ITEM, THEMES, WORKSPACES, type NavItem, type Workspace, type WorkspaceTheme } from '../lib/workspaces'
import { BNB_PAGE_SLUGS, bnb, clientKey, type Booking, type Room, type RoomType } from '../lib/bnb'
import { formatMoney, HR_PAGE_SLUGS, useApi } from '../lib/hr'
import type { RegisterMode } from './ReservationsPage'

// Each workspace page is its own chunk — the first paint only downloads the
// layout plus the page being opened, not every page in the app.
const AccountsPage = lazy(() => import('./AccountsPage'))
const BranchSettingsPage = lazy(() => import('./BranchSettingsPage'))
const BranchTillPage = lazy(() => import('./BranchTillPage'))
const BranchSetupPage = lazy(() => import('./BranchSetupPage'))
const CheckInPage = lazy(() => import('./CheckInPage'))
const ClientsPage = lazy(() => import('./ClientsPage'))
const ExtraPackagesPage = lazy(() => import('./ExtraPackagesPage'))
const GuestsInHousePage = lazy(() => import('./GuestsInHousePage'))
const KioskItemsPage = lazy(() => import('./KioskItemsPage'))
const KioskReportsPage = lazy(() => import('./KioskReportsPage'))
const AllTransactionsPage = lazy(() => import('./GuestsInHousePage').then((m) => ({ default: m.AllTransactionsPage })))
const CheckOutsPage = lazy(() => import('./GuestsInHousePage').then((m) => ({ default: m.CheckOutsPage })))
const NotificationsPage = lazy(() => import('./NotificationsPage'))
const ReferralsPage = lazy(() => import('./ReferralsPage'))
const ReservationsPage = lazy(() => import('./ReservationsPage'))
const DayRestPage = lazy(() => import('./ReservationsPage').then((m) => ({ default: m.DayRestPage })))
const RegisterClientPage = lazy(() => import('./ReservationsPage').then((m) => ({ default: m.RegisterClientPage })))
const ReportsPage = lazy(() => import('./ReportsPage'))
const RoomAvailabilityPage = lazy(() => import('./RoomAvailabilityPage'))
const RoomManagementPage = lazy(() => import('./RoomManagementPage'))
const StaffAccountsPage = lazy(() => import('./StaffAccountsPage'))
const TeamShiftsPage = lazy(() => import('./TeamShiftsPage'))
const TicketsPage = lazy(() => import('./TicketsPage'))
const AssistantWidget = lazy(() => import('./reception/AssistantWidget'))
const ChatApp = lazy(() => import('./reception/AssistantWidget').then((m) => ({ default: m.BotPanel })))
const BnbPage = lazy(() => import('./bnb').then((m) => ({ default: m.BnbPage })))
const HrPage = lazy(() => import('./hr').then((m) => ({ default: m.HrPage })))
/** Register-client sidebar children → the form mode they open with. */
const REGISTER_MODES: Record<string, RegisterMode> = { '': 'reserve', 'check-in': 'stay', 'day-rest': 'dayrest' }

/** Where the register form returns to after a booking, per mode. */
const REGISTER_DONE: Record<RegisterMode, [dest: string, label: string]> = {
  reserve: ['guests-in-house', 'Back to guests in house'],
  stay: ['guests-in-house/in-house', 'Back to guests in house'],
  dayrest: ['guests-in-house', 'Back to guests in house'],
}

/** The room-management section embedded in the admin console — a synthetic
 *  nav item gives it a heading; it manages rooms across every branch. */
const ADMIN_ROOMS_ITEM: NavItem = {
  slug: 'room-management',
  label: 'Room management',
  icon: BedDouble,
  description: 'Every room across all branches — register, edit, suspend or remove them.',
}

/** Old report URLs under /accounts → the matching section in the new Reports module. */
const MOVED_REPORTS: Record<string, string> = {
  report: 'cash',
  'room-report': 'rooms',
  'client-report': 'clients',
  'referral-report': 'referrals',
  'package-report': 'packages',
}

/** A client portal's own sections — the sidebar swaps its nav links for these
 *  anchors while a portal is open (ids match the sections in ClientsPage). */
const CLIENT_PORTAL_LINKS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: 'cp-current', label: 'Current package', icon: BedDouble },
  { id: 'cp-profile', label: 'Profile', icon: Contact },
  { id: 'cp-vouchers', label: 'Vouchers', icon: Ticket },
  { id: 'cp-transactions', label: 'Transactions', icon: Wallet },
  { id: 'cp-history', label: 'Stay history', icon: History },
]

function Overview({ workspace, user, basePath }: { workspace: Workspace; user: Employee; basePath: string }) {
  const t = workspace.theme
  const now = useNow(60_000)
  const modules = workspace.nav.slice(1)
  const recep = user.role === 'branch_receptionist'
  return (
    <div className="space-y-6">
      {recep ? (
        <>
          <section className={`relative overflow-hidden p-5 sm:p-7 ${t.radius} ${t.card}`}>
            <div className={`pointer-events-none absolute -right-20 -top-24 size-72 rounded-full blur-2xl ${t.glowA}`} />
            <h2 className={`relative text-2xl sm:text-3xl ${t.heading}`}>
              {greetingFor(now)}, <span className={t.accentText}>{user.first_name}</span>
            </h2>
            <p className={`relative mt-1 text-sm ${t.muted}`}>Tap a room to open the guest staying in it.</p>
          </section>
          <FrontDeskRooms t={t} me={user} basePath={basePath} />
        </>
      ) : (
        <section className={`relative overflow-hidden p-5 sm:p-7 ${t.radius} ${t.card}`}>
          <div className={`pointer-events-none absolute -right-20 -top-24 size-72 rounded-full blur-2xl ${t.glowA}`} />
          {/* Phones keep only the essentials — a one-line greeting. Full details show from sm up. */}
          <div className="relative hidden flex-col gap-6 sm:flex xl:flex-row xl:items-center">
            <div className="flex min-w-0 flex-1 flex-col gap-5 sm:flex-row sm:items-center">
              <Avatar user={user} className={`size-20 sm:size-24 ${t.radius}`} ring={t.ring} />
              <div className="min-w-0 flex-1">
                <p className={`text-sm ${t.muted}`}>{workspace.nav[0].description}</p>
                <h2 className={`mt-1 text-2xl sm:text-3xl lg:text-4xl ${t.heading}`}>
                  {greetingFor(now)}, <span className={t.accentText}>{user.first_name}</span>
                </h2>
                <div className="mt-4 flex flex-wrap gap-2 text-xs">
                  <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 ${t.badge}`}>
                    <BadgeCheck className="size-3.5" /> {user.role_label}
                  </span>
                  <span className={`inline-flex max-w-full items-center gap-1.5 truncate rounded-full px-3 py-1 ${t.chip}`}>
                    <Mail className="size-3.5 shrink-0" /> <span className="truncate">{user.email}</span>
                  </span>
                  <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 ${t.chip}`}>
                    <Phone className="size-3.5" /> {user.phone}
                  </span>
                </div>
              </div>
            </div>
            {isBranchRole(user.role) && user.branch_detail && <BranchSummary t={t} user={user} />}
          </div>
          <h2 className={`relative text-xl sm:hidden ${t.heading}`}>
            {greetingFor(now)}, <span className={t.accentText}>{user.first_name}</span>
          </h2>
        </section>
      )}

      {isBranchRole(user.role) && !user.branch_detail && <NoBranchNotice t={t} />}

      {user.role === 'branch_manager' && (
        <ClientTrends t={t} basePath={basePath} links={['guest-history', 'branch-bookings', 'branch-bookings']} />
      )}

      {!recep && <section>
        <h3 className={`mb-3 text-base ${t.heading}`}>Your tools</h3>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {modules.map((item, i) => (
            <motion.div
              key={item.slug}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 + i * 0.05, duration: 0.4 }}
            >
              <Link
                to={`${basePath}/${item.slug}`}
                className={`group flex h-full flex-col gap-4 p-5 transition-all duration-300 ${t.radius} ${t.card} ${t.cardHover}`}
              >
                <div className="flex items-start justify-between">
                  <span className={`grid size-11 place-items-center ${t.radius} ${t.iconBox}`}>
                    <item.icon className="size-5" />
                  </span>
                  <ArrowUpRight className={`size-4 transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 ${t.muted}`} />
                </div>
                <div>
                  <p className={`text-base ${t.heading}`}>{item.label}</p>
                  <p className={`mt-1 text-sm ${t.muted}`}>{item.description}</p>
                </div>
              </Link>
            </motion.div>
          ))}
        </div>
      </section>}
    </div>
  )
}

const TREND_DAYS = 14
const DAY_MS = 86_400_000

/** Live bookings plus the last fortnight — one request shared by every
 *  front-desk widget via the API's in-flight dedupe. */
function recentBookings() {
  const from = new Date()
  from.setHours(0, 0, 0, 0)
  from.setDate(from.getDate() - (TREND_DAYS - 1))
  return bnb.bookings({ end_from: from.toISOString() })
}

interface TrendPoint {
  label: string
  value: number
}

interface TrendSeries {
  inHouse: TrendPoint[]
  dayRest: TrendPoint[]
  reservations: TrendPoint[]
}

/** Daily counts over the last two weeks, one series per client category:
 *  in-house guests (stays covering each day), day-rest sessions, and reservations made. */
function buildTrends(bookings: Booking[]): TrendSeries {
  const startOfToday = new Date()
  startOfToday.setHours(0, 0, 0, 0)
  const live = bookings.filter((b) => b.status !== 'cancelled')
  const days: { label: string; t0: number; t1: number }[] = []
  for (let i = TREND_DAYS - 1; i >= 0; i--) {
    const t0 = startOfToday.getTime() - i * DAY_MS
    days.push({ t0, t1: t0 + DAY_MS, label: new Date(t0).toLocaleDateString([], { day: 'numeric', month: 'short' }) })
  }
  const within = (iso: string, t0: number, t1: number) => {
    const t = new Date(iso).getTime()
    return t >= t0 && t < t1
  }
  return {
    inHouse: days.map(({ label, t0, t1 }) => ({
      label,
      value: live.filter(
        (b) => b.kind !== 'day_rest' && b.status !== 'reserved' && new Date(b.start).getTime() < t1 && new Date(b.end).getTime() > t0,
      ).length,
    })),
    dayRest: days.map(({ label, t0, t1 }) => ({
      label,
      value: live.filter((b) => b.kind === 'day_rest' && within(b.start, t0, t1)).length,
    })),
    reservations: days.map(({ label, t0, t1 }) => ({
      label,
      value: live.filter((b) => b.kind === 'reservation' && within(b.created_at, t0, t1)).length,
    })),
  }
}

/** Change chip comparing this week's total against the previous week. */
function DeltaBadge({ diff }: { diff: number }) {
  if (!diff)
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-500/12 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
        <Minus className="size-3" /> level
      </span>
    )
  const up = diff > 0
  const Icon = up ? TrendingUp : TrendingDown
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
        up ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300' : 'bg-rose-500/12 text-rose-600 dark:text-rose-300'
      }`}
    >
      <Icon className="size-3" /> {up ? '+' : ''}
      {diff} vs prior week
    </span>
  )
}

/** Smoothed SVG area chart for one trend series, with hover dots per day. */
function TrendChart({ points, stroke, id }: { points: TrendPoint[]; stroke: string; id: string }) {
  const max = Math.max(1, ...points.map((p) => p.value))
  const n = points.length
  const px = (i: number) => 2 + (i / (n - 1)) * 96
  const py = (v: number) => 92 - (v / max) * 82
  const pts = points.map((p, i) => [px(i), py(p.value)] as const)
  let line = `M${pts[0][0]},${pts[0][1]}`
  for (let i = 1; i < n; i++) {
    const [x0, y0] = pts[i - 1]
    const [x1, y1] = pts[i]
    const mx = ((x0 + x1) / 2).toFixed(2)
    line += ` C${mx},${y0} ${mx},${y1} ${x1},${y1}`
  }
  const area = `${line} L${pts[n - 1][0]},100 L${pts[0][0]},100 Z`
  return (
    <div className="relative h-24">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity={0.3} />
            <stop offset="100%" stopColor={stroke} stopOpacity={0} />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#${id})`} />
        <path d={line} fill="none" stroke={stroke} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {points.map((p, i) => (
        <span
          key={i}
          title={`${p.label}: ${p.value}`}
          className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{ left: `${px(i)}%`, top: `${py(p.value)}%`, backgroundColor: stroke }}
        />
      ))}
    </div>
  )
}

/** Front-desk client trends — a chart card per client category for the last two weeks.
 *  `links` are the section slugs each card opens — in-house, day rest, reservations. */
function ClientTrends({ t, basePath, links = ['guests-in-house/in-house', 'guests-in-house/day-rest', 'guests-in-house/reservations'] }: { t: WorkspaceTheme; basePath: string; links?: [string, string, string] }) {
  const bookings = useApi(recentBookings)
  const series = useMemo(() => buildTrends(bookings.data ?? []), [bookings.data])

  const cards: { label: string; hint: string; icon: LucideIcon; to: string; points: TrendPoint[]; stroke: string; look: string }[] = [
    {
      label: 'Guests in house',
      hint: 'stays covering each day',
      icon: Users,
      to: `${basePath}/${links[0]}`,
      points: series.inHouse,
      stroke: '#0ea5e9',
      look: 'bg-sky-500/12 text-sky-600 dark:text-sky-300',
    },
    {
      label: 'Day rest',
      hint: 'sessions each day',
      icon: Hourglass,
      to: `${basePath}/${links[1]}`,
      points: series.dayRest,
      stroke: '#8b5cf6',
      look: 'bg-violet-500/12 text-violet-600 dark:text-violet-300',
    },
    {
      label: 'Reservations',
      hint: 'booked each day',
      icon: CalendarCheck,
      to: `${basePath}/${links[2]}`,
      points: series.reservations,
      stroke: '#f59e0b',
      look: 'bg-amber-500/12 text-amber-600 dark:text-amber-300',
    },
  ]

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className={`text-base ${t.heading}`}>Client trends</h3>
          <p className={`mt-0.5 text-xs ${t.muted}`}>Daily client activity over the last {TREND_DAYS} days.</p>
        </div>
        {!bookings.data && <span className={`text-xs ${t.muted}`}>{bookings.error || 'Loading…'}</span>}
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((card, i) => {
          const total = card.points.reduce((n, p) => n + p.value, 0)
          const diff = card.points.slice(7).reduce((n, p) => n + p.value, 0) - card.points.slice(0, 7).reduce((n, p) => n + p.value, 0)
          return (
            <motion.div key={card.label} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 + i * 0.05, duration: 0.4 }}>
              <Link
                to={card.to}
                className={`group flex h-full flex-col gap-4 p-5 transition-all duration-300 ${t.radius} ${t.card} ${t.cardHover}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${card.look}`}>
                      <card.icon className="size-4.5" />
                    </span>
                    <div className="min-w-0">
                      <p className={`truncate text-sm ${t.heading}`}>{card.label}</p>
                      <p className={`truncate text-[11px] ${t.muted}`}>{card.hint}</p>
                    </div>
                  </div>
                  <DeltaBadge diff={diff} />
                </div>
                <div className="flex items-end justify-between gap-2">
                  <p className={`text-3xl leading-none ${t.heading}`}>{bookings.data ? total : '—'}</p>
                  <p className={`text-[11px] ${t.muted}`}>last {TREND_DAYS} days</p>
                </div>
                <TrendChart points={card.points} stroke={card.stroke} id={`trend-fill-${i}`} />
                <div className={`flex justify-between text-[10px] ${t.muted}`}>
                  <span>{card.points[0]?.label}</span>
                  <span>{card.points[Math.floor(TREND_DAYS / 2)]?.label}</span>
                  <span>Today</span>
                </div>
              </Link>
            </motion.div>
          )
        })}
      </div>
    </section>
  )
}

type RoomState = 'occupied' | 'reserved' | 'free' | 'unavailable'

/** Tile order — the desk's live work (guests in, then arrivals) sits on top. */
const ROOM_STATE_ORDER: Record<RoomState, number> = { occupied: 0, reserved: 1, free: 2, unavailable: 3 }

/** Each room type gets its own tint and icon so the grid reads at a glance. */
const ROOM_TYPE_LOOKS: Record<RoomType, { wash: string; chip: string; icon: LucideIcon }> = {
  single:    { wash: 'from-sky-500/15',     chip: 'bg-sky-500/12 text-sky-600 dark:text-sky-300',             icon: BedSingle },
  double:    { wash: 'from-indigo-500/15',  chip: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300',    icon: BedDouble },
  twin:      { wash: 'from-cyan-500/15',    chip: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-300',          icon: Columns2 },
  queen:     { wash: 'from-violet-500/15',  chip: 'bg-violet-500/12 text-violet-600 dark:text-violet-300',    icon: Gem },
  king:      { wash: 'from-amber-500/15',   chip: 'bg-amber-500/12 text-amber-600 dark:text-amber-300',       icon: Crown },
  deluxe:    { wash: 'from-emerald-500/15', chip: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300', icon: Sparkles },
  executive: { wash: 'from-rose-500/15',    chip: 'bg-rose-500/12 text-rose-600 dark:text-rose-300',          icon: Briefcase },
  suite:     { wash: 'from-fuchsia-500/15', chip: 'bg-fuchsia-500/12 text-fuchsia-600 dark:text-fuchsia-300', icon: Sofa },
  family:    { wash: 'from-teal-500/15',    chip: 'bg-teal-500/12 text-teal-600 dark:text-teal-300',          icon: UsersRound },
}

/** Occupation status — a colour, icon and live pulsing dot per state. */
const ROOM_STATE_LOOKS: Record<RoomState, { label: string; icon: LucideIcon; dot: string; chip: string }> = {
  occupied:    { label: 'Occupied',    icon: Lock,       dot: 'bg-rose-500',    chip: 'bg-rose-500/15 text-rose-700 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300' },
  reserved:    { label: 'Reserved',    icon: Bookmark,   dot: 'bg-amber-500',   chip: 'bg-amber-500/15 text-amber-700 ring-1 ring-inset ring-amber-500/30 dark:text-amber-300' },
  free:        { label: 'Free',        icon: DoorOpen,   dot: 'bg-emerald-500', chip: 'bg-emerald-500/15 text-emerald-700 ring-1 ring-inset ring-emerald-500/30 dark:text-emerald-300' },
  unavailable: { label: 'Unavailable', icon: Wrench,     dot: 'bg-rose-500',    chip: 'bg-rose-500/15 text-rose-700 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300' },
}

/** Checkout moment on an occupied tile — compact date and time. */
const outAt = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** The board's layouts — a card grid, a compact list, or a horizontal scroll
 *  strip. The receptionist's pick is remembered between visits. */
type RoomView = 'card' | 'list' | 'scroll'

const ROOM_VIEWS: { id: RoomView; label: string; icon: LucideIcon }[] = [
  { id: 'card', label: 'Cards', icon: LayoutGrid },
  { id: 'list', label: 'List', icon: List },
  { id: 'scroll', label: 'Scroll', icon: MoveHorizontal },
]

const ROOM_VIEW_KEY = 'frontdesk-room-view'

/** Sections on the board follow this type order — singles first, family last. */
const ROOM_TYPE_ORDER: RoomType[] = ['single', 'double', 'twin', 'queen', 'king', 'deluxe', 'executive', 'suite', 'family']

/** The receptionist's landing — every room as a live tile. The tile's tint is
 *  the room type; the pulsing chip is who's in it right now. Occupied and
 *  reserved rooms open that guest's client portal, the rest open the
 *  availability board. Shares the fortnight bookings fetch — no extra request. */
function FrontDeskRooms({ t, me, basePath }: { t: WorkspaceTheme; me: Employee; basePath: string }) {
  const rooms = useApi(bnb.rooms)
  const bookings = useApi(recentBookings)
  const [q, setQ] = useState('')
  const [view, setView] = useState<RoomView>(() => {
    const v = localStorage.getItem(ROOM_VIEW_KEY)
    return v === 'list' || v === 'scroll' ? v : 'card'
  })

  const rows = useMemo(() => {
    const live = (bookings.data ?? []).filter((b) => b.status === 'occupied' || b.status === 'reserved')
    const occupied = new Map(live.filter((b) => b.status === 'occupied').map((b) => [b.room, b]))
    const reserved = new Map<number, Booking>()
    for (const b of live.filter((x) => x.status === 'reserved').sort((a, c) => a.start.localeCompare(c.start)))
      if (b.room != null && !reserved.has(b.room)) reserved.set(b.room, b)
    return (rooms.data ?? [])
      .map((room) => {
        const occ = occupied.get(room.id)
        const next = reserved.get(room.id)
        const state: RoomState = occ ? 'occupied' : room.status !== 'active' ? 'unavailable' : next ? 'reserved' : 'free'
        return { room, occ, next, state }
      })
      .sort((a, b) => ROOM_STATE_ORDER[a.state] - ROOM_STATE_ORDER[b.state] || a.room.name.localeCompare(b.room.name))
  }, [rooms.data, bookings.data])

  const query = q.trim().toLowerCase()
  const list = query
    ? rows.filter(({ room, occ, next, state }) =>
        [
          room.name,
          room.type_label,
          state === 'unavailable' ? room.status_label : ROOM_STATE_LOOKS[state].label,
          occ?.guest_name,
          next?.guest_name,
        ].some((v) => v?.toLowerCase().includes(query)),
      )
    : rows

  /** One section per room type, in the fixed type order — each keeps the
   *  live-state-first order inside it. */
  const groups = ROOM_TYPE_ORDER
    .map((type) => ({
      type,
      look: ROOM_TYPE_LOOKS[type],
      label: list.find((r) => r.room.room_type === type)?.room.type_label ?? type,
      rows: list.filter((r) => r.room.room_type === type),
    }))
    .filter((g) => g.rows.length)

  const pickView = (v: RoomView) => {
    setView(v)
    localStorage.setItem(ROOM_VIEW_KEY, v)
  }

  const loading = (rooms.loading || bookings.loading) && !rooms.data
  const error = rooms.error || bookings.error

  return (
    <section>
      <div className="mb-3 flex items-end justify-between gap-2">
        <h3 className={`text-base ${t.heading}`}>Rooms</h3>
        <span className={`text-xs ${t.muted}`}>
          {loading ? 'Loading…' : error || (query ? `${list.length} of ${rows.length} rooms` : `${rows.length} rooms`)}
        </span>
      </div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative sm:max-w-xs sm:flex-1">
          <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search room, type or guest"
            className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
          />
        </div>
        <div className={`inline-flex w-fit items-center gap-0.5 p-0.5 ${t.radius} ${t.chip}`} role="group" aria-label="Room view">
          {ROOM_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => pickView(v.id)}
              aria-pressed={view === v.id}
              title={`${v.label} view`}
              className={`inline-flex h-8 items-center gap-1.5 px-3 text-xs font-semibold transition ${t.radius} ${view === v.id ? t.navActive : ''}`}
            >
              <v.icon className="size-3.5" />
              <span className="hidden sm:inline">{v.label}</span>
            </button>
          ))}
        </div>
      </div>
      {loading ? (
        <Loading t={t} rows={2} />
      ) : error ? (
        <p className={`py-6 text-center text-xs ${t.muted}`}>{error}</p>
      ) : !list.length ? (
        <Empty
          t={t}
          icon={BedDouble}
          title={rows.length ? 'No rooms match your search' : 'No rooms yet'}
          text={rows.length ? 'Try a different search.' : 'The branch manager can register rooms from Room management.'}
        />
      ) : (
        groups.map((g) => (
          <div key={g.type} className="mb-6 last:mb-0">
            <div className="mb-2 flex items-center gap-2">
              <span className={`grid size-6 place-items-center rounded-md ${g.look.chip}`}>
                <g.look.icon className="size-3.5" />
              </span>
              <h4 className={`text-sm ${t.heading}`}>{g.label} rooms</h4>
              <span className={`text-[11px] ${t.muted}`}>{g.rows.length}</span>
            </div>
            {view === 'card' ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {g.rows.map((row, i) => (
                  <RoomTile key={row.room.id} t={t} me={me} basePath={basePath} i={i} {...row} />
                ))}
              </div>
            ) : view === 'list' ? (
              <ul className="grid gap-2">
                {g.rows.map((row, i) => (
                  <RoomRow key={row.room.id} t={t} me={me} basePath={basePath} i={i} {...row} />
                ))}
              </ul>
            ) : (
              <div className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-2">
                {g.rows.map((row, i) => (
                  <div key={row.room.id} className="w-52 shrink-0 snap-start sm:w-60">
                    <RoomTile t={t} me={me} basePath={basePath} i={i} {...row} />
                  </div>
                ))}
              </div>
            )}
          </div>
        ))
      )}
    </section>
  )
}

/** One room on the front desk grid — occupied and reserved tiles land on the
 *  guest's client portal; free and out-of-service rooms land on the
 *  availability board. */
function RoomTile({ t, me, basePath, room, occ, next, state, i }: {
  t: WorkspaceTheme
  me: Employee
  basePath: string
  room: Room
  occ?: Booking
  next?: Booking
  state: RoomState
  i: number
}) {
  const look = ROOM_TYPE_LOOKS[room.room_type] ?? ROOM_TYPE_LOOKS.single
  const st = ROOM_STATE_LOOKS[state]
  const guest = occ ?? next
  /** Free rooms jump straight into check-in with the room pre-picked —
   *  carried as router state, still changeable in the form's room picker. */
  const to = guest
    ? `${clientPath(me.role)}/${encodeURIComponent(clientKey(guest))}`
    : state === 'free'
      ? `${basePath}/register-client/check-in`
      : `${basePath}/room-availability`
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3), duration: 0.35 }}>
      <Link
        to={to}
        state={state === 'free' ? { room: room.id } : undefined}
        className={`group flex h-full flex-col gap-3 bg-gradient-to-br p-4 transition ${t.radius} ${t.card} ${t.cardHover} ${look.wash} to-transparent`}
      >
        <div className="flex items-start justify-between gap-2">
          <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${look.chip}`}>
            <look.icon className="size-5" />
          </span>
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] font-semibold ${st.chip}`}>
            <span className="relative flex size-1.5">
              <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${st.dot}`} />
              <span className={`relative inline-flex size-1.5 rounded-full ${st.dot}`} />
            </span>
            <st.icon className="size-3" />
            {state === 'unavailable' ? room.status_label : st.label}
          </span>
        </div>
        <div className="min-w-0">
          <p className={`truncate text-lg sm:text-xl ${t.heading}`}>{room.name}</p>
          <p className={`truncate text-xs sm:text-sm ${t.muted}`}>{room.type_label}</p>
        </div>
        <p className={`mt-auto flex items-center gap-1.5 truncate text-xs ${guest ? '' : t.muted}`}>
          {occ ? <><Lock className="size-3 shrink-0 text-rose-500" />{occ.guest_name} · out {outAt(occ.end)}</>
            : next ? <><Bookmark className="size-3 shrink-0 text-amber-500" />{next.guest_name}</>
            : room.status !== 'active' ? <><Wrench className="size-3 shrink-0" />{room.status_reason || room.status_label}</>
            : 'Ready for the next guest'}
        </p>
        {guest && <RoomBalance b={guest} />}
      </Link>
    </motion.div>
  )
}

/** What the room's guest still owes — 'Settled' once the bill is fully paid. */
function RoomBalance({ b }: { b: Booking }) {
  const owing = Math.max(0, Number(b.balance))
  return owing > 0 ? (
    <span className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-600 dark:text-amber-300">
      <Wallet className="size-3 shrink-0" />Bal {formatMoney(owing)}
    </span>
  ) : (
    <span className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
      <BadgeCheck className="size-3 shrink-0" />Settled
    </span>
  )
}

/** One room in list view — the same live state as a tile, packed into a row
 *  so more rooms fit on screen. */
function RoomRow({ t, me, basePath, room, occ, next, state, i }: {
  t: WorkspaceTheme
  me: Employee
  basePath: string
  room: Room
  occ?: Booking
  next?: Booking
  state: RoomState
  i: number
}) {
  const look = ROOM_TYPE_LOOKS[room.room_type] ?? ROOM_TYPE_LOOKS.single
  const st = ROOM_STATE_LOOKS[state]
  const guest = occ ?? next
  const to = guest
    ? `${clientPath(me.role)}/${encodeURIComponent(clientKey(guest))}`
    : state === 'free'
      ? `${basePath}/register-client/check-in`
      : `${basePath}/room-availability`
  return (
    <motion.li initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3), duration: 0.3 }}>
      <Link
        to={to}
        state={state === 'free' ? { room: room.id } : undefined}
        className={`group flex items-center gap-3 bg-gradient-to-r p-3 transition ${t.radius} ${t.card} ${t.cardHover} ${look.wash} to-transparent`}
      >
        <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${look.chip}`}>
          <look.icon className="size-5" />
        </span>
        <div className="min-w-0 sm:w-40 sm:shrink-0">
          <p className={`truncate text-sm ${t.heading}`}>{room.name}</p>
          <p className={`truncate text-[11px] ${t.muted}`}>{room.type_label}</p>
        </div>
        <p className={`hidden min-w-0 flex-1 items-center gap-1.5 truncate text-xs sm:flex ${guest ? '' : t.muted}`}>
          {occ ? <><Lock className="size-3 shrink-0 text-rose-500" />{occ.guest_name} · out {outAt(occ.end)}</>
            : next ? <><Bookmark className="size-3 shrink-0 text-amber-500" />{next.guest_name}</>
            : room.status !== 'active' ? <><Wrench className="size-3 shrink-0" />{room.status_reason || room.status_label}</>
            : 'Ready for the next guest'}
        </p>
        {guest && <RoomBalance b={guest} />}
        <span className={`ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-[10px] font-semibold sm:ml-0 ${st.chip}`}>
          <span className="relative flex size-1.5">
            <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${st.dot}`} />
            <span className={`relative inline-flex size-1.5 rounded-full ${st.dot}`} />
          </span>
          <st.icon className="size-3" />
          {state === 'unavailable' ? room.status_label : st.label}
        </span>
      </Link>
    </motion.li>
  )
}

/** Compact branch details on the right of the workspace hero — the BnB branch they were allocated to. */
function BranchSummary({ t, user }: { t: WorkspaceTheme; user: Employee }) {
  const b = user.branch_detail
  if (!b) return null
  return (
    <div className={`flex shrink-0 items-center gap-4 border-t pt-5 xl:w-80 xl:border-l xl:border-t-0 xl:pl-6 xl:pt-0 ${t.sidebarDivider}`}>
      <span className={`relative grid size-14 shrink-0 place-items-center overflow-hidden ring-2 ${t.radius} ${t.ring} ${t.iconBox}`}>
        {b.photo ? <img src={b.photo} alt={b.name} className="size-full object-cover" /> : <Building2 className="size-7" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className={`text-[11px] font-medium uppercase tracking-wider ${t.muted}`}>Your branch</p>
        <h3 className={`mt-0.5 truncate text-lg ${t.heading}`}>{b.name}</h3>
        <p className={`mt-0.5 flex items-center gap-1.5 text-xs ${t.muted}`}>
          <MapPin className="size-3.5 shrink-0" /> <span className="truncate">{b.location}</span>
        </p>
        <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px]">
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 ${t.badge}`}>
            <Hash className="size-3" /> {b.code}
          </span>
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 ${t.chip}`}>
            <Phone className="size-3" /> {b.phone}
          </span>
          <span className={`inline-flex max-w-full items-center gap-1 truncate rounded-full px-2.5 py-0.5 ${t.chip}`}>
            <Mail className="size-3 shrink-0" /> <span className="truncate">{b.email}</span>
          </span>
        </div>
      </div>
    </div>
  )
}

/** Shown on a branch worker's landing page when they haven't been allocated a BnB branch yet. */
function NoBranchNotice({ t }: { t: WorkspaceTheme }) {
  return (
    <section className={`flex flex-col items-center gap-3 p-6 text-center ${t.radius} ${t.card}`}>
      <span className={`grid size-12 place-items-center ${t.radius} ${t.iconBox}`}>
        <Building2 className="size-6" />
      </span>
      <p className={`text-base ${t.heading}`}>No branch allocated yet</p>
      <p className={`max-w-md text-sm ${t.muted}`}>
        Your account is active, but you haven't been assigned to a BnB branch. Your manager or IT support can allocate you from HR → Branch allocation.
      </p>
    </section>
  )
}

function ModuleOverview({ workspace, module, basePath }: { workspace: Workspace; module: NavItem; basePath: string }) {
  const t = workspace.theme
  const pages = (module.children ?? []).slice(1)
  return (
    <div className="space-y-6">
      <section className={`relative overflow-hidden p-5 sm:p-7 ${t.radius} ${t.card}`}>
        <div className={`pointer-events-none absolute -right-20 -top-24 size-72 rounded-full blur-2xl ${t.glowA}`} />
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center">
          <span className={`grid size-16 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
            <module.icon className="size-7" />
          </span>
          <div className="min-w-0">
            <h2 className={`text-2xl sm:text-3xl ${t.heading}`}>{module.label}</h2>
            <p className={`mt-1 hidden text-sm sm:block ${t.muted}`}>{module.children?.[0]?.description ?? module.description}</p>
          </div>
        </div>
      </section>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {pages.map((item, i) => (
          <motion.div key={item.slug} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 + i * 0.05, duration: 0.4 }}>
            <Link
              to={`${basePath}/${module.slug}/${item.slug}`}
              className={`group flex h-full flex-col gap-4 p-5 transition-all duration-300 ${t.radius} ${t.card} ${t.cardHover}`}
            >
              <div className="flex items-start justify-between">
                <span className={`grid size-11 place-items-center ${t.radius} ${t.iconBox}`}>
                  <item.icon className="size-5" />
                </span>
                <ArrowUpRight className={`size-4 transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 ${t.muted}`} />
              </div>
              <div>
                <p className={`text-base ${t.heading}`}>{item.label}</p>
                <p className={`mt-1 text-sm ${t.muted}`}>{item.description}</p>
              </div>
            </Link>
          </motion.div>
        ))}
      </div>
    </div>
  )
}

function Section({ workspace, item }: { workspace: Workspace; item: NavItem }) {
  const t = workspace.theme
  return (
    <section className={`flex min-h-[50vh] flex-col items-center justify-center gap-4 p-8 text-center ${t.radius} ${t.card}`}>
      <span className={`grid size-16 place-items-center ${t.radius} ${t.iconBox}`}>
        <item.icon className="size-7" />
      </span>
      <h2 className={`text-2xl ${t.heading}`}>{item.label}</h2>
      <p className={`max-w-md text-sm ${t.muted}`}>{item.description}</p>
      <span className={`mt-2 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs ${t.badge}`}>
        <Construction className="size-3.5" /> Being built
      </span>
    </section>
  )
}

export default function RolePage() {
  const { user, logout } = useAuth()
  const { '*': sectionSlug = '' } = useParams()
  const nav = useNavigate()
  if (!user) return null
  const configured = WORKSPACES[user.role]
  /** A branch may pick a different theme per role (Branch settings → Company theme). */
  const workspace =
    user.branch_detail?.theme && THEMES[user.branch_detail.theme]
      ? { ...configured, theme: THEMES[user.branch_detail.theme] }
      : configured
  const basePath = rolePath(user.role)
  const [section, subSlug = ''] = sectionSlug.split('/')
  const top =
    section === PROFILE_ITEM.slug
      ? PROFILE_ITEM
      : section === NOTIFICATIONS_ITEM.slug
        ? NOTIFICATIONS_ITEM
        : [...workspace.nav, ...(workspace.accountNav ?? [])].find((n) => n.slug === section) ?? workspace.nav[0]
  const module = top.children?.length ? top : undefined
  const active = module ? module.children!.find((c) => c.slug === subSlug) ?? module.children![0] : top
  /** A client portal (…/clients/<key>, …/guest-history/<key>) is a destination
   *  of its own — the sidebar shows the portal's section anchors. Client keys
   *  are the only sub-slugs carrying a prefix (id:, ph:, em:, nm:). */
  const portal =
    !!module &&
    (module.slug === 'clients' || module.slug === 'guest-history') &&
    /^[a-z]+:/.test(subSlug)
  /** Account pages (profile, settings, notifications) sit outside the workspace nav — swap the sidebar links. */
  const account = !module && (top === PROFILE_ITEM || top === NOTIFICATIONS_ITEM || (workspace.accountNav ?? []).includes(top))
  /** Receptionist and manager sections are modules whose sidebar shows links unique to that page. */
  const recep = user.role === 'branch_receptionist' ? module : undefined
  const mgr = user.role === 'branch_manager' ? module : undefined
  const registerMode = REGISTER_MODES[active.slug] ?? 'reserve'

  let content
  if (module?.slug === 'hr' && HR_PAGE_SLUGS.includes(active.slug))
    content = <HrPage key={active.slug} item={active} t={workspace.theme} me={user} base={`${basePath}/hr`} />
  else if (module?.slug === 'bnb' && BNB_PAGE_SLUGS.includes(active.slug))
    content = <BnbPage key={active.slug} item={active} t={workspace.theme} me={user} base={`${basePath}/bnb`} />
  else if (module?.slug === 'check-in') content = <CheckInPage item={active} t={workspace.theme} />
  /** The chat app — the same WhatsApp-style front desk as the floating
   *  widget, rendered full-page. The dashboard's chat link redirects here. */
  else if (user.role === 'branch_receptionist' && active.slug === 'chat')
    content = (
      <div className="-mx-4 flex h-[calc(100dvh-17rem)] min-h-[24rem] flex-col overflow-hidden shadow-xl ring-black/10 dark:ring-white/10 sm:mx-0 sm:h-[calc(100dvh-16rem)] sm:rounded-2xl sm:ring-1 md:h-[calc(100dvh-11rem)] md:min-h-[28rem]">
        <ChatApp me={user} t={workspace.theme} full onClose={() => nav(basePath)} />
      </div>
    )
  else if (recep?.slug === 'register-client') {
    const [dest, doneLabel] = REGISTER_DONE[registerMode]
    content = <RegisterClientPage key={active.slug} item={active} t={workspace.theme} me={user} mode={registerMode} back={`${basePath}/${dest}`} again={`${basePath}/register-client/check-in`} doneLabel={doneLabel} />
  } else if (recep?.slug === 'guests-in-house')
    content =
      active.slug === 'reservations' ? (
        <ReservationsPage item={active} t={workspace.theme} me={user} />
      ) : active.slug === 'day-rest' ? (
        <DayRestPage item={active} t={workspace.theme} me={user} />
      ) : active.slug === 'check-out' ? (
        <CheckOutsPage item={active} t={workspace.theme} me={user} />
      ) : active.slug === 'in-house' ? (
        <GuestsInHousePage item={active} t={workspace.theme} me={user} />
      ) : (
        <AllTransactionsPage item={active} t={workspace.theme} me={user} />
      )
  else if (recep?.slug === 'clients') content = <ClientsPage item={active} t={workspace.theme} me={user} base={`${basePath}/clients`} />
  else if (recep?.slug === 'referrals' || mgr?.slug === 'referrals') content = <ReferralsPage item={active} t={workspace.theme} me={user} />
  else if (mgr?.slug === 'guest-history') content = <ClientsPage item={active} t={workspace.theme} me={user} base={`${basePath}/guest-history`} />
  else if (recep?.slug === 'tickets' || mgr?.slug === 'tickets')
    content = <TicketsPage item={active} t={workspace.theme} me={user} view={active.slug === 'register' ? 'register' : 'list'} />
  else if (recep?.slug === 'room-availability') content = <RoomAvailabilityPage item={active} t={workspace.theme} me={user} />
  /** Receptionists don't clock in — the till page is their shift start/end. */
  else if (recep?.slug === 'till') content = <AccountsPage item={{ ...active, slug: 'counter' }} t={workspace.theme} me={user} />
  else if (recep?.slug === 'accounts' && subSlug in MOVED_REPORTS)
    content = <Navigate to={`${basePath}/reports/${MOVED_REPORTS[subSlug]}`} replace />
  else if (recep?.slug === 'accounts') content = <AccountsPage item={active} t={workspace.theme} me={user} />
  else if (recep?.slug === 'reports') content = <ReportsPage item={active} t={workspace.theme} me={user} />
  /** Company roles get the same reports with a branch picker — all branches or one. */
  else if (module?.slug === 'reports') content = <ReportsPage item={active} t={workspace.theme} me={user} />
  else if (mgr?.slug === 'room-management')
    content = <RoomManagementPage item={active} t={workspace.theme} me={user} view={active.slug === 'register' ? 'register' : 'list'} />
  else if (mgr?.slug === 'extra-packages')
    content = <ExtraPackagesPage item={active} t={workspace.theme} me={user} view={active.slug === 'register' ? 'register' : 'list'} />
  else if (mgr?.slug === 'kiosk')
    content =
      active.slug === 'reports' ? (
        <KioskReportsPage item={active} t={workspace.theme} me={user} />
      ) : (
        <KioskItemsPage item={active} t={workspace.theme} me={user} view={active.slug === 'register' ? 'register' : 'list'} />
      )
  else if (mgr?.slug === 'branch-settings' || (user.role === 'branch_manager' && active.slug === 'branch-settings'))
    content = <BranchSettingsPage item={active} t={workspace.theme} />
  else if (mgr?.slug === 'team-shifts')
    content = (
      <TeamShiftsPage
        item={active}
        t={workspace.theme}
        me={user}
        view={active.slug === 'register' ? 'register' : active.slug === 'tasks' ? 'tasks' : active.slug === 'pending-approval' ? 'pending' : 'list'}
      />
    )
  else if (mgr?.slug === 'branch-till') content = <BranchTillPage item={active} t={workspace.theme} me={user} />
  else if (mgr?.slug === 'branch-bookings')
    content =
      active.slug === 'new' ? (
        <RegisterClientPage item={active} t={workspace.theme} me={user} mode="reserve" back={`${basePath}/branch-bookings`} />
      ) : (
        <ReservationsPage item={active} t={workspace.theme} me={user} />
      )
  else if (user.role === 'admin' && module?.slug === 'staff-accounts')
    content = <StaffAccountsPage item={active} t={workspace.theme} me={user} />
  else if (user.role === 'admin' && module?.slug === 'branch-setup')
    content = <BranchSetupPage item={active} t={workspace.theme} me={user} />
  else if (top === NOTIFICATIONS_ITEM) content = <NotificationsPage item={active} t={workspace.theme} me={user} />
  else if (module)
    content = active.slug
      ? <Section workspace={workspace} item={active} />
      : module.children && module.children.length > 1
        ? <ModuleOverview workspace={workspace} module={module} basePath={basePath} />
        : <Section workspace={workspace} item={module} />
  else content = active.slug ? (
    <Section workspace={workspace} item={active} />
  ) : user.role === 'admin' ? (
    <div className="space-y-6">
      <Overview workspace={workspace} user={user} basePath={basePath} />
      <RoomManagementPage item={ADMIN_ROOMS_ITEM} t={workspace.theme} me={user} />
    </div>
  ) : (
    <Overview workspace={workspace} user={user} basePath={basePath} />
  )

  return (
    <WorkspaceLayout
      workspace={workspace} user={user} basePath={basePath}
      active={active} module={module} account={account}
      /** The main nav lives on the dashboard and module links on the module's
       *  landing page — inside a sub-page the sidebar shows only a back link.
       *  A client portal swaps in its own section anchors; reports keeps its
       *  link list visible on sub-pages — it's a switcher, not a
       *  single-purpose sub-page. Guest history's stay-type links are the
       *  same. */
      anchors={portal ? CLIENT_PORTAL_LINKS : undefined}
      hideLinks={
        !!module && !!subSlug &&
        (portal ||
          (module.slug === 'guest-history'
            ? !module.children!.some((c) => c.slug === subSlug)
            : module.slug !== 'reports'))
      }
      onLogout={logout}
    >
      <Suspense fallback={<div className="grid min-h-[40vh] place-items-center"><Loading t={workspace.theme} /></div>}>
        {content}
      </Suspense>
      {/* The WhatsApp-style front desk floats over the workspace as a chatbot —
          the launcher sits bottom-right on every receptionist page. */}
      {user.role === 'branch_receptionist' && (
        <Suspense fallback={null}>
          <AssistantWidget me={user} t={workspace.theme} />
        </Suspense>
      )}
    </WorkspaceLayout>
  )
}
