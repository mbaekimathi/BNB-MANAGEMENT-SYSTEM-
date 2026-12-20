import { AnimatePresence, motion } from 'framer-motion'
import { ArrowUpRight, BadgeCheck, BedDouble, BedSingle, Bookmark, Briefcase, Building2, Calculator, CalendarDays, Columns2, ConciergeBell, Construction, Contact, Crown, DoorClosed, DoorOpen, Gem, Hash, History, Hourglass, Layers, LayoutGrid, List, ListOrdered, Lock, LogOut, Mail, MapPin, MoveHorizontal, NotepadText, Phone, Presentation, Search, Sofa, Sparkles, Star, Sunrise, Ticket, Timer, Users, UsersRound, Wallet, Wrench, X, type LucideIcon } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { Empty, ErrorNote, Loading, Pill, Select, type Tone } from '../components/hr/ui'
import { Avatar } from '../components/workspace/Avatar'
import { WorkspaceLayout, type SidebarAnchor } from '../components/workspace/WorkspaceLayout'
import { useAuth } from '../context/AuthContext'
import type { Employee } from '../lib/api'
import { clientPath, homePath, isBranchRole, isDeskAccount } from '../lib/roles'
import { dayBound, elapsed, fmtT, greetingFor, useNow, usePoll } from '../lib/time'
import { NOTIFICATIONS_ITEM, PROFILE_ITEM, RECEPTIONIST_PORTAL_NAV, THEMES, WORKSPACES, type NavItem, type Workspace, type WorkspaceTheme } from '../lib/workspaces'
import { BNB_PAGE_SLUGS, bnb, bookingHasNotes, clientKey, TILL_CHANGED, useBranchProfile, type Booking, type BookingStatus, type Branch, type Room, type RoomType, type TillSession } from '../lib/bnb'
import { formatMoney, HR_PAGE_SLUGS, useApi } from '../lib/hr'
import type { RegisterMode } from './ReservationsPage'
import { CloseTillDialog, OpenTillDialog } from './accounts/Counter'

// Each workspace page is its own chunk — the first paint only downloads the
// layout plus the page being opened, not every page in the app.
const AccountsPage = lazy(() => import('./AccountsPage'))
const BranchSettingsPage = lazy(() => import('./BranchSettingsPage'))
const BranchTillPage = lazy(() => import('./BranchTillPage'))
const BranchSetupPage = lazy(() => import('./BranchSetupPage'))
const BranchTransactionsPage = lazy(() => import('./BranchTransactionsPage'))
const CheckInPage = lazy(() => import('./CheckInPage'))
const ClientsPage = lazy(() => import('./ClientsPage'))
const DataResetPage = lazy(() => import('./DataResetPage'))
const ExtraPackagesPage = lazy(() => import('./ExtraPackagesPage'))
const GuestsInHousePage = lazy(() => import('./GuestsInHousePage'))
const KioskItemsPage = lazy(() => import('./KioskItemsPage'))
const KioskReportsPage = lazy(() => import('./KioskReportsPage'))
const KioskSellPage = lazy(() => import('./KioskSellPage'))
const AllTransactionsPage = lazy(() => import('./GuestsInHousePage').then((m) => ({ default: m.AllTransactionsPage })))
const CheckOutsPage = lazy(() => import('./GuestsInHousePage').then((m) => ({ default: m.CheckOutsPage })))
const ProceedPage = lazy(() => import('./GuestsInHousePage').then((m) => ({ default: m.ProceedPage })))
const NotificationsPage = lazy(() => import('./NotificationsPage'))
const ReferralsPage = lazy(() => import('./ReferralsPage'))
const ReservationsPage = lazy(() => import('./ReservationsPage'))
const DayRestPage = lazy(() => import('./ReservationsPage').then((m) => ({ default: m.DayRestPage })))
const RegisterClientPage = lazy(() => import('./ReservationsPage').then((m) => ({ default: m.RegisterClientPage })))
const ReportsPage = lazy(() => import('./ReportsPage'))
const RoomActivitiesPage = lazy(() => import('./RoomActivitiesPage'))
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

/** Where the register form returns to after a booking, per mode — an empty
 *  dest lands on the role's dashboard (basePath itself). */
const REGISTER_DONE: Record<RegisterMode, [dest: string, label: string]> = {
  reserve: ['guests-in-house', 'Back to guests in house'],
  stay: ['', 'Back to dashboard'],
  dayrest: ['guests-in-house', 'Back to guests in house'],
}

