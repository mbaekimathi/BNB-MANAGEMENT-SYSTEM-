import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, Check, ChevronDown, Clock, FileDown, Printer, RefreshCw, Share2, ShieldCheck, User, X, type LucideIcon } from 'lucide-react'
import { Component, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { Button, Panel, PinField } from '../../components/hr/ui'
import { parseApiError, type Employee } from '../../lib/api'
import { bnb, earnedAt, type Booking, type PaymentCorrection, type TillSession, type TillStaffMember } from '../../lib/bnb'
import { formatDate, formatMoney, todayISO, useApi } from '../../lib/hr'
import { clientPath, homePath, isBranchRole } from '../../lib/roles'
import type { NavItem, WorkspaceTheme } from '../../lib/workspaces'
import type { Tone } from '../../components/hr/ui'
import { downloadReportPdf, printReport, shareReportPdf, stamp, type ReportApproval, type ReportDocMeta, type ReportParticipant } from './reportDoc'

export type Hue = 'amber' | 'emerald' | 'green' | 'sky' | 'violet' | 'rose' | 'fuchsia' | 'teal' | 'indigo' | 'slate'

/** Text colour per hue — used for channel amounts and icons. */
export const TXT: Record<Hue, string> = {
  amber: 'text-amber-700 dark:text-amber-300',
  emerald: 'text-emerald-700 dark:text-emerald-300',
  green: 'text-green-700 dark:text-green-300',
  sky: 'text-sky-700 dark:text-sky-300',
  violet: 'text-violet-700 dark:text-violet-300',
  rose: 'text-rose-700 dark:text-rose-300',
  fuchsia: 'text-fuchsia-700 dark:text-fuchsia-300',
  teal: 'text-teal-700 dark:text-teal-300',
  indigo: 'text-indigo-700 dark:text-indigo-300',
  slate: 'text-slate-600 dark:text-slate-300',
}
/** Coloured band behind a block label or sheet header. */
export const BAND: Record<Hue, string> = {
  amber: 'bg-amber-500/10',
  emerald: 'bg-emerald-500/10',
  green: 'bg-green-500/10',
  sky: 'bg-sky-500/10',
  violet: 'bg-violet-500/10',
  rose: 'bg-rose-500/10',
  fuchsia: 'bg-fuchsia-500/10',
  teal: 'bg-teal-500/10',
  indigo: 'bg-indigo-500/10',
  slate: 'bg-slate-500/10',
}
/** Soft tinted circle for initials and small icons. */
export const SOFT: Record<Hue, string> = {
  amber: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  emerald: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  green: 'bg-green-500/15 text-green-700 dark:text-green-300',
  sky: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  violet: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  rose: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  fuchsia: 'bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300',
  teal: 'bg-teal-500/15 text-teal-700 dark:text-teal-300',
  indigo: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
  slate: 'bg-slate-500/15 text-slate-600 dark:text-slate-300',
}

/** Channel → colour: cash = amber, M-Pesa = green, Visa = sky, bank = indigo, other = violet. */
export const CH_HUE = { cash: 'amber', mpesa: 'green', visa: 'sky', bank: 'indigo', withdrawal: 'teal', other: 'violet' } as const
export const GUEST_HUES: Hue[] = ['emerald', 'sky', 'violet', 'fuchsia', 'teal', 'rose']
export const STAY_TONE: Record<string, Tone> = { reserved: 'amber', occupied: 'green', completed: 'blue', cancelled: 'slate' }
export const MATURITY_TONE: Record<string, Tone> = { partial: 'amber', matured: 'blue', void: 'red' }

export const GRID = 'border-slate-900/10 dark:border-white/10'
export const TH = `border-b border-r ${GRID} px-2 py-2 text-left text-[10px] font-bold uppercase tracking-wider last:border-r-0`
export const TD = `border-b border-r ${GRID} px-2 py-2 last:border-r-0`

export const fmtDT = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const fmtD = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' })
/** A payment's effective money time — when it actually moved (`paid_at`),
 *  else the record stamp. A correction rewrites the record itself, so an
 *  edited payment files under its corrected date, as though registered then. */
export const payTime = (p: { paid_at: string | null; created_at: string }) =>
  p.paid_at ?? p.created_at
/** A payment's filing time — the till stamp. `created_at` is what the till
 *  report buckets on: a `till` pick, a re-file correction, or a backdated
 *  paid-at's own session stamp it into the window that held the money.
 *  Reports must bucket money the same way or their channel totals drift from
 *  the till's — `paid_at` is only for display ("time paid"). */
export const fileTime = (p: { created_at: string }) => p.created_at
/** Money the till counts as received — a live payment leg of 0+. A voided
 *  row is no money at all; a negative leg is a refund handed back (it shows
 *  on the out side, not in a channel's "received"). */
export const moneyIn = (p: { voided_at: string | null; amount: string | number }) =>
  !p.voided_at && Number(p.amount) >= 0
/** A refund leg — money handed back through the till, a negative live
 *  payment row. Reports count it as money-out, like the till does. */
export const refundLeg = (p: { voided_at: string | null; amount: string | number }) =>
  !p.voided_at && Number(p.amount) < 0
export const sum = (ns: number[]) => ns.reduce((s, n) => s + n, 0)
/** The VAT share of a booking's money — `b.tax` is the 16% VAT slice of the
 *  bill once a tax reference is registered, so the same share of any amount
 *  the booking settled counts as tax paid (a refund leg's negative amount
 *  gives the share handed back). A memo figure for reports — it never feeds
 *  the money-flow maths. */
export const taxShare = (b: Booking, amount: number) =>
  Number(b.tax) > 0 && Number(b.bill) > 0 ? (amount * Number(b.tax)) / Number(b.bill) : 0

// `earnedAt` lives in lib/bnb — the bill repriced to a moment in time,
// shared with the desk pages that project a checkout's released advance.
export { earnedAt }

/** The slice of the period's earned bill funded by money filed before it —

/** The slice of the period's earned bill funded by money filed before it —
 *  yesterday's prepayment maturing into today's nights. Reports show it as
 *  "advance utilised" instead of a fresh sale: the money already counted on
 *  the day it moved. */
export function advanceUsed(
  b: Booking,
  from: Date,
  to: Date,
  listed: (room: number | null | undefined, dayRest?: boolean) => number | undefined = () => undefined,
) {
  const paidBefore =
    sum((b.payments ?? []).filter((p) => !p.voided_at && new Date(fileTime(p)) < from).map((p) => Number(p.amount))) +
    (new Date(b.created_at) < from ? Number(b.deposit ?? 0) : 0)
  const heldStart = Math.max(0, paidBefore - earnedAt(b, from, listed))
  const earnedIn = earnedAt(b, to, listed) - earnedAt(b, from, listed)
  return Math.max(0, Math.min(earnedIn, heldStart))
}
/** The stretch of a stay's bill its credit covers — settled money pays the
 *  charges in the order they accrue, so the unpaid window opens the moment
 *  the accrued bill first outruns the settled total and runs to the stay's
 *  out date (real checkout, else the booked end) capped at the period end.
 *  `earnedAt` is a stepwise non-decreasing curve, so the crossing point is
 *  found by bisection; null when the accrued bill inside the window is
 *  already covered — the caller shows a bare dash or amount then. */
export function creditWindow(
  b: Booking,
  settled: number,
  to: Date,
  listed: (room: number | null | undefined, dayRest?: boolean) => number | undefined = () => undefined,
): { from: Date; to: Date } | null {
  const end = Math.min(+new Date(b.actual_end ?? b.end), +to)
  const first = Math.min(+new Date(b.start), ...(b.packages ?? []).map((p) => +new Date(p.created_at)))
  if (end <= first || earnedAt(b, new Date(end), listed) <= settled) return null
  let from = first
  if (earnedAt(b, new Date(first), listed) <= settled) {
    let lo = first
    let hi = end
    while (hi - lo > 30_000) {
      const mid = lo + (hi - lo) / 2
      if (earnedAt(b, new Date(mid), listed) <= settled) lo = mid
      else hi = mid
    }
    from = hi
  }
  return from < end ? { from: new Date(from), to: new Date(end) } : null
}


export const initials = (name: string | null | undefined) =>
  (name ?? '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('')

/** Where a report's client name links — branch staff land on the client's
 *  portal (receptionist's Clients, manager's Guest history). Company roles
 *  have no portal, so their cells stay plain text. */
export const clientDest = (me: Employee, key: string | null | undefined) =>
  key && isBranchRole(me.role) ? `${clientPath(me)}/${encodeURIComponent(key)}` : null

/** Where a report's room name links — the receptionist's live availability
 *  board, the manager/admin's room list — scrolled to and ringing the room
 *  via `?highlight`. Other roles get plain text. */
export const roomDest = (me: Employee, roomId: number | null | undefined) => {
  if (roomId == null) return null
  if (me.role === 'branch_receptionist') return `${homePath(me)}/room-availability?highlight=${roomId}`
  if (me.role === 'branch_manager' || me.role === 'admin') return `${homePath(me)}/room-management?highlight=${roomId}`
  return null
}

/** Where a report's voucher/referral links — the receptionist lands on the
 *  vouchers page, everyone else on the referral report — scrolled to and
 *  ringing the row via `?highlight`. */
export const referralDest = (me: Employee, id: number | null | undefined) =>
  id == null
    ? null
    : me.role === 'branch_receptionist'
      ? `${homePath(me)}/referrals?highlight=${id}`
      : `${homePath(me)}/reports/referrals?highlight=${id}`

/** A referrer's voucher key — the last nine digits of their phone when one's
 *  on file, else their lowered name — the same prefix convention client keys
 *  use (`ph:…`, `nm:…`). */
export const referrerKey = (r: { referrer_name: string; referrer_phone: string }) => {
  const d = (r.referrer_phone ?? '').replace(/\D/g, '')
  if (d.length >= 7) return `ph:${d.slice(-9)}`
  const n = (r.referrer_name ?? '').trim().toLowerCase()
  return n ? `nm:${n}` : null
}

/** Where a report's referrer name links — the referrer's own page, listing
 *  every voucher they earned and the payouts handed to them. */
export const referrerDest = (me: Employee, r: { referrer_name: string; referrer_phone: string }) => {
  const key = referrerKey(r)
  return key == null
    ? null
    : me.role === 'branch_receptionist'
      ? `${homePath(me)}/referrals/${encodeURIComponent(key)}`
      : `${homePath(me)}/reports/referrals/${encodeURIComponent(key)}`
}

/** A report cell that opens its subject's own page when `to` resolves — plain
 *  text otherwise, so company roles keep readable cells they can't deep-link. */
export function CellLink({ to, className = '', title, children }: { to: string | null; className?: string; title?: string; children: ReactNode }) {
  return to
    ? <Link to={to} title={title} className={`underline-offset-2 hover:underline ${className}`}>{children}</Link>
    : <span className={className}>{children}</span>
}

/** Coloured amount for a ledger cell — muted dash when zero. */
export function money(v: number, hue: Hue) {
  return v
    ? <span className={`font-semibold ${TXT[hue]}`}>{fmt(v)}</span>
    : <span className="text-slate-300 dark:text-slate-600">—</span>
}
const moneyFmt = new Intl.NumberFormat('en-KE', { style: 'currency', currency: 'KES', maximumFractionDigits: 2 })
const fmt = (v: string | number) => moneyFmt.format(Number(v))

interface SessionWindow {
  start: string | null
  end: string | null
}

const sessionDT = (day: string, hm: string) => new Date(`${day}T${hm.slice(0, 5)}:00`)

/** A real session the picked days resolve to — e.g. the till window the
 *  receptionist actually held, as opposed to the configured template. `open`
 *  marks a session still running — `to` is a "now" snapshot, not its close. */
interface SessionSpan {
  from: Date
  to: Date
  open?: boolean
}

/** localStorage key of the report's date-range pick — like the session pick,
 *  one pick shared by every report page so the filter set on one report
 *  holds on the next. Scoped per employee and day, so a pick resets each
 *  morning back to today. */
const rangePickKey = (employee: number) => `report-range-pick:${employee}:${todayISO()}`

/** The persisted filter bar — the picker's mode and its fields plus the
 *  resolved days. `mode` stays loose (`string`) so a stored pick survives a
 *  mode list change; RangePanel validates it against RANGE_MODES. */
interface RangePick {
  mode?: string
  perFrom?: string
  perTo?: string
  month?: string
  year?: string
  fromD?: string
  toD?: string
}

const readRangePick = (employee: number): RangePick => {
  try {
    return (JSON.parse(localStorage.getItem(rangePickKey(employee)) ?? '{}') ?? {}) as RangePick
  } catch {
    return {}
  }
}

const writeRangePick = (employee: number, patch: RangePick) => {
  try {
    localStorage.setItem(rangePickKey(employee), JSON.stringify({ ...readRangePick(employee), ...patch }))
  } catch { /* storage blocked — the page's own state still filters */ }
}

/** The picked-day state backing `useRange` — hoisted a level so callers whose
 *  other queries bound by the same days can key off them before the session
 *  resolution below runs (the sessions fetch feeds `resolveSpan`, which the
 *  range needs — a plain useRange call can't expose its days early enough). */
export function useRangeDays(employee?: number) {
  const [fromD, setFromDState] = useState(() => (employee != null ? readRangePick(employee).fromD : undefined) ?? todayISO())
  const [toD, setToDState] = useState(() => (employee != null ? readRangePick(employee).toD : undefined) ?? todayISO())
  const setFromD = (d: string) => { setFromDState(d); if (employee != null) writeRangePick(employee, { fromD: d }) }
  const setToD = (d: string) => { setToDState(d); if (employee != null) writeRangePick(employee, { toD: d }) }
  return { fromD, toD, setFromD, setToD }
}

/** The shared from/to state the date-filtered list pages use (transaction and
 *  kiosk history — the reports themselves filter by registered session via
 *  `useReportRange`). With a branch shift window, a selected date means that
 *  shift session — clock-in through clock-out, rolling into the next day for
 *  overnight shifts — rather than midnight-to-midnight. `resolveSpan` can pin
 *  the picked days to real sessions instead of the template; its result wins
 *  when it resolves. Pass `employee` to persist the pick — the same range
 *  then opens on every page using it. `days` supplies the pick state when
 *  the caller hoisted it with `useRangeDays`. */
export function useRange(
  session?: SessionWindow | null,
  resolveSpan?: ((fromD: string, toD: string) => SessionSpan | null) | null,
  employee?: number,
  days?: ReturnType<typeof useRangeDays>,
) {
  const own = useRangeDays(employee)
  const { fromD, toD, setFromD, setToD } = days ?? own
  // Memoized so a session still open keeps one "now" bound — a fresh Date every
  // render would change the query params and refetch the report in a loop.
  const live = useMemo(() => resolveSpan?.(fromD, toD) ?? null, [resolveSpan, fromD, toD])
  const sessionOn = !!live || !!(session?.start && session?.end)
  const from = live?.from ?? (session?.start ? sessionDT(fromD, session.start) : new Date(`${fromD}T00:00:00`))
  const to = live?.to ?? (session?.end ? sessionDT(toD, session.end) : new Date(`${toD}T23:59:59.999`))
  if (!live && session?.start && session?.end && to <= sessionDT(toD, session.start)) to.setDate(to.getDate() + 1)
  const inRange = (iso: string) => {
    const d = new Date(iso)
    return d >= from && d <= to
  }
  const overlaps = (start: string, end: string) => new Date(start) < to && new Date(end) > from
  return { fromD, toD, setFromD, setToD, from, to, inRange, overlaps, sessionOn, live }
}

/** The sessions filter every report carries — `sessions` are the till
 *  sessions opened inside the picked period, `selected` narrows the report's
 *  window to one session's real bounds (null = All sessions). */
export interface SessionFilter {
  sessions: TillSession[]
  selected: number | null
  select: (id: number | null) => void
  /** The report's branch pick — company roles only; scopes the manager whose
   *  code can approve the report's paper trail. */
  branch?: number
}

/** localStorage keys of the report's two picks — one pick shared by every
 *  report page so the filter chosen on one report holds on the next. 'all' =
 *  All sessions / All staff, a number = one pick, absent = follow the
 *  defaults (the open session; a receptionist's own filings). */
const sessionPickKey = (employee: number) => `report-session-pick:${employee}`
const staffPickKey = (employee: number) => `report-staff-pick:${employee}`

/** The staff filter every report carries — `staff` are the members a record's
 *  `created_by` can name (shared desk accounts excluded server-side, since
 *  their filings land on the member whose code approved them), `selected`
 *  narrows every record to that member (null = All staff — the general
 *  overview). */
export interface StaffFilter {
  staff: TillStaffMember[]
  selected: number | null
  select: (id: number | null) => void
}

/** Local calendar date ("YYYY-MM-DD") of a stamp — slicing the ISO string
 *  would read its UTC date, which lags local time. */
export const isoDay = (iso: string | Date) => {
  const d = iso instanceof Date ? iso : new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Reports filter by the registered day sessions — the session menu IS the
 *  period: picking one narrows every figure to that session's open→close
 *  window, 'All sessions' covers them all. A receptionist's figures can be
 *  isolated inside the session with the staff pick — every record files
 *  under the member whose staff code approved it (`created_by`), so the
 *  same session reports per receptionist or as the whole-desk overview.
 *  Defaults: the open session (latest session when none is open); a
 *  personal receptionist defaults to their own filings, everyone else to
 *  All staff. `branch` scopes both lists for company roles. */
export function useReportRange(me: Employee, branch?: number) {
  const canReadSettings = isBranchRole(me.role) || (['admin', 'it_support'].includes(me.role) && !!branch)
  const profile = useApi(
    () => (canReadSettings ? bnb.myBranch(branch ? { branch } : {}) : Promise.resolve(null)),
    [canReadSettings, branch],
  )
  const tills = useApi(() => bnb.tills({ limit: 500, branch }), [branch])
  /** Registered sessions, oldest first — SessionMenu lists them newest-first. */
  const sessions = useMemo(
    () => [...(tills.data ?? [])].sort((a, b) => a.opened_at.localeCompare(b.opened_at)),
    [tills.data],
  )
  const pickKey = sessionPickKey(me.id)
  const [sessionId, setSessionId] = useState<number | null | undefined>(() => {
    const v = localStorage.getItem(pickKey)
    return v == null ? undefined : v === 'all' ? null : Number(v)
  })
  /** Until the user picks, the filter follows the live day — the open session
   *  when one's running, else the latest registered one. Picking any option —
   *  'All sessions' included — ends the follow. */
  const openSession = sessions.find((s) => !s.closed_at)
  const picked = sessionId === undefined ? (openSession ?? sessions.at(-1))?.id ?? null : sessionId
  const sel = sessions.find((s) => s.id === picked) ?? null
  const select = (id: number | null) => {
    setSessionId(id)
    localStorage.setItem(pickKey, id == null ? 'all' : String(id))
  }
  /** A stable "now" bound — an open session ends at now, but a fresh Date each
   *  render would change the query params and refetch the report in a loop.
   *  It re-stamps on a sessions refetch so freshly filed records stay inside. */
  // eslint-disable-next-line react-hooks/exhaustive-deps, react/purity
  const now = useMemo(() => new Date(), [tills.data, picked])
  /** The report's window — the picked session's own span; 'All sessions'
   *  spans the first open to now; no sessions falls back to today. */
  const from = sel ? new Date(sel.opened_at) : sessions.length ? new Date(sessions[0].opened_at) : new Date(`${todayISO()}T00:00:00`)
  const to = sel?.closed_at ? new Date(sel.closed_at) : now
  const inRange = (iso: string) => {
    const d = new Date(iso)
    return d >= from && d <= to
  }
  const overlaps = (start: string, end: string) => new Date(start) < to && new Date(end) > from
  const sessionFilter: SessionFilter = { sessions, selected: sel?.id ?? null, select, branch }
  /** The session's own staff — the members who filed records inside the
   *  picked session's window, each with their money-handled share for the
   *  printed participant line; 'All sessions' bounds the same figures to
   *  the report's window via from/to. */
  const staffApi = useApi(
    () =>
      bnb.tillStaff({
        ...(branch ? { branch } : {}),
        ...(sel ? { session: sel.id } : { from: from.toISOString(), to: to.toISOString() }),
      }),
    [branch, sel?.id, +from, +to],
  )
  /** Staff pick — persisted across report pages like the session pick. A
   *  personal receptionist defaults to their own filings; a shared desk or a
   *  manager starts on the whole-desk overview. */
  const staffKey = staffPickKey(me.id)
  const [staffId, setStaffId] = useState<number | null>(() => {
    const v = localStorage.getItem(staffKey)
    if (v != null) return v === 'all' ? null : Number(v)
    return me.role === 'branch_receptionist' && me.reception_of == null ? me.id : null
  })
  const selectStaff = (id: number | null) => {
    setStaffId(id)
    localStorage.setItem(staffKey, id == null ? 'all' : String(id))
  }
  const staffFilter: StaffFilter = { staff: staffApi.data ?? [], selected: staffId, select: selectStaff }
  /** Does a record's `created_by` pass the staff pick? Rows with no actor
   *  (system-generated) only show under All staff. */
  const forStaff = (createdBy: number | null | undefined) => staffId == null || createdBy === staffId
  /** The period the report actually covers — the bound session's own dates
   *  (an overnight till reads "5 Dec — 6 Dec", "5 Dec — now" while it runs). */
  const dmDate = (d: Date) => d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
  const rangeText = sel
    ? sel.closed_at && from.toDateString() === to.toDateString()
      ? dmDate(from)
      : `${dmDate(from)} — ${sel.closed_at ? dmDate(to) : 'now'}`
    : sessions.length
      ? `${dmDate(from)} — ${dmDate(to)}`
      : 'Today'
  const sessionLabel = sel ? 'Day session' : ''
  const staffName = staffFilter.staff.find((s) => s.id === staffId)?.full_name ?? null
  return {
    fromD: isoDay(from), toD: isoDay(to), from, to, inRange, overlaps,
    sessionFilter, staffFilter, forStaff, staffName,
    sessionLabel, rangeText, profile: profile.data, tillsApi: tills,
  }
}

type RangeMode = 'period' | 'month' | 'year'

const RANGE_MODES: { id: RangeMode; label: string }[] = [
  { id: 'period', label: 'Period' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
]

/** Last calendar day of a YYYY-MM month, as an ISO date. */
const monthEnd = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return `${m}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`
}

/** The period's till sessions as a compact chip menu — each row carries the
 *  session's real open→close window with dates (a live till reads "→ now"
 *  beside a pulsing dot), so overnight tills never look like they belong to
 *  a different day. Sessions list newest first. */
function SessionMenu({ t, filter }: { t: WorkspaceTheme; filter: SessionFilter }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  const dmy = (d: Date) => d.toLocaleDateString([], { day: 'numeric', month: 'short' })
  const hm = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  /** "6 Dec, 21:19 → 7 Dec, 00:08" — a running till ends at "now". */
  const span = (s: TillSession) => {
    const a = new Date(s.opened_at)
    const start = `${dmy(a)}, ${hm(a)}`
    if (!s.closed_at) return `${start} → now`
    const b = new Date(s.closed_at)
    return `${start} → ${dmy(b)}, ${hm(b)}`
  }
  const sel = filter.sessions.find((s) => s.id === filter.selected) ?? null
  const manyBranches = new Set(filter.sessions.map((s) => s.branch)).size > 1
  const list = [...filter.sessions].sort((a, b) => b.opened_at.localeCompare(a.opened_at))
  const liveDot = <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
  const liveBadge = (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
      <span className="size-1 animate-pulse rounded-full bg-emerald-500" /> Live
    </span>
  )
  return (
    <div ref={ref} className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex h-9 w-full items-center gap-1.5 px-2.5 text-sm outline-none transition focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
      >
        <Clock className={`size-3.5 shrink-0 ${t.muted}`} />
        <span className="min-w-0 flex-1 truncate text-left">
          {sel ? span(sel) : 'All sessions'}
          <span className={`text-[11px] ${t.muted}`}> · {sel ? 'day session' : filter.sessions.length}</span>
        </span>
        {sel && !sel.closed_at && liveDot}
        <ChevronDown className={`size-3.5 shrink-0 opacity-60 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="listbox"
            aria-label="Till session"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15 }}
            className={`absolute right-0 top-full z-30 mt-1 w-full min-w-72 max-w-[calc(100vw-3rem)] overflow-hidden shadow-xl ${t.radius} ${t.card}`}
          >
            <ul className="max-h-64 overflow-y-auto py-1">
              <li>
                <button
                  type="button"
                  role="option"
                  aria-selected={!sel}
                  onClick={() => { filter.select(null); setOpen(false) }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-slate-900/5 dark:hover:bg-white/5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">All sessions</span>
                    <span className={`block truncate text-[11px] ${t.muted}`}>{filter.sessions.length} session{filter.sessions.length === 1 ? '' : 's'} on record</span>
                  </span>
                  {!sel && <Check className="size-3.5 shrink-0" />}
                </button>
              </li>
              <li aria-hidden className={`mx-3 my-1 border-t ${GRID}`} />
              {list.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={s.id === filter.selected}
                    onClick={() => { filter.select(s.id); setOpen(false) }}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-slate-900/5 dark:hover:bg-white/5"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium">{span(s)}</span>
                        {!s.closed_at && liveBadge}
                      </span>
                      <span className={`block truncate text-[11px] ${t.muted}`}>
                        {manyBranches && s.branch_name ? s.branch_name : 'Day session'}
                      </span>
                    </span>
                    {s.id === filter.selected && <Check className="size-3.5 shrink-0" />}
                  </button>
                </li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** The staff pick as a compact chip menu — mirrors SessionMenu. 'All staff'
 *  keeps the whole-desk overview; a member narrows every record to their
 *  filings (`created_by`). */
function StaffMenu({ t, filter, inSession }: { t: WorkspaceTheme; filter: StaffFilter; inSession?: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  const sel = filter.staff.find((s) => s.id === filter.selected) ?? null
  const selLabel = sel ? sel.full_name : filter.selected != null ? 'Former member' : 'All staff'
  return (
    <div ref={ref} className="relative min-w-0 flex-1 sm:w-56 sm:flex-none">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex h-9 w-full items-center gap-1.5 px-2.5 text-sm outline-none transition focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
      >
        <User className={`size-3.5 shrink-0 ${t.muted}`} />
        <span className="min-w-0 flex-1 truncate text-left">
          {selLabel}
          <span className={`text-[11px] ${t.muted}`}> · {sel ? sel.role_label : filter.staff.length}</span>
        </span>
        <ChevronDown className={`size-3.5 shrink-0 opacity-60 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="listbox"
            aria-label="Staff member"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15 }}
            className={`absolute right-0 top-full z-30 mt-1 w-full min-w-64 max-w-[calc(100vw-3rem)] overflow-hidden shadow-xl ${t.radius} ${t.card}`}
          >
            <ul className="max-h-64 overflow-y-auto py-1">
              <li>
                <button
                  type="button"
                  role="option"
                  aria-selected={!sel && filter.selected == null}
                  onClick={() => { filter.select(null); setOpen(false) }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-slate-900/5 dark:hover:bg-white/5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">All staff</span>
                    <span className={`block truncate text-[11px] ${t.muted}`}>{inSession ? 'Everyone who filed in this session' : 'Whole-desk overview — every member\'s filings'}</span>
                  </span>
                  {filter.selected == null && <Check className="size-3.5 shrink-0" />}
                </button>
              </li>
              <li aria-hidden className={`mx-3 my-1 border-t ${GRID}`} />
              {filter.staff.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={s.id === filter.selected}
                    onClick={() => { filter.select(s.id); setOpen(false) }}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-slate-900/5 dark:hover:bg-white/5"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="truncate text-[13px] font-medium">{s.full_name}</span>
                      <span className={`block truncate text-[11px] ${t.muted}`}>{s.role_label}</span>
                    </span>
                    {s.id === filter.selected && <Check className="size-3.5 shrink-0" />}
                  </button>
                </li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** Report banner + period picker + Print/PDF — the single compact header
 *  card on every report. `item` supplies the banner's icon, label and blurb. */
export function RangePanel({ t, fromD, toD, setFromD, setToD, onPrint, onRefresh, ready, title, me, item, allowFuture, sessionLabel, rangeText, sessionFilter, staffFilter, landscape, participants }: {
  t: WorkspaceTheme
  fromD: string
  toD: string
  setFromD?: (d: string) => void
  setToD?: (d: string) => void
  ready: boolean
  /** Document title used on the printed letterhead and the PDF header. */
  title: string
  me?: Employee
  /** Nav item — supplies the banner icon, label and blurb. */
  item?: NavItem
  /** Reports look back — pages listing bookings also look ahead, so their
   *  pickers don't cap at today and the year list runs two years forward. */
  allowFuture?: boolean
  /** Optional session-window label when reports are shift-based. */
  sessionLabel?: string
  /** The covered period's text — the bound session's own dates when one's
   *  picked; falls back to the picked days when absent. */
  rangeText?: string
  /** Registered till sessions — the open session is the default; picking one
   *  narrows the report to that session's window. Its presence switches the
   *  panel to report mode: sessions (plus the staff pick) replace the date
   *  range picker entirely. */
  sessionFilter?: SessionFilter
  /** The branch's desk members — picking one narrows every record to that
   *  member's filings (`created_by`), null keeps the whole-desk overview. */
  staffFilter?: StaffFilter
  /** Wide ledgers download their PDF in landscape so the columns fit. */
  landscape?: boolean
  /** The report's participants with each one's money-handled share — printed
   *  bold under the title. Session reports derive it from the staff pick's
   *  figures; reports outside that flow (kiosk, transactions) supply it. */
  participants?: ReportParticipant[]
  /** Intercepts the Print button — receives the resolved doc meta so the
   *  page can ask extra questions (e.g. what to print) before printing. */
  onPrint?: (doc: ReportDocMeta) => void
  /** Re-pulls the report's queries — repeat opens within a freshness window
   *  can reuse shared results, so this is the guaranteed-live control. */
  onRefresh?: () => void
}) {
  const [pdfBusy, setPdfBusy] = useState(false)
  /** The pick left by whichever report was open last — mode and each mode's
   *  field restore from it so the filter bar looks identical page to page. */
  const [pick] = useState<RangePick>(() => (me ? readRangePick(me.id) : {}))
  const [mode, setMode] = useState<RangeMode>(() =>
    RANGE_MODES.some((m) => m.id === pick.mode) ? (pick.mode as RangeMode) : 'period')
  const [perFrom, setPerFrom] = useState(pick.perFrom || fromD)
  const [perTo, setPerTo] = useState(pick.perTo || toD)
  const [month, setMonth] = useState(() => pick.month || todayISO().slice(0, 7))
  const [year, setYear] = useState(() => pick.year || todayISO().slice(0, 4))
  /** Keep the picker's fields on record alongside the resolved days (the
   *  range hook writes `fromD`/`toD` itself) — every report page reads the
   *  same pick, so a filter set once holds everywhere. */
  useEffect(() => {
    if (me) writeRangePick(me.id, { mode, perFrom, perTo, month, year })
  }, [me, mode, perFrom, perTo, month, year])
  const years = useMemo(
    () => Array.from({ length: allowFuture ? 14 : 12 }, (_, i) => Number(todayISO().slice(0, 4)) + (allowFuture ? 2 : 0) - i),
    [allowFuture],
  )
  /** The session bound to the report — its own dates drive the date filter
   *  (and the printed period): a till running overnight reads "5 Dec — 6 Dec",
   *  not just the picked day. */
  const selSession = sessionFilter?.sessions.find((s) => s.id === sessionFilter.selected) ?? null
  const sessionMode = !!sessionFilter
  /** The picked member's name rides the printed header — a per-member paper
   *  shows whose filings it reports. */
  const selStaff = staffFilter?.staff.find((s) => s.id === staffFilter.selected)?.full_name ?? null
  const docLabel = [sessionLabel, selStaff && `by ${selStaff}`].filter(Boolean).join(' · ') || undefined
  /** The participant strip under the printed title — a picked member is the
   *  report's only contributor; otherwise every member who filed in the
   *  window, each with their share of the money it handled. */
  const crew: ReportParticipant[] | undefined =
    participants ??
    (!staffFilter
      ? undefined
      : staffFilter.selected != null
        ? selStaff
          ? [{ name: selStaff, pct: 100 }]
          : undefined
        : (() => {
            const filers = staffFilter.staff.filter((s) => s.records > 0 || Number(s.contribution) > 0)
            const moneyTotal = filers.reduce((n, s) => n + Number(s.contribution), 0)
            return filers.length
              ? [...filers]
                  .sort((a, b) => Number(b.contribution) - Number(a.contribution))
                  .map((s) => ({ name: s.full_name, pct: moneyTotal > 0 ? (Number(s.contribution) / moneyTotal) * 100 : 0 }))
              : undefined
          })())
  const doc = selSession
    ? { title, fromD: isoDay(selSession.opened_at), toD: selSession.closed_at ? isoDay(selSession.closed_at) : todayISO(), me, landscape, session: docLabel, participants: crew }
    : { title, fromD, toD, me, landscape, session: docLabel, participants: crew }
  /** Print, Download and Share each offer the branch manager's optional
   *  sign-off — clicking one opens the code prompt; a verified code rides
   *  the doc meta and prints as the APPROVED stamp at the paper's top-right
   *  corner, and skipping it runs the action with no stamp. */
  const [gate, setGate] = useState<{ verb: string; run: (approval?: ReportApproval) => void } | null>(null)
  const requestApproval = (verb: string, run: (doc: ReportDocMeta) => void) =>
    setGate({ verb, run: (approval) => run(approval ? { ...doc, approval } : doc) })
  const pdfDoc = (d: ReportDocMeta) => {
    setPdfBusy(true)
    downloadReportPdf(d)
      .catch(() => window.alert('Could not generate the PDF. Please try again.'))
      .finally(() => setPdfBusy(false))
  }
  /** Share runs the same build as Download — one spinner for both so the
   *  staged render never overlaps itself. */
  const sharePdfDoc = (d: ReportDocMeta) => {
    setPdfBusy(true)
    shareReportPdf(d)
      .catch(() => window.alert('Could not generate the PDF. Please try again.'))
      .finally(() => setPdfBusy(false))
  }
  const applyPeriod = (f: string, e: string) => { setPerFrom(f); setPerTo(e); setFromD?.(f); setToD?.(e) }
  const applyMonth = (m: string) => { setMonth(m); setFromD?.(`${m}-01`); setToD?.(monthEnd(m)) }
  const applyYear = (y: string) => { setYear(y); setFromD?.(`${y}-01-01`); setToD?.(`${y}-12-31`) }
  const choose = (m: RangeMode) => {
    setMode(m)
    if (m === 'period') applyPeriod(perFrom, perTo)
    else if (m === 'month') applyMonth(month)
    else applyYear(year)
  }
  /** The mode's fields are a draft — the report keeps the current range
   *  until Apply commits them, so mid-edit typing never refetches. */
  const draft: [string, string] =
    mode === 'period'
      ? [perFrom, perTo]
      : mode === 'month'
        ? [`${month}-01`, monthEnd(month)]
        : [`${year}-01-01`, `${year}-12-31`]
  const pending = draft[0] !== fromD || draft[1] !== toD
  const draftOk = Boolean(draft[0] && draft[1]) && draft[0] <= draft[1]
  const applyDraft = () => { setFromD?.(draft[0]); setToD?.(draft[1]) }
  const draftKey = (e: { key: string }) => { if (e.key === 'Enter' && pending && draftOk) applyDraft() }
  const lbl = `text-[11px] font-medium ${t.muted}`
  const field = `h-9 w-full bg-transparent px-2.5 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring} [color-scheme:light] dark:[color-scheme:dark]`
  /** The date filter's text — the bound session's own dates when one's
   *  picked (the hook hands them down as `rangeText`); otherwise the picked
   *  period itself. */
  const range = rangeText ?? (fromD === toD ? formatDate(fromD) : `${formatDate(fromD)} — ${formatDate(toD)}`)
  const Icon = item?.icon
  return (
    <div data-report-toolbar>
      <section className={`p-3.5 sm:p-4 ${t.radius} ${t.card}`}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-center gap-3">
            {Icon && (
              <span className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
                <Icon className="size-4" />
              </span>
            )}
            <div className="min-w-0">
              <h3 className={`text-sm sm:text-base ${t.heading}`}>{item?.label ?? 'Report period'}</h3>
              {item?.description && <p className={`truncate text-[11px] ${t.muted}`}>{item.description}</p>}
            </div>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            {onRefresh && (
              <Button t={t} variant="ghost" className="flex-1 sm:flex-none" onClick={onRefresh} disabled={!ready} title="Refresh with the latest figures">
                <RefreshCw className="size-3.5" /> Refresh
              </Button>
            )}
            <Button
              t={t} variant="ghost" className="flex-1 sm:flex-none" disabled={!ready}
              onClick={() => requestApproval('Print', (d) => (onPrint ? onPrint(d) : void printReport(d)))}
              title="Print this report — a manager's code adds the APPROVED stamp"
            >
              <Printer className="size-3.5" /> Print
            </Button>
            <Button
              t={t} variant="ghost" className="flex-1 sm:flex-none" busy={pdfBusy} disabled={!ready || pdfBusy}
              onClick={() => requestApproval('Download', pdfDoc)}
              title="Download this report as a PDF — a manager's code adds the APPROVED stamp"
            >
              <FileDown className="size-3.5" /> Download PDF
            </Button>
            <Button
              t={t} variant="ghost" className="flex-1 sm:flex-none" busy={pdfBusy} disabled={!ready || pdfBusy}
              onClick={() => requestApproval('Share', sharePdfDoc)}
              title="Share this report as a PDF file — a manager's code adds the APPROVED stamp"
            >
              <Share2 className="size-3.5" /> Share PDF
            </Button>
          </div>
        </div>
        <div className={`mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t ${GRID} pt-3`}>
          {!sessionMode && (
          <>
          <div className="flex flex-wrap gap-1">
            {RANGE_MODES.map((m) => (
              <button
                key={m.id} type="button" onClick={() => choose(m.id)}
                className={`h-8 px-2.5 text-[11px] font-semibold transition ${t.radius} ${mode === m.id ? t.brandMark : `${t.chip} hover:brightness-95 dark:hover:brightness-125`}`}
              >
                {m.label}
              </button>
            ))}
          </div>
          {mode === 'period' && (
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <label className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none">
                <span className={lbl}>From</span>
                <input
                  type="date" value={perFrom} max={perTo} onChange={(e) => setPerFrom(e.target.value || perFrom)} onKeyDown={draftKey}
                  className={`${field} sm:w-40`}
                />
              </label>
              <label className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none">
                <span className={lbl}>To</span>
                <input
                  type="date" value={perTo} min={perFrom} max={allowFuture ? undefined : todayISO()} onChange={(e) => setPerTo(e.target.value || perTo)} onKeyDown={draftKey}
                  className={`${field} sm:w-40`}
                />
              </label>
            </div>
          )}
          {mode === 'month' && (
            <label className="flex w-full items-center gap-1.5 sm:w-auto">
              <span className={lbl}>Month</span>
              <input
                type="month" value={month} max={allowFuture ? undefined : todayISO().slice(0, 7)} onChange={(e) => setMonth(e.target.value || month)} onKeyDown={draftKey}
                className={`${field} sm:w-40`}
              />
            </label>
          )}
          {mode === 'year' && (
            <label className="flex w-full items-center gap-1.5 sm:w-auto">
              <span className={lbl}>Year</span>
              <select
                value={year} onChange={(e) => setYear(e.target.value)}
                className={`${field} sm:w-28 [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`}
              >
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
          )}
          <Button
            t={t}
            onClick={applyDraft}
            disabled={!pending || !draftOk}
            title={pending ? 'Update the report for the picked range' : 'The report already shows this range'}
          >
            Apply
          </Button>
          </>
          )}
          {sessionMode && (
            <>
              {sessionFilter.sessions.length > 0 && (
                <div className="flex w-full items-center gap-1.5 sm:w-auto">
                  <span className={lbl}>Session</span>
                  <SessionMenu t={t} filter={sessionFilter} />
                </div>
              )}
              {staffFilter && (
                <div className="flex w-full items-center gap-1.5 sm:w-auto">
                  <span className={lbl}>Staff</span>
                  <StaffMenu t={t} filter={staffFilter} inSession={!!sessionFilter?.selected} />
                </div>
              )}
            </>
          )}
          <span className={`ml-auto text-[11px] font-medium ${t.muted}`}>{range}{sessionLabel ? ` · ${sessionLabel}` : ''}{selStaff ? ` · ${selStaff}` : ''}</span>
        </div>
      </section>
      <AnimatePresence>
        {gate && (
          <ManagerApprovalPrompt
            t={t}
            branch={sessionFilter?.branch}
            verb={gate.verb}
            onApproved={(approval) => {
              const run = gate.run
              setGate(null)
              run(approval)
            }}
            onSkip={() => {
              const run = gate.run
              setGate(null)
              run()
            }}
            onCancel={() => setGate(null)}
          />
        )}
      </AnimatePresence>
    </div>
  )
}

/** The manager's optional sign-off on a report's paper trail — Print,
 *  Download and Share offer the branch manager's 6-digit code prompt. A
 *  verified code runs the action wearing their APPROVED stamp; skipping the
 *  prompt runs it unstamped. */
function ManagerApprovalPrompt({ t, branch, verb, onApproved, onSkip, onCancel }: {
  t: WorkspaceTheme
  branch?: number
  /** The pending action's verb — the skip path reads "{verb} without
   *  approval" ("Print without approval"). */
  verb: string
  onApproved: (approval: ReportApproval) => void
  /** Runs the action with no stamp — the approval is optional. */
  onSkip: () => void
  onCancel: () => void
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = /^\d{6}$/.test(code)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  async function submit(c: string) {
    if (busy || !/^\d{6}$/.test(c)) return
    setBusy(true)
    setError('')
    try {
      const r = await bnb.approveReport(c, branch)
      onApproved({ by: r.approved_by, at: stamp(r.approved_at), branch: r.branch_name ?? undefined })
    } catch (e) {
      const parsed = parseApiError(e)
      setError(parsed.fields.code ?? parsed.message)
      setCode('')
      setBusy(false)
    }
  }

  return createPortal(
    <motion.div
      className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onCancel} className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm" />
      <motion.form
        onSubmit={(e) => { e.preventDefault(); void submit(code) }}
        role="dialog" aria-modal="true" aria-label="Optional manager approval"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-sm flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <ShieldCheck className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Manager approval</h3>
              <p className={`text-xs ${t.muted}`}>A branch manager's 6-digit code stamps the report APPROVED — optional.</p>
            </div>
          </div>
          <button type="button" onClick={onCancel} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="px-5 py-6">
          <PinField
            t={t} value={code} error={error}
            onChange={(c) => { setCode(c); if (error) setError('') }}
            onComplete={(c) => void submit(c)}
            label="Branch manager's 6-digit code"
          />
          {busy && <p className={`mt-3 text-center text-[11px] ${t.muted}`}>Verifying the code…</p>}
        </div>

        <footer className="border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <div className="flex flex-wrap justify-end gap-2">
            <Button t={t} variant="ghost" onClick={onCancel}>Cancel</Button>
            <Button t={t} variant="ghost" onClick={onSkip} disabled={busy}>{verb} without approval</Button>
            <Button t={t} type="submit" busy={busy} disabled={!ready}>
              <ShieldCheck className="size-3.5" /> Approve report
            </Button>
          </div>
        </footer>
      </motion.form>
    </motion.div>,
    document.body,
  )
}

/** Dark banner at the top of a report sheet — title, subtitle, optional right block. */
export function SheetHead({ icon: Icon, title, sub, right, className = '' }: { icon: LucideIcon; title: ReactNode; sub: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div data-sheet-head className={`flex flex-wrap items-center justify-between gap-3 bg-slate-800 px-4 py-3.5 text-white sm:px-5 dark:bg-slate-900 ${className}`}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-white/10">
          <Icon className="size-5" />
        </span>
        <div className="min-w-0">
          <h2 className="break-words text-sm font-bold uppercase tracking-wider sm:text-base">{title}</h2>
          <p className="break-words text-[11px] text-white/60">{sub}</p>
        </div>
      </div>
      {right}
    </div>
  )
}

/** The card frame a report sheet lives inside. */
export function SheetFrame({ t, children, className = '' }: { t: WorkspaceTheme; children: ReactNode; className?: string }) {
  /* overflow-clip (unlike hidden) doesn't become a scroll container, so a
   *  sticky SheetHead can float while the page scrolls. */
  return <section data-report-sheet className={`overflow-clip ${t.radius} ${t.card} ${className}`}>{children}</section>
}

/** Horizontal scroll box for report tables. A wide table's own scrollbar sits
 *  at the bottom of the table — below the fold on a tall report — so while the
 *  table is on screen but its scrollbar isn't, a synced scrollbar is pinned to
 *  the bottom of the viewport (above the mobile nav).
 *
 *  `floatHead` turns the box itself into a sticky element pinned under the
 *  sheet's banner, inside a wrapper sized to the table's unscrolled height —
 *  so a page scroll holds the whole box in place while the rows scroll
 *  natively inside it, the header cells pin at the box's top edge, and the
 *  box releases exactly when the last row is reached. Every float is
 *  position:sticky, so scrolling stays smooth — no JS translation
 *  chasing the compositor a frame behind. */
export function TableScroll({ children, className = '', floatHead = false }: { children: ReactNode; className?: string; floatHead?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const wasFloat = useRef(false)
  const [float, setFloat] = useState(false)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const update = () => {
      const r = el.getBoundingClientRect()
      const left = Math.max(0, r.left)
      /** Pin line = app header + sheet banner heights, measured from layout
       *  (offsetHeight ignores their own sticky offsets, so it never drifts).
       *  The box fills the rest of the viewport (minus the mobile nav bar).
       *  The wrapper gives the pin only the table's UNSCROLLED slack —
       *  scrollHeight minus what the box has already scrolled — so the box
       *  releases the moment inside + page scroll together reach the last
       *  row. Sizing it to the full height made the page scroll the whole
       *  table a second time behind a frozen box. */
      if (floatHead && wrap.current) {
        const head = el.closest('[data-report-sheet]')?.querySelector('[data-sheet-head]') as HTMLElement | null
        const topPx = (document.querySelector('header')?.offsetHeight ?? 0) + (head?.offsetHeight ?? 0)
        const space = window.innerHeight - topPx - (window.innerWidth < 768 ? 72 : 0)
        el.style.top = `${topPx}px`
        el.style.height = `${Math.min(space, el.scrollHeight)}px`
        wrap.current.style.height = `${el.scrollHeight - el.scrollTop}px`
      }
      const show = el.scrollWidth > el.clientWidth + 1 && r.top < window.innerHeight && r.bottom > window.innerHeight + 4
      setFloat(show)
      if (track.current) track.current.style.width = `${el.scrollWidth}px`
      if (bar.current) {
        bar.current.style.left = `${left}px`
        bar.current.style.width = `${Math.min(r.width, window.innerWidth - left)}px`
        // Sync only when the bar appears — the capture-phase window scroll
        // listener fires before the bar's own scroll handler, so resetting
        // here would rewind every drag back to the table's old position.
        if (show && !wasFloat.current) bar.current.scrollLeft = el.scrollLeft
      }
      wasFloat.current = show
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      ro.disconnect()
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [floatHead])

  const scrollBox = (
    <div
      ref={box}
      className={`${floatHead ? 'sticky overflow-y-auto' : ''} overflow-x-auto ${className}`}
      onScroll={(e) => { if (bar.current) bar.current.scrollLeft = e.currentTarget.scrollLeft }}
    >
      {children}
    </div>
  )

  return (
    <>
      {floatHead ? <div ref={wrap} className="sheet-wrap">{scrollBox}</div> : scrollBox}
      {/* Portal — themed cards use backdrop-blur and the page wrapper animates
       *  a transform, both of which would trap `position: fixed` inside the
       *  card and clip it via overflow-hidden. Mounting on <body> keeps the
       *  bar anchored to the real viewport. */}
      {createPortal(
        <div
          ref={bar}
          aria-hidden
          onScroll={(e) => { if (box.current) box.current.scrollLeft = e.currentTarget.scrollLeft }}
          className={`fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 h-4 overflow-y-hidden md:bottom-0 print:hidden ${float ? 'overflow-x-auto' : 'hidden'}`}
        >
          <div ref={track} className="h-px" />
        </div>,
        document.body,
      )}
    </>
  )
}

/** A report table keeps its dense list format on every screen size — on
 *  phones it scrolls sideways inside TableScroll, whose synced scrollbar pins
 *  to the bottom of the viewport while the table is on screen. */
export function ListTable({ children, className = '', floatHead = false }: { children: ReactElement; className?: string; floatHead?: boolean }) {
  return <TableScroll className={className} floatHead={floatHead}>{children}</TableScroll>
}

/** A corrected payment field → its label and display format. `changes` stores
 *  raw display strings; dates and money get the report's own format, a channel
 *  code its label. */
const CHANGE_LABEL: Record<string, string> = {
  amount: 'Amount', method: 'Channel', reference: 'Reference',
  note: 'Note', paid_at: 'Time paid', created_at: 'Recorded',
}
const METHOD_NAME: Record<string, string> = {
  mpesa: 'M-Pesa', cash: 'Cash', visa: 'Visa', bank: 'Bank transfer',
  other: 'Other', later: 'Pay later', voucher: 'Voucher',
}
const changeValue = (field: string, v: string | null) => {
  if (v == null || v === '') return '—'
  if (field === 'amount') return formatMoney(v)
  if (field === 'method') return METHOD_NAME[v] ?? v
  if (field === 'paid_at' || field === 'created_at') return fmtDT(v)
  return v
}

/** Payment corrections made inside the period — money records rewritten by
 *  hand. A correction re-files the payment's money on the edit day, so the
 *  strip lands beside the very amounts it moved. `rows` comes from
 *  `bnb.paymentCorrections`, already bounded by the report's window. */
export function CorrectionsPanel({ t, me, rows, multi = false }: {
  t: WorkspaceTheme
  me: Employee
  rows: PaymentCorrection[]
  /** Company-wide view — rows name their branch. */
  multi?: boolean
}) {
  if (!rows.length) return null
  const dash = <span className="text-slate-300 dark:text-slate-600">—</span>
  return (
    <>
      <p className={`border-t ${GRID} ${TXT.amber} ${BAND.amber} px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider`}>
        Payment corrections in this period · {rows.length}
      </p>
      <ListTable>
        <table className="sticky-col-3 w-full min-w-[56rem] border-collapse text-left text-[11px]">
          <thead>
            <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
              <th className={`${TH} w-8 text-center ${t.muted}`}>#</th>
              <th className={`${TH} ${t.muted}`}>Corrected</th>
              <th className={`${TH} ${t.muted}`}>Guest</th>
              <th className={`${TH} ${t.muted}`}>Room</th>
              <th className={`${TH} ${t.muted}`}>Payment</th>
              <th className={`${TH} ${t.muted}`}>Change</th>
              <th className={`${TH} ${t.muted}`}>Reason · by</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c, i) => (
              <tr key={c.id} className="odd:bg-slate-50/70 dark:odd:bg-white/[0.02]">
                <td className={`${TD} text-center font-semibold ${t.muted}`}>{i + 1}</td>
                <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(c.created_at)}</td>
                <td className={`${TD} text-xs font-semibold`}>
                  <CellLink to={clientDest(me, c.ckey)} title="Open client portal">{c.guest_name}</CellLink>
                </td>
                <td className={`${TD} font-medium`}>
                  <CellLink to={roomDest(me, c.room)} title="Open room">{c.room_name ?? dash}</CellLink>
                  {multi && <span className={`block text-[10px] font-normal ${t.muted}`}>{c.branch_name}</span>}
                </td>
                <td className={`${TD} whitespace-nowrap`}>
                  <span className="font-mono">{c.receipt_number || dash}</span>
                  <span className={`block text-[10px] ${t.muted}`}>{c.method_label} · {formatMoney(c.amount)}</span>
                </td>
                <td className={TD}>
                  {Object.entries(c.changes).map(([field, [old, nw]]) => (
                    <span key={field} className="block whitespace-nowrap">
                      <span className={`font-medium ${TXT.amber}`}>{CHANGE_LABEL[field] ?? field}</span>{' '}
                      <span className={t.muted}>{changeValue(field, old)} → {changeValue(field, nw)}</span>
                    </span>
                  ))}
                  <span className={`block text-[10px] ${t.muted}`}>money files under {fmtD(c.paid_at ?? c.payment_created)}</span>
                </td>
                <td className={`${TD} ${t.muted}`}>
                  <span className="italic">{c.reason || '—'}</span>
                  {c.corrected_by_name && <span className="block text-[10px]">by {c.corrected_by_name}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ListTable>
    </>
  )
}

/** Shows the real error instead of blanking the whole app when a report render throws. */
export class SheetBoundary extends Component<{ t: WorkspaceTheme; children: ReactNode }, { error: string }> {
  state = { error: '' }
  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <Panel t={this.props.t}>
        <div className="flex items-start gap-3 text-sm">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-rose-500" />
          <div>
            <p className="font-semibold">The report failed to render</p>
            <p className={`mt-1 font-mono text-xs ${this.props.t.muted}`}>{this.state.error}</p>
          </div>
        </div>
      </Panel>
    )
  }
}