/** The clock in/out block embedded at the top of the manager's combined till page. */
const TILL_CLOCK_ITEM: NavItem = {
  slug: 'check-in', label: 'Clock in / out', icon: ConciergeBell,
  description: 'Clock in, track your working time and clock out.',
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
const CLIENT_PORTAL_LINKS: SidebarAnchor[] = [
  { id: 'cp-current', label: 'Current package', icon: BedDouble },
  { id: 'cp-profile', label: 'Profile', icon: Contact },
  { id: 'cp-vouchers', label: 'Vouchers', icon: Ticket },
  { id: 'cp-transactions', label: 'Transactions', icon: Wallet },
  { id: 'cp-history', label: 'Stay history', icon: History },
]

/** The guests-in-house action boards — check the departing out, roll the
 *  staying-on to the next day. Their sidebar keeps links between the three
 *  boards (in-house, check-out, proceed) instead of the module's nav. */
const GUEST_BOARD_LINKS = (base: string): SidebarAnchor[] => [
  { id: 'in-house', label: 'In house', icon: Users, to: `${base}/guests-in-house/in-house` },
  { id: 'check-out', label: 'Check out clients', icon: LogOut, to: `${base}/guests-in-house/check-out` },
  { id: 'proceed', label: 'Proceed to next day', icon: CalendarDays, to: `${base}/guests-in-house/proceed` },
]

function Overview({ workspace, user, basePath }: { workspace: Workspace; user: Employee; basePath: string }) {
  const t = workspace.theme
  const now = useNow(60_000)
  const modules = workspace.nav.slice(1)
  /** The shared desk account, branch managers and the admin land on the live
   *  front-desk board — a greeting plus every room as a live tile. Other
   *  roles get the profile hero and a grid of their workspace's tools — a
   *  personal receptionist's portal included. */
  const desk =
    isDeskAccount(user) || user.role === 'branch_manager' || user.role === 'admin'
  /** Company roles see every branch's rooms — the board gets an all/per-branch
   *  filter; '' means all branches. */
  const companyWide = !isBranchRole(user.role)
  const branches = useApi(
    () => (desk && companyWide ? bnb.branches() : Promise.resolve(null)),
    [desk, companyWide],
  )
  const [branch, setBranch] = useState('')
  const branchId = branch ? Number(branch) : undefined
  return (
    <div className="space-y-6">
      {desk ? (
        <>
          <section className={`relative overflow-hidden p-4 sm:p-7 ${t.radius} ${t.card}`}>
            <div className={`pointer-events-none absolute -right-20 -top-24 size-72 rounded-full blur-2xl ${t.glowA}`} />
            <MoodFloaters />
            <div className="relative flex flex-col gap-4 sm:gap-6 lg:flex-row lg:items-center">
              <div className="min-w-0 flex-1">
                <h2 className={`text-xl sm:text-3xl ${t.heading}`}>
                  {greetingFor(now)}, <span className={t.accentText}>{user.first_name}</span>
                  <WavingHand />
                </h2>
                <p className={`mt-1 text-xs sm:text-sm ${t.muted}`}>Tap a room to open the guest staying in it.</p>
                <DeskRoomStats t={t} branch={branchId} />
              </div>
              <DaySessionClock t={t} me={user} basePath={basePath} />
            </div>
          </section>
          <FrontDeskRooms
            t={t}
            me={user}
            basePath={basePath}
            branches={companyWide ? (branches.data ?? []) : undefined}
            branch={branch}
            onBranch={setBranch}
          />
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

      {!desk && <section>
        <h3 className={`mb-3 text-sm sm:text-base ${t.heading}`}>Your tools</h3>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2.5 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3">
          {modules.map((item, i) => (
            <motion.div
              key={item.slug}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 + i * 0.05, duration: 0.4 }}
            >
              <Link
                to={`${basePath}/${item.slug}`}
                className={`group flex h-full flex-col gap-2.5 p-3.5 transition-all duration-300 sm:gap-4 sm:p-5 ${t.radius} ${t.card} ${t.cardHover}`}
              >
                <div className="flex items-start justify-between">
                  <span className={`grid size-9 place-items-center sm:size-11 ${t.radius} ${t.iconBox}`}>
                    <item.icon className="size-4 sm:size-5" />
                  </span>
                  <ArrowUpRight className={`size-4 transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 ${t.muted}`} />
                </div>
                <div>
                  <p className={`text-sm sm:text-base ${t.heading}`}>{item.label}</p>
                  <p className={`mt-1 text-xs sm:text-sm ${t.muted}`}>{item.description}</p>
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

/** Live bookings plus the last fortnight — one request shared by every
 *  front-desk widget via the API's in-flight dedupe. */
function recentBookings() {
  const from = new Date()
  from.setHours(0, 0, 0, 0)
  from.setDate(from.getDate() - (TREND_DAYS - 1))
  return bnb.bookings({ end_from: from.toISOString() })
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
  conference_hall: { wash: 'from-orange-500/15', chip: 'bg-orange-500/12 text-orange-600 dark:text-orange-300', icon: Presentation },
}

/** Occupation status — a colour, icon and live pulsing dot per state. The
 *  wash and ring tint the whole tile so the state reads from across the
 *  room, not just from the little chip. */
const ROOM_STATE_LOOKS: Record<RoomState, { label: string; icon: LucideIcon; dot: string; chip: string; wash: string; edge: string }> = {
  occupied:    { label: 'Occupied',    icon: Lock,       dot: 'bg-rose-500',    chip: 'bg-rose-500/15 text-rose-700 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300',       wash: 'from-rose-500/25 via-rose-500/10',     edge: 'ring-1 ring-inset ring-rose-500/40' },
  reserved:    { label: 'Reserved',    icon: Bookmark,   dot: 'bg-amber-500',   chip: 'bg-amber-500/15 text-amber-700 ring-1 ring-inset ring-amber-500/30 dark:text-amber-300',   wash: 'from-amber-500/25 via-amber-500/10',   edge: 'ring-1 ring-inset ring-amber-500/40' },
  free:        { label: 'Free',        icon: DoorOpen,   dot: 'bg-emerald-500', chip: 'bg-emerald-500/15 text-emerald-700 ring-1 ring-inset ring-emerald-500/30 dark:text-emerald-300', wash: 'from-emerald-500/20 via-emerald-500/[0.07]', edge: 'ring-1 ring-inset ring-emerald-500/40' },
  unavailable: { label: 'Unavailable', icon: Wrench,     dot: 'bg-rose-500',    chip: 'bg-rose-500/15 text-rose-700 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300',       wash: 'from-rose-500/25 via-rose-500/10',     edge: 'ring-1 ring-inset ring-rose-500/40' },
}

/** A day-rest stay is occupied too, but it reads as its own colour — a
 *  violet wash and hourglass so a same-day guest never blends into the
 *  overnight stays. */
const DAY_REST_LOOK = {
  label: 'Day rest',
  icon: Hourglass,
  dot: 'bg-violet-500',
  chip: 'bg-violet-500/15 text-violet-700 ring-1 ring-inset ring-violet-500/30 dark:text-violet-300',
  wash: 'from-violet-500/25 via-violet-500/10',
  edge: 'ring-1 ring-inset ring-violet-500/40',
}

/** Occupied cards retint by the guest's bill — amber while a balance is still
 *  due, sky once settled — so money owed reads off the wash itself. Settled
 *  is sky rather than emerald so it never blends into the free rooms. */
const BAL_TINT = {
  due: 'from-amber-500/30 via-amber-500/15 ring-2 ring-inset ring-amber-500/50',
  settled: 'from-sky-500/35 via-sky-500/15 ring-2 ring-inset ring-sky-500/60',
}

/** Checkout moment on an occupied tile — compact date and time. */
const outAt = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Stay start day — date only, matching the other Stay columns in the app. */
const fmtD = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' })

/** Time until a booking's end — '2d 4h left', '5h 12m left', '38m left',
 *  'overdue' once the moment has passed. */
const leftUntil = (end: string, now: Date) => {
  const mins = Math.floor((new Date(end).getTime() - now.getTime()) / 60000)
  if (mins <= 0) return 'overdue'
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : `${m}m left`
}

/** Time until a booking's start — 'in 2d 4h', 'in 5h 12m', 'in 38m',
 *  'due now' once the arrival moment has arrived. */
const startsIn = (start: string, now: Date) => {
  const mins = Math.floor((new Date(start).getTime() - now.getTime()) / 60000)
  if (mins <= 0) return 'due now'
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  return d ? `in ${d}d ${h}h` : h ? `in ${h}h ${m}m` : `in ${m}m`
}

/** The board's layouts — a card grid, a compact list, or a horizontal scroll
 *  strip. The receptionist's pick is remembered between visits. */
type RoomView = 'card' | 'list' | 'scroll'

const ROOM_VIEWS: { id: RoomView; label: string; icon: LucideIcon }[] = [
  { id: 'card', label: 'Cards', icon: LayoutGrid },
  { id: 'list', label: 'List', icon: List },
  { id: 'scroll', label: 'Scroll', icon: MoveHorizontal },
]

const ROOM_VIEW_KEY = 'frontdesk-room-view'

/** How the board arranges rooms — one section per room type, or a single
 *  first-to-last run through every room. Also remembered between visits. */
type RoomGrouping = 'type' | 'flat'

const ROOM_GROUPINGS: { id: RoomGrouping; label: string; icon: LucideIcon; title: string }[] = [
  { id: 'type', label: 'By type', icon: Layers, title: 'Group rooms by type' },
  { id: 'flat', label: 'In order', icon: ListOrdered, title: 'Every room in one list, first to last' },
]

const ROOM_GROUPING_KEY = 'frontdesk-room-grouping'

/** Sections on the board follow this type order — singles first, halls last. */
const ROOM_TYPE_ORDER: RoomType[] = ['single', 'double', 'twin', 'queen', 'king', 'deluxe', 'executive', 'suite', 'family', 'conference_hall']

/** Where a guest-free tile lands — the receptionist jumps to check-in or the
 *  availability board; the manager to a new reservation or the room list;
 *  company roles have no desk flows, so their tiles land on the room report. */
const vacantDest = (me: Employee, basePath: string, free: boolean) =>
  me.role === 'branch_manager'
    ? free
      ? `${basePath}/branch-transactions/new`
      : `${basePath}/room-management`
    : me.role === 'branch_receptionist'
      ? free
        ? `${basePath}/register-client/check-in`
        : `${basePath}/room-availability`
      : `${basePath}/reports/rooms`

/** Where a tile with a guest lands — branch staff open the client's portal;
 *  company roles have no portal, so the client summary report stands in. */
const guestDest = (me: Employee, basePath: string, b: Booking) =>
  isBranchRole(me.role)
    ? `${clientPath(me)}/${encodeURIComponent(clientKey(b))}`
    : `${basePath}/reports/clients`

/** The live countdown under a room's status chip — occupied rooms count down
 *  to check-out, reserved rooms to the guest's arrival. Free and out-of-service
 *  rooms have nothing to count, so they render nothing. */
function RoomTimer({ occ, next, now }: { occ?: Booking; next?: Booking; now: Date }) {
  const label = occ ? leftUntil(occ.end, now) : next ? startsIn(next.start, now) : null
  if (!label) return null
  const chip =
    label === 'overdue'
      ? 'bg-rose-500/15 text-rose-700 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300'
      : 'bg-sky-500/15 text-sky-700 ring-1 ring-inset ring-sky-500/30 dark:text-sky-300'
  return (
    <span className={`inline-flex max-w-full items-center gap-1 rounded-md px-1 py-0.5 text-[9px] font-bold leading-tight tabular-nums sm:px-1.5 sm:text-[10px] ${chip}`}>
      <Timer className="size-2.5 shrink-0 sm:size-3" />
      {label}
    </span>
  )
}

/** Live room counts pinned inside the desk's greeting card — free, occupied,
 *  reserved and suspended (out-of-service) rooms. Uses the same live state a
 *  tile gets on the board below, so each number matches what the grid shows.
 *  Shares the rooms + fortnight bookings fetch via in-flight dedupe. */
function DeskRoomStats({ t, branch }: { t: WorkspaceTheme; branch?: number }) {
  const rooms = useApi(bnb.rooms)
  const bookings = useApi(recentBookings)
  const counts = useMemo(() => {
    const live = (bookings.data ?? []).filter((b) => b.status === 'occupied' || b.status === 'reserved')
    const occupied = new Set(live.filter((b) => b.status === 'occupied').map((b) => b.room))
    const reserved = new Set(live.filter((b) => b.status === 'reserved').map((b) => b.room))
    const c: Record<RoomState, number> = { occupied: 0, reserved: 0, free: 0, unavailable: 0 }
    for (const r of rooms.data ?? [])
      if (branch == null || r.branch === branch)
        c[occupied.has(r.id) ? 'occupied' : r.status !== 'active' ? 'unavailable' : reserved.has(r.id) ? 'reserved' : 'free'] += 1
    return c
  }, [rooms.data, bookings.data, branch])
  const ready = !!rooms.data
  const order: RoomState[] = ['free', 'occupied', 'reserved', 'unavailable']
  return (
    <div className="relative mt-4 grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2 sm:mt-5 sm:grid-cols-4 sm:gap-3">
      {order.map((s) => {
        const look = ROOM_STATE_LOOKS[s]
        return (
          <div key={s} className={`flex items-center gap-2 bg-gradient-to-br p-2 sm:gap-3 sm:p-3 ${t.radius} ${look.wash} ${look.edge} to-transparent`}>
            <span className={`grid size-7 shrink-0 place-items-center rounded-lg sm:size-9 ${look.chip}`}>
              <look.icon className="size-3.5 sm:size-4" />
            </span>
            <div className="min-w-0">
              <p className={`text-base leading-tight tabular-nums sm:text-xl ${t.heading}`}>{ready ? counts[s] : '—'}</p>
              <p className={`text-[10px] sm:text-[11px] ${t.muted}`}>{s === 'unavailable' ? 'Suspended' : look.label}</p>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** Slow-drifting emojis behind the desk greeting — each on its own lazy float
 *  cycle, kept faint so they read as ambience, not decoration noise. */
const GREETING_FLOATERS = [
  { e: '✨', left: '4%', top: '14%', size: '1rem', dur: 6.5, delay: 0 },
  { e: '🛎️', left: '44%', top: '6%', size: '1.15rem', dur: 8, delay: 1.1 },
  { e: '☕', left: '82%', top: '72%', size: '1rem', dur: 7.5, delay: 0.6 },
  { e: '💛', left: '62%', top: '84%', size: '0.9rem', dur: 6, delay: 2 },
  { e: '🌿', left: '28%', top: '88%', size: '1rem', dur: 9, delay: 1.6 },
]

function MoodFloaters() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {GREETING_FLOATERS.map((f, i) => (
        <motion.span
          key={i}
          className="absolute opacity-40 dark:opacity-30"
          style={{ left: f.left, top: f.top, fontSize: f.size }}
          animate={{ y: [0, -10, 0], rotate: [-10, 10, -10] }}
          transition={{ duration: f.dur, delay: f.delay, repeat: Infinity, ease: 'easeInOut' }}
        >
          {f.e}
        </motion.span>
      ))}
    </div>
  )
}

/** The wave next to the greeting — loops a friendly hello. */
function WavingHand() {
  return (
    <motion.span
      aria-hidden
      className="ml-2 inline-block"
      style={{ transformOrigin: '70% 70%' }}
      animate={{ rotate: [0, 16, -8, 16, -4, 10, 0] }}
      transition={{ duration: 1.8, repeat: Infinity, repeatDelay: 1.4, ease: 'easeInOut' }}
    >
      👋
    </motion.span>
  )
}

/** The clock's emotion — a gently wobbling face that pops between
 *  expressions as the session's mood changes. */
function MoodFace({ emoji, className = 'text-2xl' }: { emoji: string; className?: string }) {
  return (
    <motion.span
      key={emoji}
      aria-hidden
      className={`inline-block ${className}`}
      initial={{ scale: 0.3, opacity: 0, rotate: -24 }}
      animate={{ scale: 1, opacity: 1, rotate: [0, -12, 12, -6, 0], y: [0, -4, 0] }}
      transition={{
        scale: { type: 'spring', stiffness: 300, damping: 14 },
        opacity: { duration: 0.25 },
        rotate: { duration: 2.8, repeat: Infinity, ease: 'easeInOut' },
        y: { duration: 2.4, repeat: Infinity, ease: 'easeInOut' },
      }}
    >
      {emoji}
    </motion.span>
  )
}

/** How the clock feels about the day — cheerful while it runs, antsy as
 *  closing nears, asleep once the day is done or never started. */
const sessionMood = (open: boolean, leftMs: number | null): { emoji: string; line: string } => {
  if (!open) return { emoji: '😴', line: 'Desk asleep — no day session yet' }
  if (leftMs != null && leftMs <= 0) return { emoji: '🌙', line: 'Past closing — time to wrap up' }
  if (leftMs != null && leftMs <= 3_600_000) return { emoji: '😅', line: 'Closing time is coming up' }
  return { emoji: '😊', line: 'Day session running smoothly' }
}

const CLOCK_TICKS = Array.from({ length: 60 }, (_, i) => i)

/** A live analog face — hour and minute hands plus a ticking second hand,
 *  with the share of the branch day already run as a coloured rim arc. */
function WallClock({ now, progress, tone, className = 'size-36 sm:size-40' }: { now: Date; progress: number | null; tone: string; className?: string }) {
  const C = 2 * Math.PI * 74
  const hrDeg = (now.getHours() % 12) * 30 + now.getMinutes() * 0.5
  const minDeg = now.getMinutes() * 6 + now.getSeconds() * 0.1
  const secDeg = now.getSeconds() * 6
  return (
    <div className={`relative ${className}`}>
      <svg viewBox="0 0 160 160" className="absolute inset-0 size-full -rotate-90" aria-hidden>
        <circle cx="80" cy="80" r="74" fill="none" strokeWidth="5" className="stroke-slate-500/20" />
        {progress != null && (
          <circle
            cx="80" cy="80" r="74" fill="none" strokeWidth="5" strokeLinecap="round"
            className={`transition-[stroke-dashoffset] duration-1000 ease-linear ${tone}`}
            strokeDasharray={C}
            strokeDashoffset={C * (1 - progress)}
          />
        )}
      </svg>
      <div className="absolute inset-[10px] rounded-full bg-white/70 shadow-inner ring-1 ring-slate-900/10 dark:bg-slate-900/60 dark:ring-white/15">
        {CLOCK_TICKS.map((i) => (
          <span key={i} className="absolute inset-0" style={{ transform: `rotate(${i * 6}deg)` }}>
            <span className={`absolute left-1/2 top-[3%] -translate-x-1/2 rounded-full ${i % 5 === 0 ? 'h-[8%] w-[2px] bg-slate-500/70 dark:bg-slate-300/60' : 'h-[4%] w-px bg-slate-400/40 dark:bg-slate-500/40'}`} />
          </span>
        ))}
        <span className="absolute inset-0" style={{ transform: `rotate(${hrDeg}deg)` }}>
          <span className="absolute bottom-1/2 left-1/2 h-[24%] w-[4px] -translate-x-1/2 rounded-full bg-slate-800 dark:bg-slate-100" />
        </span>
        <span className="absolute inset-0" style={{ transform: `rotate(${minDeg}deg)` }}>
          <span className="absolute bottom-1/2 left-1/2 h-[36%] w-[3px] -translate-x-1/2 rounded-full bg-slate-700 dark:bg-slate-200" />
        </span>
        <span className="absolute inset-0 transition-transform duration-200" style={{ transform: `rotate(${secDeg}deg)` }}>
          <span className="absolute bottom-1/2 left-1/2 h-[42%] w-px -translate-x-1/2 rounded-full bg-rose-500" />
          <span className="absolute left-1/2 top-1/2 h-[12%] w-px -translate-x-1/2 rounded-full bg-rose-500" />
        </span>
        <span className="absolute left-1/2 top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-500 ring-2 ring-white/80 dark:ring-slate-800" />
      </div>
    </div>
  )
}

/** The branch's day session drawn as a wall clock on the reception
 *  dashboard — the face ticks live, the rim arc counts the day down to the
 *  branch's closing time, and the counter + end-day actions sit beneath it.
 *  The shared desk account only: its session doubles as the desk's clock-in. */
function DaySessionClock({ t, me, basePath }: { t: WorkspaceTheme; me: Employee; basePath: string }) {
  const gated = isDeskAccount(me) && !!me.branch
  const { data: open, reload, resolved } = useApi(async () => (gated ? await bnb.currentTill() : null), [gated])
  const profile = useBranchProfile().data
  const now = useNow(1000)
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(false)
  const [closing, setClosing] = useState<TillSession | null>(null)

  usePoll(reload, 30_000, gated)

  // A till action anywhere in the app (open/close) refreshes the clock at once.
  useEffect(() => {
    if (!gated) return
    window.addEventListener(TILL_CHANGED, reload)
    return () => window.removeEventListener(TILL_CHANGED, reload)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gated])

  if (!gated) return null

  const bound = dayBound(profile?.closes_at, now)
  const leftMs = bound ? bound.getTime() - now.getTime() : null
  const ranMs = open ? now.getTime() - Date.parse(open.opened_at) : 0
  const progress = open && bound ? Math.min(1, Math.max(0, ranMs / (bound.getTime() - Date.parse(open.opened_at)))) : null
  // Ending the day waits on the branch's set closing time — a session still
  // open from an earlier day is already past its own bound. The backend
  // enforces the same bound (the manager role closes early).
  const endable = !!open && (!bound || now >= bound || Date.parse(open.opened_at) < new Date(now).setHours(0, 0, 0, 0))
  const closesLabel = profile?.closes_at?.slice(0, 5)
  const mood = sessionMood(!!open, leftMs)
  const tone = leftMs == null ? 'stroke-emerald-500' : leftMs <= 0 ? 'stroke-rose-500' : leftMs <= 3_600_000 ? 'stroke-amber-500' : 'stroke-emerald-500'

  /** The close dialog needs the full session (expected figures) — the clock
   *  polls only the light status, so it's fetched on tap. */
  const endDay = async () => {
    setBusy(true)
    try {
      const list = await bnb.tills({ open: '1' })
      const s = list.find((x) => x.id === open?.id) ?? list[0]
      if (s) setClosing(s)
    } catch { /* leave the clock alone on a failed fetch */ } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`relative w-full shrink-0 overflow-hidden p-3 sm:p-4 lg:w-auto ${t.radius} ${t.chip}`}>
      <div className="flex items-center gap-3.5 sm:gap-4">
        <WallClock now={now} progress={progress} tone={tone} className="size-24 shrink-0 sm:size-28" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5">
            <MoodFace emoji={mood.emoji} className="text-base" />
            <span className={`text-[10px] font-semibold uppercase tracking-[0.16em] ${t.muted}`}>Day session</span>
          </p>
          {!resolved ? (
            <div className="mt-2 h-9 w-32 animate-pulse rounded-lg bg-current opacity-10" />
          ) : open ? (
            <>
              <p className={`mt-0.5 flex flex-wrap items-baseline gap-x-2 text-lg font-bold leading-tight tabular-nums ${t.heading}`}>
                {leftMs != null ? elapsed(Math.max(0, leftMs)) : elapsed(ranMs)}
                <span className={`text-[11px] font-normal ${t.muted}`}>
                  {leftMs != null
                    ? leftMs > 0
                      ? `left · ends 🌙 ${closesLabel}`
                      : 'past closing 🌙'
                    : 'running ✨'}
                </span>
              </p>
              <p className={`mt-0.5 truncate text-[11px] ${t.muted}`}>
                {mood.line} · 🚪 {fmtT(open.opened_at)}{open.opened_by_name ? ` by ${open.opened_by_name}` : ''}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Link to={`${basePath}/accounts/counter`} className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold ${t.radius} ${t.navIdle}`}>
                  <Calculator className="size-3" /> Counter
                </Link>
                <button
                  type="button" disabled={busy || !endable} onClick={endDay}
                  title={!endable && closesLabel ? `The day can be ended at ${closesLabel}` : 'End the day'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold ${t.radius} ${t.navActive} disabled:opacity-60`}
                >
                  <DoorClosed className="size-3" /> {busy ? 'Loading…' : 'End the day'}
                </button>
              </div>
            </>
          ) : (
            <>
              <p className={`mt-1 text-xs ${t.muted}`}>No day session is open — start the day to wake the desk. ✨</p>
              <button
                type="button" onClick={() => setOpening(true)}
                className={`mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold ${t.radius} ${t.navActive}`}
              >
                <Sunrise className="size-3" /> Start the day
              </button>
            </>
          )}
        </div>
      </div>
      <AnimatePresence>
        {opening && <OpenTillDialog t={t} me={me} onClose={() => setOpening(false)} onSaved={() => { setOpening(false); reload() }} />}
        {closing && <CloseTillDialog t={t} me={me} session={closing} onClose={() => setClosing(null)} onSaved={() => { setClosing(null); reload() }} />}
      </AnimatePresence>
    </div>
  )
}

/** The receptionist's landing — every room as a live tile. The tile's tint is
 *  the room type; the pulsing chip is who's in it right now. Occupied and
 *  reserved rooms open that guest's client portal, the rest open the
 *  availability board. Shares the fortnight bookings fetch — no extra request. */
function FrontDeskRooms({ t, me, basePath, branches, branch, onBranch }: {
  t: WorkspaceTheme
  me: Employee
  basePath: string
  /** Company-role extras — an all/per-branch picker on the toolbar. */
  branches?: Branch[]
  branch?: string
  onBranch?: (v: string) => void
}) {
  const rooms = useApi(bnb.rooms)
  const bookings = useApi(recentBookings)
  // Half-minute tick keeps the tiles' check-out countdowns current.
  const now = useNow(30000)
  /** On the admin page a room click opens the room's whole summary instead of
   *  leaving the dashboard — who's been in it, what they paid, their stay. */
  const [picked, setPicked] = useState<Room | null>(null)
  const onPick = me.role === 'admin' ? setPicked : undefined
  const [q, setQ] = useState('')
  const [view, setView] = useState<RoomView>(() => {
    const v = localStorage.getItem(ROOM_VIEW_KEY)
    return v === 'list' || v === 'scroll' ? v : 'card'
  })
  const [grouping, setGrouping] = useState<RoomGrouping>(() => {
    const v = localStorage.getItem(ROOM_GROUPING_KEY)
    return v === 'flat' ? 'flat' : 'type'
  })

  const rows = useMemo(() => {
    const live = (bookings.data ?? []).filter((b) => b.status === 'occupied' || b.status === 'reserved')
    const occupied = new Map(live.filter((b) => b.status === 'occupied').map((b) => [b.room, b]))
    const reserved = new Map<number, Booking>()
    for (const b of live.filter((x) => x.status === 'reserved').sort((a, c) => a.start.localeCompare(c.start)))
      if (b.room != null && !reserved.has(b.room)) reserved.set(b.room, b)
    // A client's money pools across their bookings — a lump sum paid on one
    // stay settles their other rooms and credit stays, so the tile shows the
    // client's whole balance, the same figure the client portal leads with.
    // A no-show reservation's prepayment is parked credit waiting on a
    // cancel/voucher call, though — it doesn't cover a live stay's dues, so
    // it stays out of the pool until the desk settles it.
    const clientBals = new Map<string, number>()
    for (const b of bookings.data ?? [])
      if (b.status !== 'cancelled' && !(b.status === 'reserved' && new Date(b.end).getTime() < now.getTime()))
        clientBals.set(clientKey(b), (clientBals.get(clientKey(b)) ?? 0) + Number(b.balance))
    return (rooms.data ?? [])
      .filter((r) => !branch || r.branch === Number(branch))
      .map((room) => {
        const occ = occupied.get(room.id)
        const next = reserved.get(room.id)
        const state: RoomState = occ ? 'occupied' : room.status !== 'active' ? 'unavailable' : next ? 'reserved' : 'free'
        const guest = occ ?? next
        return { room, occ, next, state, clientBal: guest ? (clientBals.get(clientKey(guest)) ?? Number(guest.balance)) : undefined }
      })
      .sort((a, b) => ROOM_STATE_ORDER[a.state] - ROOM_STATE_ORDER[b.state] || a.room.name.localeCompare(b.room.name, undefined, { numeric: true }))
  }, [rooms.data, bookings.data, branch, now])

  /** The flat view drops the live-state-first ordering — rooms just run
   *  first to last by name, which is what the 'In order' pick promises. */
  const ordered = useMemo(
    () =>
      grouping === 'flat'
        ? [...rows].sort((a, b) => a.room.name.localeCompare(b.room.name, undefined, { numeric: true }))
        : rows,
    [rows, grouping],
  )

  const query = q.trim().toLowerCase()
  const list = query
    ? ordered.filter(({ room, occ, next, state }) =>
        [
          room.name,
          room.type_label,
          room.branch_name,
          occ?.kind === 'day_rest' ? DAY_REST_LOOK.label : state === 'unavailable' ? room.status_label : ROOM_STATE_LOOKS[state].label,
          occ?.guest_name,
          next?.guest_name,
        ].some((v) => v?.toLowerCase().includes(query)),
      )
    : ordered

  /** One section per room type in the grouped view, in the fixed type order
   *  — the flat view is a single unnamed section so both share the render. */
  const groups =
    grouping === 'flat'
      ? [{ type: 'all' as const, look: null, label: 'All rooms', rows: list }]
      : ROOM_TYPE_ORDER
          .map((type) => ({
            type,
            look: ROOM_TYPE_LOOKS[type] as (typeof ROOM_TYPE_LOOKS)[RoomType] | null,
            label: list.find((r) => r.room.room_type === type)?.room.type_label ?? type,
            rows: list.filter((r) => r.room.room_type === type),
          }))
          .filter((g) => g.rows.length)

  const pickView = (v: RoomView) => {
    setView(v)
    localStorage.setItem(ROOM_VIEW_KEY, v)
  }

  const pickGrouping = (v: RoomGrouping) => {
    setGrouping(v)
    localStorage.setItem(ROOM_GROUPING_KEY, v)
  }

  const loading = (rooms.loading || bookings.loading) && !rooms.data
  const error = rooms.error || bookings.error

  const th = `px-2 py-2 text-left text-[10px] font-medium uppercase tracking-wider sm:px-3 sm:py-2.5 sm:text-[11px] ${t.muted}`

  return (
    <section>
      <div className="mb-3 flex items-end justify-between gap-2">
        <h3 className={`text-sm sm:text-base ${t.heading}`}>Rooms</h3>
        <span className={`text-xs ${t.muted}`}>
          {loading ? 'Loading…' : error || (query ? `${list.length} of ${rows.length} rooms` : `${rows.length} rooms`)}
        </span>
      </div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        {branches?.length ? (
          <div className="sm:w-56 sm:shrink-0">
            <Select t={t} value={branch} onChange={(e) => onBranch?.(e.target.value)} aria-label="Filter rooms by branch">
              <option value="">All branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </Select>
          </div>
        ) : null}
        <div className="relative sm:max-w-xs sm:flex-1">
          <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search room, type or guest"
            className={`h-9 w-full bg-transparent pl-9 pr-3 text-xs outline-none focus:ring-2 sm:h-10 sm:text-sm ${t.radius} ${t.chip} ${t.ring}`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className={`inline-flex w-fit items-center gap-0.5 p-0.5 ${t.radius} ${t.chip}`} role="group" aria-label="Group rooms">
            {ROOM_GROUPINGS.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => pickGrouping(g.id)}
                aria-pressed={grouping === g.id}
                title={g.title}
                className={`inline-flex h-8 items-center gap-1.5 px-3 text-xs font-semibold transition ${t.radius} ${grouping === g.id ? t.navActive : ''}`}
              >
                <g.icon className="size-3.5" />
                <span className="hidden sm:inline">{g.label}</span>
              </button>
            ))}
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
      </div>
      {loading ? (
        <Loading t={t} rows={2} />
      ) : error ? (
        <p className={`py-6 text-center text-xs ${t.muted}`}>{error}</p>
      ) : !list.length ? (
        <Empty
          t={t}
          icon={BedDouble}
          title={rows.length ? 'No rooms match your search' : branch ? 'No rooms at this branch yet' : 'No rooms yet'}
          text={rows.length ? 'Try a different search.' : 'The branch manager can register rooms from Room management.'}
        />
      ) : (
        groups.map((g) => (
          <div key={g.type} className="mb-6 last:mb-0">
            {g.look && (
              <div className="mb-2 flex items-center gap-2">
                <span className={`grid size-5 place-items-center rounded-md sm:size-6 ${g.look.chip}`}>
                  <g.look.icon className="size-3 sm:size-3.5" />
                </span>
                <h4 className={`text-xs sm:text-sm ${t.heading}`}>{g.label} rooms</h4>
                <span className={`text-[10px] sm:text-[11px] ${t.muted}`}>{g.rows.length}</span>
              </div>
            )}
            {view === 'card' ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2 sm:grid-cols-3 sm:gap-3 xl:grid-cols-4">
                {g.rows.map((row, i) => (
                  <RoomTile key={row.room.id} t={t} me={me} basePath={basePath} now={now} i={i} onPick={onPick} {...row} />
                ))}
              </div>
            ) : view === 'list' ? (
              <div className={`overflow-x-auto ${t.radius} ${t.card}`}>
                <table className="w-full min-w-[52rem] table-fixed border-collapse sm:min-w-[70rem]">
                  <thead>
                    <tr className={`border-b ${t.sidebarDivider}`}>
                      <th className={`w-64 ${th}`}>Room</th>
                      <th className={`w-40 ${th}`}>Rate</th>
                      <th className={`w-56 ${th}`}>Client</th>
                      <th className={th}>Stay</th>
                      <th className={`w-44 ${th}`}>Balance</th>
                      <th className={`w-40 ${th} text-right`}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map((row, i) => (
                      <RoomRow key={row.room.id} t={t} me={me} basePath={basePath} now={now} i={i} onPick={onPick} {...row} />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="-mx-1 flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-2 sm:gap-3">
                {g.rows.map((row, i) => (
                  <div key={row.room.id} className="w-36 shrink-0 snap-start sm:w-60">
                    <RoomTile t={t} me={me} basePath={basePath} now={now} i={i} onPick={onPick} {...row} />
                  </div>
                ))}
              </div>
            )}
          </div>
        ))
      )}
      <AnimatePresence>
        {picked && <RoomSummaryDialog t={t} room={picked} onClose={() => setPicked(null)} />}
      </AnimatePresence>
    </section>
  )
}

/** One room on the front desk grid — occupied and reserved tiles land on the
 *  guest's client portal (the client report for company roles); free and
 *  out-of-service rooms land on the availability board or room report.
 *  On the admin console a tile opens the room's summary right on the page —
 *  `onPick` is set only there. */
function RoomTile({ t, me, basePath, room, occ, next, state, clientBal, now, i, onPick }: {
  t: WorkspaceTheme
  me: Employee
  basePath: string
  room: Room
  occ?: Booking
  next?: Booking
  state: RoomState
  /** The guest's whole balance across their bookings — what the client owes. */
  clientBal?: number
  now: Date
  i: number
  /** Admin-console behaviour — opens the room summary instead of navigating. */
  onPick?: (room: Room) => void
}) {
  const dayRest = occ?.kind === 'day_rest'
  const st = dayRest ? DAY_REST_LOOK : ROOM_STATE_LOOKS[state]
  const guest = occ ?? next
  /** Free rooms jump straight into check-in (a new reservation for the
   *  manager) with the room pre-picked — carried as router state, still
   *  changeable in the form's room picker. */
  const to = guest
    ? guestDest(me, basePath, guest)
    : vacantDest(me, basePath, state === 'free')
  const tile = `group flex h-full w-full flex-col gap-1 bg-gradient-to-br p-2 text-left transition sm:gap-3 sm:p-4 ${t.radius} ${t.card} ${t.cardHover} ${occ && !dayRest ? ((clientBal ?? Number(occ.balance)) > 0 ? BAL_TINT.due : BAL_TINT.settled) : `${st.wash} ${st.edge}`} to-transparent`
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3), duration: 0.35 }}>
      {onPick ? (
        <button type="button" onClick={() => onPick(room)} className={tile}>
          <RoomTileBody t={t} me={me} room={room} occ={occ} next={next} state={state} clientBal={clientBal} now={now} />
        </button>
      ) : (
        <Link
          to={to}
          state={
            isBranchRole(me.role)
              ? state === 'free' ? { room: room.id } : undefined
              : { branch: room.branch }
          }
          className={tile}
        >
          <RoomTileBody t={t} me={me} room={room} occ={occ} next={next} state={state} clientBal={clientBal} now={now} />
        </Link>
      )}
    </motion.div>
  )
}

/** The tile's face — shared by the link (desk roles) and the summary-opening
 *  button (admin) so both click behaviours render the room identically. */
function RoomTileBody({ t, me, room, occ, next, state, clientBal, now }: {
  t: WorkspaceTheme
  me: Employee
  room: Room
  occ?: Booking
  next?: Booking
  state: RoomState
  clientBal?: number
  now: Date
}) {
  const look = ROOM_TYPE_LOOKS[room.room_type] ?? ROOM_TYPE_LOOKS.single
  const dayRest = occ?.kind === 'day_rest'
  const st = dayRest ? DAY_REST_LOOK : ROOM_STATE_LOOKS[state]
  const guest = occ ?? next
  /** The desk note left on the guest's latest payment — pinned under the
   *  countdown chip so 'paid through a relative' reads on the board. */
  const payNote = (guest?.payments ?? []).map((p) => p.note?.trim()).filter(Boolean).pop()
  return (
    <>
        <div className="flex flex-wrap items-start justify-between gap-1 sm:flex-nowrap sm:gap-2">
          <span className={`grid size-6 shrink-0 place-items-center rounded-lg sm:size-10 sm:rounded-xl ${look.chip}`}>
            <look.icon className="size-3.5 sm:size-5" />
          </span>
          <div className="flex min-w-0 flex-col items-end gap-1 sm:gap-1.5">
            <span className={`inline-flex max-w-full items-center gap-1 rounded-full px-1.5 py-0.5 text-center text-[9px] font-semibold leading-tight sm:gap-1.5 sm:px-2 sm:py-1 sm:text-[10px] ${st.chip}`}>
              <span className="relative flex size-1 shrink-0 sm:size-1.5">
                <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${st.dot}`} />
                <span className={`relative inline-flex size-1 rounded-full sm:size-1.5 ${st.dot}`} />
              </span>
              <st.icon className="size-2.5 shrink-0 sm:size-3" />
              {dayRest ? 'Day rest' : state === 'unavailable' ? room.status_label : st.label}
            </span>
            <RoomTimer occ={occ} next={next} now={now} />
            {payNote && (
              <p
                className="flex w-fit max-w-full items-start gap-1 rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-snug text-sky-700 ring-1 ring-inset ring-sky-500/25 sm:items-center sm:gap-1.5 sm:px-2 sm:py-1 sm:text-xs dark:text-sky-300"
                title={payNote}
              >
                <NotepadText className="mt-px size-3 shrink-0 sm:mt-0 sm:size-3.5" />
                <span className="min-w-0 break-words">{payNote}</span>
              </p>
            )}
          </div>
        </div>
        <div className="min-w-0">
          <p className={`break-words text-xs leading-tight sm:truncate sm:text-lg lg:text-xl ${t.heading}`}>{room.name}</p>
          <p className={`break-words text-[10px] leading-snug sm:truncate sm:text-xs lg:text-sm ${t.muted}`}>
            {room.type_label}
            {isBranchRole(me.role) || !room.branch_name ? '' : ` · ${room.branch_name}`}
          </p>
          {/* 'Listed prices only' publishes the card rate — off, a room reads
           *  its guest's agreed rate while it holds one, no rate while free. */}
          {room.listed_only ? (
            <p className={`break-words text-[10px] font-semibold leading-snug sm:truncate sm:text-xs ${t.accentText}`}>
              {formatMoney(room.price)}/night
              {room.day_rest_price ? ` · ${formatMoney(room.day_rest_price)} day rest` : ''}
            </p>
          ) : guest ? (
            <p className={`break-words text-[10px] font-semibold leading-snug sm:truncate sm:text-xs ${t.accentText}`}>
              {formatMoney(Number(guest.nightly))}{guest.kind === 'day_rest' ? ' day rest' : '/night'}
              {guest.rate != null ? ' · agreed' : ''}
            </p>
          ) : null}
        </div>
        <div className={`mt-auto space-y-0.5 text-[10px] leading-snug sm:text-xs ${guest ? '' : t.muted}`}>
          <p className="flex items-center gap-1 sm:gap-1.5">
            {occ ? (dayRest
                ? <Hourglass className="size-2.5 shrink-0 text-violet-500 sm:size-3" />
                : <Lock className="size-2.5 shrink-0 text-rose-500 sm:size-3" />)
              : next ? <Bookmark className="size-2.5 shrink-0 text-amber-500 sm:size-3" />
              : room.status !== 'active' ? <Wrench className="size-2.5 shrink-0 sm:size-3" />
              : <BedDouble className="size-2.5 shrink-0 sm:size-3" />}
            <span className="min-w-0 break-words sm:truncate">
              {occ ? occ.guest_name
                : next ? next.guest_name
                : room.status !== 'active' ? (room.status_reason || room.status_label)
                : 'Ready for the next guest'}
            </span>
            {guest && bookingHasNotes(guest) && (
              <Star className="size-3 shrink-0 fill-amber-400 text-amber-400 sm:size-3.5" aria-label="Has desk notes" role="img" />
            )}
          </p>
          {occ && (
            <p className={`flex items-center gap-1 sm:gap-1.5 ${t.muted}`}>
              <Timer className="size-2.5 shrink-0 sm:size-3" /> out {outAt(occ.end)}
            </p>
          )}
        </div>
        {guest && <RoomBalance bal={clientBal ?? Number(guest.balance)} />}
    </>
  )
}

/** What the room's guest still owes — the client's balance across all their
 *  bookings, matching the client portal's figure. 'Settled' once nothing is
 *  left to pay, the excess flagged when they've paid past it. */
function RoomBalance({ bal }: { bal: number }) {
  return bal > 0 ? (
    <span className="inline-flex w-fit max-w-full items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold leading-tight text-amber-700 ring-1 ring-inset ring-amber-500/40 sm:gap-1.5 sm:px-2.5 sm:py-1 sm:text-xs dark:text-amber-300">
      <Wallet className="size-3 shrink-0 sm:size-3.5" /><span className="min-w-0 break-words">Bal {formatMoney(bal)}</span>
    </span>
  ) : bal < 0 ? (
    <span className="inline-flex w-fit max-w-full items-center gap-1 rounded-full bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-bold leading-tight text-blue-700 ring-1 ring-inset ring-blue-500/40 sm:gap-1.5 sm:px-2.5 sm:py-1 sm:text-xs dark:text-blue-300">
      <Wallet className="size-3 shrink-0 sm:size-3.5" /><span className="min-w-0 break-words">Excess {formatMoney(-bal)}</span>
    </span>
  ) : (
    <span className="inline-flex w-fit max-w-full items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold leading-tight text-sky-700 ring-1 ring-inset ring-sky-500/40 sm:gap-1.5 sm:px-2.5 sm:py-1 sm:text-xs dark:text-sky-300">
      <BadgeCheck className="size-3 shrink-0 sm:size-3.5" /><span className="min-w-0 break-words">Settled</span>
    </span>
  )
}

/** One room in list view — the same live state as a tile, laid out as a
 *  table row so the room, its client, stay detail, balance and status line
 *  up in columns. The whole row still jumps where the tile would. */
function RoomRow({ t, me, basePath, room, occ, next, state, clientBal, now, i, onPick }: {
  t: WorkspaceTheme
  me: Employee
  basePath: string
  room: Room
  occ?: Booking
  next?: Booking
  state: RoomState
  clientBal?: number
  now: Date
  i: number
  /** Admin-console behaviour — opens the room summary instead of navigating. */
  onPick?: (room: Room) => void
}) {
  const nav = useNavigate()
  const look = ROOM_TYPE_LOOKS[room.room_type] ?? ROOM_TYPE_LOOKS.single
  const dayRest = occ?.kind === 'day_rest'
  const st = dayRest ? DAY_REST_LOOK : ROOM_STATE_LOOKS[state]
  const guest = occ ?? next
  const to = guest
    ? guestDest(me, basePath, guest)
    : vacantDest(me, basePath, state === 'free')
  const linkState = isBranchRole(me.role)
    ? state === 'free' ? { room: room.id } : undefined
    : { branch: room.branch }
  const open = () => (onPick ? onPick(room) : nav(to, { state: linkState }))
  return (
    <motion.tr
      initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3), duration: 0.3 }}
      role="link" tabIndex={0}
      onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() } }}
      title={onPick ? `${room.name} — stay summary` : guest ? `Open ${guest.guest_name}` : `Open ${room.name}`}
      className={`cursor-pointer border-b bg-gradient-to-r transition-colors last:border-b-0 ${t.sidebarDivider} hover:bg-black/[0.03] dark:hover:bg-white/[0.04] ${
        occ && !dayRest ? ((clientBal ?? Number(occ.balance)) > 0 ? BAL_TINT.due : BAL_TINT.settled) : st.wash
      } to-transparent`}
    >
      <td className="max-w-0 px-2 py-2 sm:px-3 sm:py-2.5">
        <span className="flex min-w-0 items-center gap-2 sm:gap-3">
          <span className={`grid size-7 shrink-0 place-items-center rounded-lg sm:size-9 ${look.chip}`}>
            <look.icon className="size-3.5 sm:size-4" />
          </span>
          <span className="min-w-0">
            <p className={`truncate text-xs sm:text-sm ${t.heading}`}>{room.name}</p>
            <p className={`truncate text-[10px] sm:text-[11px] ${t.muted}`}>
              {room.type_label}
              {isBranchRole(me.role) || !room.branch_name ? '' : ` · ${room.branch_name}`}
            </p>
          </span>
        </span>
      </td>
      <td className="max-w-0 px-2 py-2 sm:px-3 sm:py-2.5">
        {room.listed_only ? (
          <>
            <p className="truncate text-xs font-medium">
              {formatMoney(room.price)}<span className={`font-normal ${t.muted}`}>/night</span>
            </p>
            {room.day_rest_price ? (
              <p className={`truncate text-[10px] ${t.muted}`}>{formatMoney(room.day_rest_price)} day rest</p>
            ) : null}
          </>
        ) : guest ? (
          <p className="truncate text-xs font-medium">
            {formatMoney(Number(guest.nightly))}
            <span className={`font-normal ${t.muted}`}>{guest.kind === 'day_rest' ? ' day rest' : '/night'}</span>
            {guest.rate != null ? <span className={`font-normal ${t.muted}`}> · agreed</span> : null}
          </p>
        ) : (
          <span className={t.muted}>—</span>
        )}
      </td>
      <td className="max-w-0 px-2 py-2 sm:px-3 sm:py-2.5">
        {guest ? (
          <p className="flex items-center gap-1.5 text-xs font-medium sm:text-sm">
            <span className="min-w-0 truncate">{guest.guest_name}</span>
            {bookingHasNotes(guest) && (
              <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-400" aria-label="Has desk notes" role="img" />
            )}
          </p>
        ) : (
          <span className={t.muted}>—</span>
        )}
      </td>
      <td className={`max-w-0 px-2 py-2 sm:px-3 sm:py-2.5 text-xs ${guest ? '' : t.muted}`}>
        {occ ? (
          <span className="flex min-w-0 items-center gap-1.5">
            {dayRest ? <Hourglass className="size-3 shrink-0 text-violet-500" /> : <Lock className="size-3 shrink-0 text-rose-500" />}
            <span className="truncate">{fmtD(occ.start)} → {outAt(occ.end)}</span>
          </span>
        ) : next ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <Bookmark className="size-3 shrink-0 text-amber-500" />
            <span className="truncate">{fmtD(next.start)} → {outAt(next.end)}</span>
          </span>
        ) : room.status !== 'active' ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <Wrench className="size-3 shrink-0" />
            <span className="truncate">{room.status_reason || room.status_label}</span>
          </span>
        ) : (
          'Ready for the next guest'
        )}
      </td>
      <td className="px-2 py-2 sm:px-3 sm:py-2.5">
        {guest ? <RoomBalance bal={clientBal ?? Number(guest.balance)} /> : <span className={t.muted}>—</span>}
      </td>
      <td className="px-2 py-2 sm:px-3 sm:py-2.5">
        <div className="flex flex-col items-end gap-1">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] font-semibold ${st.chip}`}>
            <span className="relative flex size-1.5">
              <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${st.dot}`} />
              <span className={`relative inline-flex size-1.5 rounded-full ${st.dot}`} />
            </span>
            <st.icon className="size-3" />
            {dayRest ? 'Day rest' : state === 'unavailable' ? room.status_label : st.label}
          </span>
          <RoomTimer occ={occ} next={next} now={now} />
        </div>
      </td>
    </motion.tr>
  )
}

const STAY_STATUS_TONE: Record<BookingStatus, Tone> = { reserved: 'amber', occupied: 'blue', completed: 'slate', credit: 'amber', cancelled: 'red' }

/** The money one occupant paid in — the booking's deposit lands on the main
 *  guest; each payment files under the party member who made it (companion
 *  null = the main guest). Voided payments count as nothing. */
const occupantPaid = (b: Booking, companionId: number | null) =>
  (companionId == null ? Number(b.deposit ?? 0) : 0)
  + (b.payments ?? []).filter((p) => p.voided_at == null && p.companion === companionId).reduce((s, p) => s + Number(p.amount), 0)

/** An occupant's own span as a length — a day rest reads in hours, an
 *  overnight stay in nights, each counted on their own days in the room. */
const spanLength = (b: Booking, start: string, end: string) => {
  const ms = new Date(end).getTime() - new Date(start).getTime()
  if (b.kind === 'day_rest') {
    const h = Math.max(1, Math.round(ms / 3_600_000))
    return `${h} ${h === 1 ? 'hour' : 'hours'}`
  }
  const n = Math.max(1, Math.ceil(ms / 86_400_000))
  return `${n} ${n === 1 ? 'night' : 'nights'}`
}

/** The room's whole ledger on the admin console — every guest who has held
 *  the room from the first record to today: who they were, the day they
 *  entered and the day they left, and what they paid. Extra guests given
 *  the room on a shared booking count too — the server already pulls their
 *  booking in on the room filter, and each gets their own row and span. */
function RoomSummaryDialog({ t, room, onClose }: { t: WorkspaceTheme; room: Room; onClose: () => void }) {
  const api = useApi(() => bnb.bookings({ room: room.id, limit: 500 }), [room.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  /** One row per person who actually occupied the room — the main guest plus
   *  every companion allocated the room on the booking — first stay to the
   *  latest. A finished stay reads the real check-out day; a live one reads
   *  the booked check-out. */
  const rows = useMemo(() =>
    (api.data ?? [])
      .flatMap((b) => [
        ...(b.room === room.id ? [{
          key: `b${b.id}`, b, name: b.guest_name, note: b.guest_phone || '—',
          start: b.start, end: b.actual_end ?? b.end, paid: occupantPaid(b, null),
        }] : []),
        ...(b.companions ?? []).filter((c) => c.room === room.id).map((c) => ({
          key: `c${c.id}`, b, name: c.name, note: `with ${b.guest_name}`,
          start: c.start ?? b.start, end: c.end ?? b.actual_end ?? b.end, paid: occupantPaid(b, c.id),
        })),
      ])
      .sort((a, z) => a.start.localeCompare(z.start)),
    [api.data, room.id])

  const collected = rows.reduce((s, r) => s + r.paid, 0)
  const th = `px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider ${t.muted}`

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`${room.name} stay summary`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-3xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <BedDouble className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>{room.name} — stay summary</h3>
              <p className={`text-xs ${t.muted}`}>
                {room.type_label}{room.branch_name ? ` · ${room.branch_name}` : ''} · every guest from the first record to today
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          {api.error ? (
            <ErrorNote t={t} message={api.error} onRetry={api.reload} />
          ) : api.loading && !api.data ? (
            <Loading t={t} />
          ) : !rows.length ? (
            <Empty t={t} icon={BedDouble} title="No guests yet" text="Nobody has stayed in this room yet — every check-in appears here from arrival day to check-out." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] border-collapse text-left text-xs">
                <thead>
                  <tr className={`border-b ${t.sidebarDivider}`}>
                    <th className={th}>Guest</th>
                    <th className={th}>In → Out</th>
                    <th className={`${th} text-right`}>Length</th>
                    <th className={`${th} text-right`}>Paid</th>
                    <th className={`${th} text-right`}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} className={`border-b last:border-b-0 ${t.sidebarDivider}`}>
                      <td className="px-3 py-2.5">
                        <p className="text-sm font-medium">{r.name}</p>
                        <p className={t.muted}>{r.note}</p>
                      </td>
                      <td className={`px-3 py-2.5 ${t.muted}`}>{fmtD(r.start)} → {fmtD(r.end)}</td>
                      <td className="px-3 py-2.5 text-right font-medium">{spanLength(r.b, r.start, r.end)}</td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{formatMoney(r.paid)}</td>
                      <td className="px-3 py-2.5 text-right"><Pill tone={STAY_STATUS_TONE[r.b.status]}>{r.b.status_label}</Pill></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={`border-t ${t.sidebarDivider}`}>
                    <td className={`px-3 py-2.5 text-xs font-semibold ${t.heading}`}>{rows.length} {rows.length === 1 ? 'guest' : 'guests'}</td>
                    <td colSpan={2} className={`px-3 py-2.5 text-right text-[11px] uppercase tracking-wider ${t.muted}`}>Total collected</td>
                    <td className={`px-3 py-2.5 text-right text-sm font-bold tabular-nums ${t.heading}`}>{formatMoney(collected)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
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
      <div className="grid grid-cols-1 gap-3 sm:gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
  /** A personal receptionist (employee code, `reception_of` unset) gets the
   *  slim portal nav on the desk's theme; the shared desk account keeps the
   *  full front-desk workspace. */
  const configured =
    user.role === 'branch_receptionist' && !isDeskAccount(user)
      ? { ...WORKSPACES.branch_receptionist, nav: RECEPTIONIST_PORTAL_NAV }
      : WORKSPACES[user.role]
  /** A branch may pick a different theme per role (Branch settings → Company theme). */
  const workspace =
    user.branch_detail?.theme && THEMES[user.branch_detail.theme]
      ? { ...configured, theme: THEMES[user.branch_detail.theme] }
      : configured
  const basePath = homePath(user)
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
  else if (isDeskAccount(user) && active.slug === 'chat')
    content = (
      <div className="-mx-4 flex h-[calc(100dvh-17rem)] min-h-[24rem] flex-col overflow-hidden shadow-xl ring-black/10 dark:ring-white/10 sm:mx-0 sm:h-[calc(100dvh-16rem)] sm:rounded-2xl sm:ring-1 md:h-[calc(100dvh-11rem)] md:min-h-[28rem]">
        <ChatApp me={user} t={workspace.theme} full onClose={() => nav(basePath)} />
      </div>
    )
  else if (recep?.slug === 'register-client') {
    const [dest, doneLabel] = REGISTER_DONE[registerMode]
    content = <RegisterClientPage key={active.slug} item={active} t={workspace.theme} me={user} mode={registerMode} back={dest ? `${basePath}/${dest}` : basePath} again={`${basePath}/register-client/check-in`} doneLabel={doneLabel} />
  } else if (recep?.slug === 'guests-in-house')
    content =
      active.slug === 'reservations' ? (
        <ReservationsPage item={active} t={workspace.theme} me={user} />
      ) : active.slug === 'day-rest' ? (
        <DayRestPage item={active} t={workspace.theme} me={user} />
      ) : active.slug === 'check-out' ? (
        <CheckOutsPage item={active} t={workspace.theme} me={user} />
      ) : active.slug === 'proceed' ? (
        <ProceedPage item={active} t={workspace.theme} me={user} />
      ) : active.slug === 'in-house' ? (
        <GuestsInHousePage item={active} t={workspace.theme} me={user} />
      ) : (
        <AllTransactionsPage item={active} t={workspace.theme} me={user} />
      )
  /** The personal receptionist's clients module is their whole portal —
   *  every stay and payment reads, nothing edits or checks in. */
  else if (recep?.slug === 'clients') content = <ClientsPage item={active} t={workspace.theme} me={user} base={`${basePath}/clients`} readOnly={!isDeskAccount(user)} />
  else if (recep?.slug === 'referrals') content = <ReferralsPage item={active} t={workspace.theme} me={user} />
  /** Guest history is chain-wide — every client in the system, whichever
   *  branch they booked or are staying at. */
  else if (mgr?.slug === 'guest-history') content = <ClientsPage item={active} t={workspace.theme} me={user} base={`${basePath}/guest-history`} system />
  else if (recep?.slug === 'tickets' || mgr?.slug === 'tickets')
    content = <TicketsPage item={active} t={workspace.theme} me={user} view={active.slug === 'register' ? 'register' : 'list'} />
  else if (recep?.slug === 'room-availability') content = <RoomAvailabilityPage item={active} t={workspace.theme} me={user} />
  /** Receptionists don't clock in — the till page is their shift start/end. */
  else if (recep?.slug === 'till') content = <AccountsPage item={{ ...active, slug: 'counter' }} t={workspace.theme} me={user} view={subSlug} />
  else if (recep?.slug === 'accounts' && subSlug in MOVED_REPORTS)
    content = <Navigate to={`${basePath}/reports/${MOVED_REPORTS[subSlug]}`} replace />
  else if (recep?.slug === 'accounts' || mgr?.slug === 'accounts') content = <AccountsPage item={active} t={workspace.theme} me={user} />
  else if (recep?.slug === 'reports') content = <ReportsPage item={active} t={workspace.theme} me={user} />
  /** Company roles get the same reports with a branch picker — all branches or one. */
  else if (module?.slug === 'reports') content = <ReportsPage item={active} t={workspace.theme} me={user} />
  else if (mgr?.slug === 'room-management')
    content =
      active.slug === 'activities' ? (
        <RoomActivitiesPage item={active} t={workspace.theme} me={user} />
      ) : (
        <RoomManagementPage item={active} t={workspace.theme} me={user} view={active.slug === 'register' ? 'register' : 'list'} />
      )
  else if (mgr?.slug === 'extra-packages')
    content = <ExtraPackagesPage item={active} t={workspace.theme} me={user} view={active.slug === 'register' ? 'register' : 'list'} />
  /** The kiosk lands on the selling screen; items & stock moved under 'items'. */
  else if (mgr?.slug === 'kiosk')
    content =
      active.slug === 'reports' ? (
        <KioskReportsPage item={active} t={workspace.theme} me={user} />
      ) : active.slug === 'items' || active.slug === 'register' ? (
        <KioskItemsPage item={active} t={workspace.theme} me={user} view={active.slug === 'register' ? 'register' : 'list'} />
      ) : (
        <KioskSellPage item={active} t={workspace.theme} me={user} />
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
  /** Till + clock in/out live on one page for the branch manager — the clock
   *  panel on top, the branch's whole till history below. */
  else if (mgr?.slug === 'branch-till')
    content = (
      <div className="space-y-8">
        <CheckInPage item={TILL_CLOCK_ITEM} t={workspace.theme} />
        <BranchTillPage item={active} t={workspace.theme} me={user} />
      </div>
    )
  else if (mgr?.slug === 'branch-transactions')
    content =
      active.slug === 'new' ? (
        <RegisterClientPage item={active} t={workspace.theme} me={user} mode="reserve" back={`${basePath}/branch-transactions`} />
      ) : (
        <BranchTransactionsPage item={active} t={workspace.theme} me={user} />
      )
  else if (user.role === 'admin' && module?.slug === 'staff-accounts')
    content = <StaffAccountsPage item={active} t={workspace.theme} me={user} />
  else if (user.role === 'admin' && module?.slug === 'branch-setup')
    content = <BranchSetupPage item={active} t={workspace.theme} me={user} />
  else if ((user.role === 'admin' || user.role === 'it_support') && module?.slug === 'data-reset')
    content = <DataResetPage item={active} t={workspace.theme} me={user} />
  else if (user.role === 'admin' && module?.slug === 'room-management')
    content =
      active.slug === 'activities' ? (
        <RoomActivitiesPage item={active} t={workspace.theme} me={user} />
      ) : (
        <RoomManagementPage item={active} t={workspace.theme} me={user} />
      )
  /** The employee's room board — the same availability grid the desk sees,
   *  minus the nightly price. */
  else if (user.role === 'branch_employee' && module?.slug === 'room-status')
    content = <RoomAvailabilityPage item={{ ...active, description: 'Which rooms are free, booked or being cleaned.' }} t={workspace.theme} me={user} hidePrice />
  else if (top === NOTIFICATIONS_ITEM) content = <NotificationsPage item={active} t={workspace.theme} me={user} />
  else if (module)
    content = active.slug
      ? <Section workspace={workspace} item={active} />
      : module.children && module.children.length > 1
        ? <ModuleOverview workspace={workspace} module={module} basePath={basePath} />
        : <Section workspace={workspace} item={module} />
  else content = active.slug ? (
    <Section workspace={workspace} item={active} />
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
      anchors={
        portal
          ? /** The portal's way out sits first — "All clients" lands on the
             *  dashboard, then the in-page section anchors follow. */
            [{ id: 'all-clients', label: 'All clients', icon: Contact, to: basePath }, ...CLIENT_PORTAL_LINKS]
          : recep?.slug === 'guests-in-house' && ['in-house', 'check-out', 'proceed'].includes(active.slug)
            ? GUEST_BOARD_LINKS(basePath).filter((a) => a.id !== active.slug)
            : undefined
      }
      hideLinks={
        /** The kiosk is the guest self-service screen — its sidebar shows
         *  none of the dashboard nav links. */
        (user.role === 'branch_receptionist' && top.slug === 'kiosk') ||
        (!!module && !!subSlug &&
          (portal ||
            (module.slug === 'guest-history'
              ? !module.children!.some((c) => c.slug === subSlug)
              : module.slug !== 'reports')))
      }
      onLogout={logout}
    >
      <Suspense fallback={<div className="grid min-h-[40vh] place-items-center"><Loading t={workspace.theme} /></div>}>
        {content}
      </Suspense>
      {/* The WhatsApp-style front desk floats over the workspace as a chatbot —
          the launcher sits bottom-right on every shared-desk page. */}
      {isDeskAccount(user) && (
        <Suspense fallback={null}>
          <AssistantWidget me={user} t={workspace.theme} />
        </Suspense>
      )}
    </WorkspaceLayout>
  )
}
