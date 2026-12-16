import { AnimatePresence, motion } from 'framer-motion'
import { createPortal } from 'react-dom'
import { AlarmClock, ArrowLeft, Bell, Calculator, ChevronDown, Clock, DoorClosed, Download, LayoutDashboard, LogIn, LogOut, Menu, MoreHorizontal, Plus, RefreshCw, UserCircle, X, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTheme } from '../../context/ThemeContext'
import { ThemeToggle } from '../ThemeToggle'
import { parseApiError, type Employee } from '../../lib/api'
import { bnb, methodOn, TILL_CHANGED, useBranchProfile, type Booking, type TillSession } from '../../lib/bnb'
import { formatMoney, hr, useApi, type ClockAction } from '../../lib/hr'
import { Flash, Loading } from '../hr/ui'
import { CloseTillDialog, OpenTillDialog } from '../../pages/accounts/Counter'
import { Dialog, DialogFooter } from '../../pages/accounts/Dialog'
import { chime, fmtTime, useCheckoutNoticeWatcher, useDeskNotices, type DeskNotice } from '../../lib/notifications'
import { dayBound, elapsed, fmtT, useNow, usePoll } from '../../lib/time'
import { PROFILE_ITEM, type NavItem, type Workspace } from '../../lib/workspaces'
import { isBranchRole, isDeskAccount } from '../../lib/roles'
import { InstallAppButton } from '../InstallApp'
import { OfflineBanner } from '../OfflineBanner'
import { Avatar } from './Avatar'
import { ClearRequestNags } from './ClearRequestNags'
import { DepartureNags } from './DepartureNags'
import { StaffCodeGate } from './StaffCodeGate'

/** An in-page section the sidebar links to by anchor — the client portal's
 *  sections replace the nav links while a portal is open. */
export interface SidebarAnchor {
  id: string
  label: string
  icon: LucideIcon
  /** A route target instead of an in-page `#id` — the portal's back-out link. */
  to?: string
}

/** Nav links gated on a branch payment channel stay hidden until the profile
 *  says it's on — company roles report across branches, so they see every
 *  link. A null profile (still loading, or no branch settings) hides the
 *  gated links rather than flashing them. */
function useVisibleItems(items: NavItem[], user: Employee): NavItem[] {
  const profile = useBranchProfile().data
  return items.filter((i) => !i.channel || !isBranchRole(user.role) || (profile != null && methodOn(profile, i.channel)))
}

interface Props {
  workspace: Workspace
  user: Employee
  basePath: string
  active: NavItem
  /** Set when inside a section that has its own sub-pages. */
  module?: NavItem
  /** Set on account pages (profile, settings) outside the workspace nav. */
  account?: boolean
  /** Set on a module's sub-pages — the sidebar then shows only the back
   *  link, since nav links live on the module's landing page. */
  hideLinks?: boolean
  /** Anchor links into the page's own sections — they take over the sidebar's
   *  link list when set (client portal sections). */
  anchors?: SidebarAnchor[]
  onLogout: () => void
  children: ReactNode
}

const YEAR = new Date().getFullYear()

const href = (basePath: string, item: NavItem) => (item.slug ? `${basePath}/${item.slug}` : basePath)

function BrandMark({ workspace, basePath, compact }: { workspace: Workspace; basePath: string; compact?: boolean }) {
  const t = workspace.theme
  return (
    <Link to={basePath} className="group flex items-center gap-3">
      <span className={`grid size-10 shrink-0 place-items-center rounded-xl transition-transform duration-300 group-hover:rotate-6 ${t.brandMark}`}>
        <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
          <path d="M3 11.2 12 3l9 8.2V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z" />
        </svg>
      </span>
      <span className={`leading-tight ${compact ? 'md:max-lg:hidden' : ''}`}>
        <span className={`block text-lg font-semibold tracking-tight ${t.brandText}`}>Haven Stays</span>
        <span className={`block text-[10px] font-medium uppercase tracking-[0.25em] ${t.brandSub}`}>{t.name}</span>
      </span>
    </Link>
  )
}

function NavLinks({ workspace, items, basePath, active, rail, onNavigate }: {
  workspace: Workspace
  items: NavItem[]
  basePath: string
  active: NavItem
  rail?: boolean
  onNavigate?: () => void
}) {
  const t = workspace.theme
  return (
    <nav className="flex flex-col gap-1.5">
      {items.filter((item) => !item.hidden).map((item, i) => {
        const isActive = item.slug === active.slug
        return (
          <motion.div
            key={`${basePath}/${item.slug}`}
            initial={{ opacity: 0, x: -12 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.05 + i * 0.04, duration: 0.35 }}
          >
            <Link
              to={href(basePath, item)}
              onClick={onNavigate}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative flex items-center gap-3 px-3 py-2.5 text-sm transition-all duration-200 ${t.radius} ${
                rail ? 'md:max-lg:justify-center md:max-lg:px-0' : ''
              } ${isActive ? t.navActive : t.navIdle}`}
            >
              <item.icon className="size-[18px] shrink-0" />
              <span className={rail ? 'md:max-lg:hidden' : ''}>{item.label}</span>
              {rail && (
                <span className="pointer-events-none absolute left-full z-50 ml-3 hidden whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 font-sans text-xs font-medium text-white shadow-xl md:max-lg:group-hover:block">
                  {item.label}
                </span>
              )}
            </Link>
          </motion.div>
        )
      })}
    </nav>
  )
}

/** In-page section links for the sidebar — hash navigations through the
 *  router, so the page can open them as sheets. Same styling and entrance
 *  animation as the nav links. */
function AnchorLinks({ items, t, rail, onNavigate }: {
  items: SidebarAnchor[]
  t: Workspace['theme']
  rail?: boolean
  onNavigate?: () => void
}) {
  return (
    <nav className="flex flex-col gap-1.5">
      {items.map((a, i) => (
        <motion.div
          key={a.id}
          initial={{ opacity: 0, x: -12 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: 0.05 + i * 0.04, duration: 0.35 }}
        >
          <Link
            to={a.to ?? `#${a.id}`}
            onClick={onNavigate}
            className={`group relative flex items-center gap-3 px-3 py-2.5 text-sm transition-all duration-200 ${t.radius} ${
              rail ? 'md:max-lg:justify-center md:max-lg:px-0' : ''
            } ${t.navIdle}`}
          >
            <a.icon className="size-[18px] shrink-0" />
            <span className={rail ? 'md:max-lg:hidden' : ''}>{a.label}</span>
            {rail && (
              <span className="pointer-events-none absolute left-full z-50 ml-3 hidden whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 font-sans text-xs font-medium text-white shadow-xl md:max-lg:group-hover:block">
                {a.label}
              </span>
            )}
          </Link>
        </motion.div>
      ))}
    </nav>
  )
}

function SideNav({ workspace, user, basePath, active, module, account, hideLinks, anchors, rail, onNavigate }: {
  workspace: Workspace
  user: Employee
  basePath: string
  active: NavItem
  module?: NavItem
  account?: boolean
  hideLinks?: boolean
  anchors?: SidebarAnchor[]
  rail?: boolean
  onNavigate?: () => void
}) {
  const t = workspace.theme
  const navigate = useNavigate()
  const items = useVisibleItems(module?.children ?? (account ? [PROFILE_ITEM, ...(workspace.accountNav ?? [])] : workspace.nav), user)
  const base = module ? `${basePath}/${module.slug}` : basePath
  /** Back retraces the client's own trail; a page opened fresh (no earlier
   *  in-app history entry) falls back to the dashboard. */
  const goBack = () => {
    onNavigate?.()
    if ((window.history.state?.idx ?? 0) > 0) navigate(-1)
    else navigate(basePath)
  }
  return (
    <>
      {(module || account) && (
        <div className="mb-4 flex flex-col gap-1">
          <button
            type="button"
            onClick={goBack}
            aria-label="Back"
            className={`group relative flex items-center gap-2 px-3 py-2 text-xs font-medium transition ${t.radius} ${t.navIdle} ${
              rail ? 'md:max-lg:justify-center md:max-lg:px-0' : ''
            }`}
          >
            <ArrowLeft className="size-4 shrink-0 transition-transform group-hover:-translate-x-0.5" />
            <span className={rail ? 'md:max-lg:hidden' : ''}>Back</span>
          </button>
          <Link
            to={basePath}
            onClick={onNavigate}
            aria-label="Dashboard"
            className={`group relative flex items-center gap-2 px-3 py-2 text-xs font-medium transition ${t.radius} ${t.navIdle} ${
              rail ? 'md:max-lg:justify-center md:max-lg:px-0' : ''
            }`}
          >
            <LayoutDashboard className="size-4 shrink-0" />
            <span className={rail ? 'md:max-lg:hidden' : ''}>Dashboard</span>
          </Link>
        </div>
      )}
      <p className={`mb-3 px-3 text-[10px] font-semibold uppercase tracking-[0.2em] ${rail ? 'md:max-lg:hidden' : ''} ${t.sidebarMuted}`}>
        {module?.label ?? (account ? active.label : user.role_label)}
      </p>
      {hideLinks ? (
        anchors?.length ? (
          <AnchorLinks items={anchors} t={t} rail={rail} onNavigate={onNavigate} />
        ) : active.register && (
          <Link
            to={{ search: '?register' }}
            onClick={onNavigate}
            aria-label={active.register}
            className={`group relative flex items-center gap-3 px-3 py-2.5 text-sm transition-all duration-200 ${t.radius} ${
              rail ? 'md:max-lg:justify-center md:max-lg:px-0' : ''
            } ${t.navActive}`}
          >
            <Plus className="size-[18px] shrink-0" />
            <span className={rail ? 'md:max-lg:hidden' : ''}>{active.register}</span>
            {rail && (
              <span className="pointer-events-none absolute left-full z-50 ml-3 hidden whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 font-sans text-xs font-medium text-white shadow-xl md:max-lg:group-hover:block">
                {active.register}
              </span>
            )}
          </Link>
        )
      ) : (
        <NavLinks workspace={workspace} items={items} basePath={base} active={active} rail={rail} onNavigate={onNavigate} />
      )}
    </>
  )
}

function SidebarUser({ workspace, user, basePath, active, rail, onNavigate, onLogout }: {
  workspace: Workspace
  user: Employee
  basePath: string
  active: NavItem
  rail?: boolean
  onNavigate?: () => void
  onLogout: () => void
}) {
  const t = workspace.theme
  const links = workspace.accountNav
  const row = `group relative flex w-full items-center gap-3 px-3 py-2.5 text-sm transition-all duration-200 ${t.radius} ${
    rail ? 'md:max-lg:justify-center md:max-lg:px-0' : ''
  }`
  const tip = (label: string) =>
    rail && (
      <span className="pointer-events-none absolute left-full z-50 ml-3 hidden whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 font-sans text-xs font-medium text-white shadow-xl md:max-lg:group-hover:block">
        {label}
      </span>
    )
  return (
    <div className={`border-t pt-4 ${t.sidebarDivider}`}>
      <div className={`flex items-center gap-3 ${rail ? 'md:max-lg:flex-col' : ''}`}>
        <Avatar user={user} className="size-10 rounded-full" ring={t.ring} />
        <div className={`min-w-0 flex-1 ${rail ? 'md:max-lg:hidden' : ''}`}>
          <p className="truncate text-sm font-medium capitalize">{user.first_name}</p>
          <p className={`truncate text-xs ${t.sidebarMuted}`}>{user.role_label}</p>
        </div>
      </div>
      <nav className="mt-3 flex flex-col gap-1">
        {links?.map((item) => {
          const isActive = item.slug === active.slug
          return (
            <Link
              key={item.slug}
              to={href(basePath, item)}
              onClick={onNavigate}
              aria-current={isActive ? 'page' : undefined}
              aria-label={item.label}
              className={`${row} ${isActive ? t.navActive : t.navIdle}`}
            >
              <item.icon className="size-[18px] shrink-0" />
              <span className={rail ? 'md:max-lg:hidden' : ''}>{item.label}</span>
              {tip(item.label)}
            </Link>
          )
        })}
        <InstallAppButton className={`${row} ${t.navIdle}`}>
          <Download className="size-[18px] shrink-0" />
          <span className={rail ? 'md:max-lg:hidden' : ''}>Install app</span>
          {tip('Install app')}
        </InstallAppButton>
        <button
          type="button"
          onClick={() => {
            onNavigate?.()
            void onLogout()
          }}
          className={`${row} ${t.navIdle} hover:!text-rose-500`}
        >
          <LogOut className="size-[18px] shrink-0" />
          <span className={rail ? 'md:max-lg:hidden' : ''}>Sign out</span>
          {tip('Sign out')}
        </button>
      </nav>
    </div>
  )
}

function UserMenu({ workspace, user, basePath, onLogout }: {
  workspace: Workspace
  user: Employee
  basePath: string
  onLogout: () => void
}) {
  const t = workspace.theme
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

  const item = `flex w-full items-center gap-3 px-3 py-2.5 text-sm ${t.radius}`

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex items-center gap-3 rounded-2xl p-1 pr-1.5 transition ${t.iconButton}`}
      >
        <span className="hidden text-right lg:block">
          <span className="block text-sm font-medium leading-tight">{user.full_name}</span>
          <span className={`block text-xs ${t.muted}`}>{user.email}</span>
        </span>
        <Avatar user={user} className="size-10 rounded-full" ring={t.ring} />
        <ChevronDown className={`size-4 transition-transform duration-200 ${open ? 'rotate-180' : ''} ${t.muted}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97 }}
            transition={{ duration: 0.18 }}
            className={`absolute right-0 top-full z-50 mt-2 w-64 origin-top-right overflow-hidden p-1.5 ${t.radius} ${t.card} shadow-xl shadow-black/10 dark:shadow-black/40`}
          >
            <div className="px-3 py-2.5">
              <p className="truncate text-sm font-medium">{user.full_name}</p>
              <p className={`truncate text-xs ${t.muted}`}>{user.email}</p>
              <span className={`mt-2 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider ${t.badge}`}>
                {user.role_label}
              </span>
            </div>
            <div className={`my-1 border-t ${t.sidebarDivider}`} />
            <Link role="menuitem" to={`${basePath}/profile`} onClick={() => setOpen(false)} className={`${item} ${t.navIdle}`}>
              <UserCircle className="size-[18px] shrink-0" /> My profile
            </Link>
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setOpen(false)
                void onLogout()
              }}
              className={`${item} ${t.navIdle} hover:!text-rose-500`}
            >
              <LogOut className="size-[18px] shrink-0" /> Sign out
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** Till gate for the shared desk account — the live shift bar. Holding the
 *  session shows a worked-hours countdown plus clock-out; a session held by a
 *  colleague pops a "not your session" warning (updates still allowed, filed
 *  under the updater's name) that dismisses into a draggable corner widget; a
 *  closed till prompts the clock-in dialog. The branch's open/close times
 *  chime the day's start and end prompts. Rendered above the page content. */
function TillGate({ workspace, user }: { workspace: Workspace; user: Employee; basePath: string }) {
  const t = workspace.theme
  const gated = isDeskAccount(user) && !!user.branch
  const { data, reload } = useApi(async () => ({ open: gated ? await bnb.currentTill() : null }), [gated])
  const [dismissed, setDismissed] = useState(false)
  const [opening, setOpening] = useState(false)
  const [dayEnd, setDayEnd] = useState(false)
  const [newDay, setNewDay] = useState(false)
  const profile = useBranchProfile().data
  const now = useNow(1000)
  const open = data?.open ?? null

  // Poll while gated so the day's status stays live.
  useEffect(() => {
    if (!gated) return
    const i = setInterval(reload, 30_000)
    return () => clearInterval(i)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gated])

  // A till action on this screen (open/close from the counter) re-checks the
  // gate at once — otherwise this popup would linger until the next poll.
  useEffect(() => {
    if (!gated) return
    window.addEventListener(TILL_CHANGED, reload)
    return () => window.removeEventListener(TILL_CHANGED, reload)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gated])

  // The header clock chip re-opens the start-day prompt.
  useEffect(() => {
    if (!gated) return
    const show = () => setDismissed(false)
    window.addEventListener('haven:till-gate-show', show)
    return () => window.removeEventListener('haven:till-gate-show', show)
  }, [gated])

  // The branch day turns over at opens_at / closes_at — crossing either chimes
  // once per day and pops the matching prompt: start the new day, or the
  // end-of-day session summary.
  const prevNow = useRef(now)
  useEffect(() => {
    if (!gated || !profile) return
    const key = now.toDateString()
    const cross = (hhmm: string | null, stored: string) => {
      const bound = dayBound(hhmm, now)
      if (!bound || prevNow.current >= bound || now < bound) return false
      try {
        if (localStorage.getItem(stored) === key) return false
        localStorage.setItem(stored, key)
      } catch { /* private mode — the ref still dedupes within the session */ }
      return true
    }
    if (cross(profile.opens_at, 'haven:day-start') && !open) {
      chime()
      setNewDay(true)
      setDismissed(false)
    }
    if (cross(profile.closes_at, 'haven:day-end')) {
      chime(2)
      setDayEnd(true)
    }
    prevNow.current = now
  }, [now, gated, profile, open])

  if (!gated || !data) return null

  // The branch's day session is open — the dashboard's clock card on the
  // reception overview carries the running day and the end-day action, so
  // the gate only keeps the closing-time prompt here.
  if (open) {
    return (
      <AnimatePresence>
        {dayEnd && <DayEndDialog t={t} me={user} onClose={() => { setDayEnd(false); reload() }} />}
      </AnimatePresence>
    )
  }

  if (dismissed && !newDay) {
    return (
      <AnimatePresence>
        {dayEnd && <DayEndDialog t={t} me={user} onClose={() => { setDayEnd(false); reload() }} />}
      </AnimatePresence>
    )
  }

  return (
    <>
      {createPortal(
      <motion.div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
        <button type="button" aria-label="Dismiss" onClick={() => { setDismissed(true); setNewDay(false) }} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
        <motion.div
          role="dialog" aria-modal="true" aria-label="Start the day"
          initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
          transition={{ type: 'spring', stiffness: 340, damping: 30 }}
          className={`relative my-auto w-full max-w-md overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
        >
          <div className="flex items-center gap-3 px-5 py-4">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Calculator className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`text-base ${t.heading}`}>{newDay ? 'A new day has started' : 'Start the day'}</h3>
              <p className={`text-xs ${t.muted}`}>
                {newDay
                  ? `${user.branch_name ?? 'Your branch'} opens at ${profile?.opens_at?.slice(0, 5) ?? 'now'} — time to start the day`
                  : `No day session is open at ${user.branch_name ?? 'your branch'} yet`}
              </p>
            </div>
          </div>
          <p className={`px-5 text-sm ${t.muted}`}>
            Starting the day opens the branch's shared session — every check-in, check-out, reservation and day rest today files under it, and any receptionist works on it. Till work stays locked until the day starts.
          </p>
          <div className="flex items-center justify-end gap-2 px-5 py-4">
            <button type="button" onClick={() => { setDismissed(true); setNewDay(false) }} className={`px-4 py-2 text-sm font-medium ${t.radius} ${t.navIdle}`}>Not now</button>
            <button
              type="button" onClick={() => setOpening(true)}
              className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold ${t.radius} ${t.navActive}`}
            >
              <LogIn className="size-4" /> Start a new day
            </button>
          </div>
        </motion.div>
      </motion.div>,
      document.body,
      )}
      <AnimatePresence>
        {opening && (
          <OpenTillDialog t={t} me={user} onClose={() => setOpening(false)} onSaved={() => { setOpening(false); setNewDay(false); reload() }} />
        )}
        {dayEnd && <DayEndDialog t={t} me={user} onClose={() => { setDayEnd(false); reload() }} />}
      </AnimatePresence>
    </>
  )
}


/** The branch's closing-time prompt — today's day sessions with their
 *  closing balances and the general totals to confirm. Confirming moves on
 *  to the count + staff-code close for the still-open session, which ends
 *  the day's session. */
function DayEndDialog({ t, me, onClose }: {
  t: Workspace['theme']
  me: Employee
  onClose: () => void
}) {
  const profile = useBranchProfile().data
  /** Sessions overlapping today — the day's tills, open or already closed. */
  const { data, loading } = useApi(() => {
    const from = new Date()
    from.setHours(0, 0, 0, 0)
    return bnb.tills({ from: from.toISOString(), limit: 50 })
  }, [])
  const [closing, setClosing] = useState<TillSession | null>(null)
  const sessions = data ?? []
  const live = sessions.find((s) => s.status === 'open') ?? null
  const chans = ([
    { key: 'cash' as const, label: 'Cash' },
    { key: 'mpesa' as const, label: 'M-Pesa' },
    { key: 'visa' as const, label: 'Visa' },
  ]).filter((c) => methodOn(profile, c.key))
  /** A closed session reports its counted figures; a still-open one shows
   *  what each channel should hold. */
  const bal = (s: TillSession, key: 'cash' | 'mpesa' | 'visa') =>
    Number(s.closed_at
      ? { cash: s.closing_count, mpesa: s.closing_mpesa, visa: s.closing_card }[key]
      : { cash: s.expected, mpesa: s.expected_mpesa, visa: s.expected_card }[key])
  const total = (key: 'cash' | 'mpesa' | 'visa') => sessions.reduce((n, s) => n + bal(s, key), 0)

  if (closing) {
    return <CloseTillDialog t={t} me={me} session={closing} onClose={onClose} onSaved={() => onClose()} />
  }

  return (
    <Dialog t={t} title="End the day" text="The branch's closing time has come — today's till balances." icon={DoorClosed} onClose={onClose}
      onSubmit={(e) => { e.preventDefault(); if (live) setClosing(live); else onClose() }}
      footer={
        <DialogFooter t={t} message="" onClose={onClose} busy={loading}
          submitLabel={live ? 'End the day' : 'Confirm'} />
      }>
      <div className="flex flex-col gap-3 overflow-y-auto px-5 py-5">
        {loading ? (
          <Loading t={t} rows={2} />
        ) : !sessions.length ? (
          <p className={`text-sm ${t.muted}`}>No till session ran today — nothing to confirm.</p>
        ) : (
          <ul className="space-y-2">
            {sessions.map((s) => (
              <li key={s.id} className={`px-3 py-2.5 ${t.radius} ${t.chip}`}>
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate text-sm font-semibold">
                    {s.opened_by_name ?? 'Day session'}
                  </span>
                  <span className={`shrink-0 text-[11px] ${t.muted}`}>
                    {fmtT(s.opened_at)} → {s.closed_at ? fmtT(s.closed_at) : 'open now'}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
                  {chans.map((c) => (
                    <span key={c.key} className={t.muted}>
                      {c.label} <span className={`font-semibold ${t.heading}`}>{formatMoney(bal(s, c.key))}</span>
                      {s.closed_at ? '' : ' expected'}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {sessions.length > 0 && (
          <div className={`flex items-center justify-between gap-3 px-3 py-2.5 text-sm font-semibold ${t.radius} ${t.chip}`}>
            <span>General — all tills</span>
            <span className="flex gap-x-4">
              {chans.map((c) => (
                <span key={c.key} className={t.muted}>{c.label} <span className={t.heading}>{formatMoney(total(c.key))}</span></span>
              ))}
            </span>
          </div>
        )}
        {live && (
          <p className={`text-xs ${t.muted}`}>
            Confirming takes you to the count for the still-open session — entering the closing balances and your code ends the day's session.
          </p>
        )}
      </div>
    </Dialog>
  )
}

/** Blocking overlay card for the attendance/session gates — there is no
 *  backdrop dismiss: the only way out is one of the given actions. */
function GateModal({ t, icon, title, sub, children, actions }: {
  t: Workspace['theme']
  icon: ReactNode
  title: string
  sub?: string
  children?: ReactNode
  actions: ReactNode
}) {
  return createPortal(
    <motion.div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={title}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto w-full max-w-md overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <div className="flex items-center gap-3 px-5 py-4">
          <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>{icon}</span>
          <div className="min-w-0">
            <h3 className={`text-base ${t.heading}`}>{title}</h3>
            {sub ? <p className={`text-xs ${t.muted}`}>{sub}</p> : null}
          </div>
        </div>
        {children ? <p className={`px-5 text-sm ${t.muted}`}>{children}</p> : null}
        <div className="flex items-center justify-end gap-2 px-5 py-4">{actions}</div>
      </motion.div>
    </motion.div>,
    document.body,
  )
}

/** Everyone except the shared desk account (whose till open is the desk's
 *  clock-in) must clock in before using the system — a personal receptionist
 *  clocks in like any other member. The shift then stays open until the
 *  employee clocks out themselves — the system never ends a shift on its own. */
function AttendanceGate({ workspace, user, basePath, onLogout }: { workspace: Workspace; user: Employee; basePath: string; onLogout: () => void }) {
  const t = workspace.theme
  const mustClock = !isDeskAccount(user)
  const [serverSkew, setServerSkew] = useState(0)
  const { data, error, reload, setData } = useApi(async () => {
    const d = await hr.myAttendance()
    setServerSkew(Date.parse(d.server_now) - Date.now())
    return d
  }, [])
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState('')
  const now = useNow(30000)

  const record = data?.record ?? null
  const onShift = !!record?.clock_in && !record.clock_out
  const shift = data?.shift ?? null
  const overdue = !!(onShift && shift?.applies && shift.ends_at && now.getTime() + serverSkew >= Date.parse(shift.ends_at))

  const act = async (action: ClockAction) => {
    setBusy(true)
    setFlash('')
    try {
      const rec = await hr.clock(action)
      setData((d) => (d ? { ...d, record: rec } : d))
      window.location.reload()
    } catch (e) {
      setFlash(parseApiError(e).message)
      reload()
    } finally {
      setBusy(false)
    }
  }

  if (overdue) {
    return (
      <div className={`mb-5 flex items-center gap-3 px-4 py-3 text-sm ${t.radius} ${t.chip}`}>
        <Clock className="size-4 shrink-0" />
        <p className="min-w-0 flex-1">
          <b>Clock out needed</b> — your shift ended at {shift?.clock_out ?? 'the scheduled time'}.{' '}
          {mustClock ? 'Please clock out now.' : 'Close the till to clock out.'}
        </p>
        {mustClock ? (
          <button type="button" disabled={busy} onClick={() => act('check-out')} className={`inline-flex shrink-0 items-center gap-2 px-3 py-1.5 text-xs font-semibold ${t.radius} ${t.navActive} disabled:opacity-60`}>
            <LogOut className="size-3.5" /> {busy ? 'Clocking out…' : 'Clock out'}
          </button>
        ) : (
          <Link to={`${basePath}/accounts/counter`} className={`inline-flex shrink-0 items-center gap-2 px-3 py-1.5 text-xs font-semibold ${t.radius} ${t.navActive}`}>
            <Calculator className="size-3.5" /> Open counter
          </Link>
        )}
      </div>
    )
  }
  if (!mustClock) return null
  if (!data) {
    if (!error) return null
    return (
      <GateModal
        t={t} icon={<LogIn className="size-5" />} title="Clock in to access" sub="Couldn't load your attendance"
        actions={
          <>
            <button type="button" onClick={onLogout} className={`px-4 py-2 text-sm font-medium ${t.radius} ${t.navIdle}`}>Sign out</button>
            <button type="button" onClick={reload} className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold ${t.radius} ${t.navActive}`}>Try again</button>
          </>
        }
      >
        {error}
      </GateModal>
    )
  }

  if (record?.clock_out) {
    return (
      <GateModal
        t={t} icon={<LogOut className="size-5" />} title="Shift complete" sub={`Clocked out at ${record.clock_out.slice(0, 5)}`}
        actions={
          <button type="button" onClick={onLogout} className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold ${t.radius} ${t.navActive}`}>
            <LogOut className="size-4" /> Sign out
          </button>
        }
      >
        {record.system_clock_out
          ? 'The system ended your shift — the still-working check went unanswered. Sign back in tomorrow to clock in again.'
          : "You've clocked out for today. Sign back in tomorrow to clock in again."}
      </GateModal>
    )
  }

  if (!onShift) {
    return (
      <GateModal
        t={t} icon={<LogIn className="size-5" />} title="Clock in to start your shift" sub={`Signed in as ${user.first_name}`}
        actions={
          <>
            <button type="button" onClick={onLogout} className={`px-4 py-2 text-sm font-medium ${t.radius} ${t.navIdle}`}>Sign out</button>
            <button type="button" disabled={busy} onClick={() => act('check-in')} className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold ${t.radius} ${t.navActive} disabled:opacity-60`}>
              <LogIn className="size-4" /> {busy ? 'Clocking in…' : 'Clock in'}
            </button>
          </>
        }
      >
        Clock in to access the system — your working time is tracked from now until you clock out.<Flash message={flash} tone="red" />
      </GateModal>
    )
  }

  return null
}

/** The receptionist's notification bell — runs the checkout watcher (the log
 *  fills itself and chimes on new alerts) and carries a live unread badge that
 *  pops each time the count changes. Opens the notifications page. */
function NotificationBell({ workspace, basePath, bookings }: { workspace: Workspace; basePath: string; bookings?: Booking[] | null }) {
  const t = workspace.theme
  useCheckoutNoticeWatcher(true, bookings)
  const { unread } = useDeskNotices()
  return (
    <>
    <DeskNoticeToasts basePath={basePath} />
    <Link
      to={`${basePath}/notifications`}
      aria-label={unread ? `${unread} unread notification${unread === 1 ? '' : 's'}` : 'Notifications'}
      title="Notifications"
      className={`relative grid size-10 shrink-0 place-items-center rounded-xl transition ${t.iconButton}`}
    >
      <motion.span
        key={unread}
        animate={unread ? { rotate: [0, -14, 12, -8, 6, 0] } : { rotate: 0 }}
        transition={{ duration: 0.6 }}
        className="grid place-items-center"
      >
        <Bell className="size-5" />
      </motion.span>
      <AnimatePresence>
        {unread > 0 && (
          <motion.span
            key={unread}
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.4, opacity: 0 }}
            className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white shadow"
          >
            {unread > 99 ? '99+' : unread}
          </motion.span>
        )}
      </AnimatePresence>
    </Link>
    </>
  )
}

/** A fresh desk notice as a floating card — slides in under the bell, tapping
 *  it opens the notifications page, and it closes itself after a few seconds
 *  (a due alert stays up a little longer). */
function NoticeToast({ n, basePath, onClose }: { n: DeskNotice; basePath: string; onClose: (key: string) => void }) {
  const navigate = useNavigate()
  const due = n.stage === 'due'
  const ms = due ? 12_000 : 8_000
  useEffect(() => {
    const t = setTimeout(() => onClose(n.key), ms)
    return () => clearTimeout(t)
  }, [ms, n.key, onClose])
  const tone = due ? 'bg-rose-500' : 'bg-amber-500'
  return (
    <motion.div
      layout
      role="status"
      initial={{ opacity: 0, x: 48, scale: 0.96 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ opacity: 0, x: 40, scale: 0.96 }}
      transition={{ type: 'spring', stiffness: 380, damping: 30 }}
      onClick={() => navigate(`${basePath}/notifications`)}
      className="pointer-events-auto relative w-full cursor-pointer overflow-hidden rounded-xl bg-white text-slate-800 shadow-2xl ring-1 ring-slate-900/10 dark:bg-slate-900 dark:text-slate-100 dark:ring-white/10"
    >
      <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${tone}`} />
      <div className="flex items-start gap-3 py-3 pl-4 pr-2.5">
        {due
          ? <AlarmClock aria-hidden className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" />
          : <Bell aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />}
        <p className="min-w-0 flex-1 text-xs font-medium leading-relaxed">
          {due
            ? <><b>{n.guest}</b> is past checkout{n.room ? ` — ${n.room}` : ''}</>
            : <><b>{n.guest}</b> checks out at {fmtTime(n.end)}{n.room ? ` — ${n.room}` : ''}</>}
        </p>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onClose(n.key) }}
          aria-label="Dismiss notification"
          className="grid size-6 shrink-0 place-items-center rounded-md text-slate-400 transition hover:bg-slate-900/5 hover:text-slate-600 dark:hover:bg-white/10 dark:hover:text-slate-200"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <motion.span
        aria-hidden
        initial={{ scaleX: 1 }}
        animate={{ scaleX: 0 }}
        transition={{ duration: ms / 1000, ease: 'linear' }}
        className={`block h-0.5 origin-left ${tone} opacity-50`}
      />
    </motion.div>
  )
}

/** Notices that land while the desk is on screen pop as floating cards under
 *  the header — entries already in the log when this mounts (or already read)
 *  don't re-pop. */
function DeskNoticeToasts({ basePath }: { basePath: string }) {
  const { notices } = useDeskNotices()
  const [seen] = useState(() => new Set(notices.map((n) => n.key)))
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const close = useCallback((key: string) => setClosed((s) => new Set(s).add(key)), [])
  const fresh = notices.filter((n) => !n.read && !seen.has(n.key) && !closed.has(n.key)).slice(0, 4)
  return createPortal(
    <div className="pointer-events-none fixed right-4 top-[4.5rem] z-[90] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 sm:right-6">
      <AnimatePresence>
        {fresh.map((n) => <NoticeToast key={n.key} n={n} basePath={basePath} onClose={close} />)}
      </AnimatePresence>
    </div>,
    document.body,
  )
}

/** Header refresh — reloads the whole app, so it picks up the latest deploy
 *  and re-runs every data fetch. The icon spins while the reload kicks in. */
function RefreshButton({ t }: { t: Workspace['theme'] }) {
  const [spinning, setSpinning] = useState(false)
  return (
    <button
      type="button"
      onClick={() => {
        if (spinning) return
        setSpinning(true)
        window.location.reload()
      }}
      aria-label="Refresh app"
      title="Refresh app"
      className={`grid size-10 shrink-0 place-items-center rounded-xl transition ${t.iconButton}`}
    >
      <RefreshCw className={`size-5 ${spinning ? 'animate-spin' : ''}`} />
    </button>
  )
}

function HeaderClock({ className }: { className: string }) {
  const now = useNow()
  return (
    <div className={`hidden items-center gap-2 text-sm sm:flex ${className}`}>
      <span className="relative flex size-2">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
        <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
      </span>
      <span className="font-medium tabular-nums">
        {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
      </span>
      <span className="hidden lg:inline">· {now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}</span>
    </div>
  )
}

/** The desk's day chip in the header — the running day session's
 *  elapsed time, and the start/end-day entry point. */
function ShiftClock({ t, user }: { t: Workspace['theme']; user: Employee }) {
  const gated = isDeskAccount(user) && !!user.branch
  const { data, reload } = useApi(async () => (gated ? await bnb.currentTill() : null), [gated])
  const now = useNow(1000)
  const [opening, setOpening] = useState(false)
  const [closing, setClosing] = useState<TillSession | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!gated) return
    window.addEventListener(TILL_CHANGED, reload)
    return () => window.removeEventListener(TILL_CHANGED, reload)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gated])

  if (!gated || data === undefined) return null
  const open = data

  /** The close dialog needs the full session — fetched on tap. */
  const endDay = async () => {
    setBusy(true)
    try {
      const list = await bnb.tills({ open: '1' })
      const s = list.find((x) => x.id === open?.id) ?? list[0]
      if (s) setClosing(s)
    } catch { /* leave the chip alone on a failed fetch */ } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {open ? (
        <button type="button" onClick={() => void endDay()} disabled={busy}
          title="Day session running — tap to end the day"
          className={`hidden items-center gap-2 rounded-xl px-2.5 py-1.5 text-sm font-semibold tabular-nums transition sm:flex ${t.iconButton}`}>
          <Clock className="size-4" />
          {elapsed(now.getTime() - Date.parse(open.opened_at))}
        </button>
      ) : (
        <button type="button" onClick={() => setOpening(true)}
          title="Start a new day — opens the branch's shared session"
          className={`hidden items-center gap-2 rounded-xl px-2.5 py-1.5 text-sm font-semibold transition sm:flex ${t.iconButton}`}>
          <LogIn className="size-4" /> Start day
        </button>
      )}
      <AnimatePresence>
        {opening && <OpenTillDialog t={t} me={user} onClose={() => setOpening(false)} onSaved={() => { setOpening(false); reload() }} />}
        {closing && <CloseTillDialog t={t} me={user} session={closing} onClose={() => setClosing(null)} onSaved={() => { setClosing(null); reload() }} />}
      </AnimatePresence>
    </>
  )
}

export function WorkspaceLayout({ workspace, user, basePath, active, module, account, hideLinks, anchors, onLogout, children }: Props) {
  const t = workspace.theme
  const { resolved } = useTheme()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const bottomItems = useVisibleItems(module?.children ?? (account ? [PROFILE_ITEM, ...(workspace.accountNav ?? [])] : workspace.nav), user).filter((i) => !i.hidden).slice(0, 4)
  const navBase = module ? `${basePath}/${module.slug}` : basePath

  // One occupied-bookings poll feeds the checkout notices and the departure
  // nags — they used to each fetch the same heavy list every 60s.
  const isDesk = isDeskAccount(user)
  const liveBookings = useApi(
    () => (isDesk ? bnb.bookings({ status: 'occupied' }) : Promise.resolve<Booking[]>([])),
    [isDesk],
  )

  usePoll(liveBookings.reload, 60_000, isDesk)

  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawerOpen(false)
    window.addEventListener('keydown', onKey)
    const { overflow } = document.body.style
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
    }
  }, [drawerOpen])

  return (
    <div className={`relative min-h-dvh ${t.root}`} style={{ colorScheme: resolved }}>
      <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className={`absolute -right-[10%] -top-[20%] size-[55vmax] animate-aurora rounded-full blur-3xl ${t.glowA}`} />
        <div className={`absolute -bottom-[25%] -left-[10%] size-[55vmax] animate-aurora rounded-full blur-3xl [animation-delay:-8s] ${t.glowB}`} />
        {t.pattern && <div className={`absolute inset-0 ${t.pattern}`} />}
      </div>

      {/* Sidebar: icon rail on tablets, full width on desktops */}
      <motion.aside
        initial={{ opacity: 0, x: -24 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
        className={`fixed z-30 hidden w-20 flex-col gap-8 px-3 py-5 md:flex lg:w-64 lg:px-4 ${t.sidebarFrame} ${t.sidebar}`}
      >
        <div className="md:max-lg:flex md:max-lg:justify-center">
          <BrandMark workspace={workspace} basePath={basePath} compact />
        </div>
        <div className="flex-1 overflow-y-auto overflow-x-visible">
          <SideNav workspace={workspace} user={user} basePath={basePath} active={active} module={module} account={account} hideLinks={hideLinks} anchors={anchors} rail />
        </div>
        <SidebarUser workspace={workspace} user={user} basePath={basePath} active={active} rail onLogout={onLogout} />
      </motion.aside>

      {/* Mobile slide-out menu */}
      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.div
              key="overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDrawerOpen(false)}
              className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm md:hidden"
            />
            <motion.aside
              key="drawer"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', stiffness: 320, damping: 34 }}
              className={`fixed inset-y-0 left-0 z-50 flex w-[82%] max-w-xs flex-col gap-8 px-4 py-5 md:hidden ${t.sidebar} !rounded-none !rounded-r-3xl`}
            >
              <div className="flex items-center justify-between">
                <BrandMark workspace={workspace} basePath={basePath} />
                <button onClick={() => setDrawerOpen(false)} aria-label="Close menu" className={`grid size-9 place-items-center rounded-lg ${t.navIdle}`}>
                  <X className="size-5" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">
                <SideNav workspace={workspace} user={user} basePath={basePath} active={active} module={module} account={account} hideLinks={hideLinks} anchors={anchors} onNavigate={() => setDrawerOpen(false)} />
              </div>
              <SidebarUser workspace={workspace} user={user} basePath={basePath} active={active} onNavigate={() => setDrawerOpen(false)} onLogout={onLogout} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <div className={`relative flex min-h-dvh flex-col ${t.contentOffset}`}>
        <header className={`sticky top-0 z-20 ${t.header}`}>
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6">
            <button
              onClick={() => setDrawerOpen(true)}
              aria-label="Open menu"
              className={`grid size-10 place-items-center rounded-xl transition md:hidden ${t.iconButton}`}
            >
              <Menu className="size-5" />
            </button>
            <div className="min-w-0 flex-1">
              <p className={`truncate text-[11px] font-medium uppercase tracking-[0.18em] ${t.accentText}`}>
                {module ? `${user.role_label} · ${module.label}` : account ? `${user.role_label} · ${active.label}` : user.role_label}
              </p>
              <h1 className={`truncate text-lg leading-tight sm:text-xl ${t.heading}`}>{active.label}</h1>
            </div>
            <ShiftClock t={t} user={user} />
            <HeaderClock className={t.muted} />
            <RefreshButton t={t} />
            {isDesk && <NotificationBell workspace={workspace} basePath={basePath} bookings={liveBookings.data} />}
            {(user.role === 'admin' || user.role === 'branch_manager') && <ClearRequestNags t={t} admin={user.role === 'admin'} />}
            <ThemeToggle className={t.iconButton} />
            <UserMenu workspace={workspace} user={user} basePath={basePath} onLogout={onLogout} />
          </div>
        </header>

        <main className="flex-1 px-4 pb-28 pt-6 sm:px-6 md:pb-10 lg:px-8">
          <div className="mx-auto w-full max-w-7xl">
            <OfflineBanner t={t} />
            <TillGate workspace={workspace} user={user} basePath={basePath} />
            <AttendanceGate workspace={workspace} user={user} basePath={basePath} onLogout={onLogout} />
            <StaffCodeGate t={t} />
            {isDesk && <DepartureNags t={t} me={user} feed={liveBookings} />}
          </div>
          <AnimatePresence mode="wait">
            <motion.div
              key={`${module?.slug ?? ''}/${active.slug}`}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
              className="mx-auto w-full max-w-7xl"
            >
              {children}
            </motion.div>
          </AnimatePresence>
        </main>

        <footer className={`mb-24 md:mb-0 ${t.footer}`}>
          <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-2 px-4 py-4 text-xs sm:flex-row sm:px-6 lg:px-8">
            <p>© {YEAR} Haven Stays · {user.role_label} workspace</p>
            <p className="flex items-center gap-2">
              <span className="size-1.5 rounded-full bg-emerald-500" /> Signed in as <span className="capitalize">{user.first_name}</span>
            </p>
          </div>
        </footer>
      </div>

      {/* Mobile bottom bar */}
      <nav className={`fixed inset-x-0 bottom-0 z-30 md:hidden ${t.bottomNav}`}>
        <div className="mx-auto flex max-w-md items-stretch justify-around px-2 pb-[max(env(safe-area-inset-bottom),0.5rem)] pt-2">
          {bottomItems.map((item) => {
            const isActive = item.slug === active.slug
            return (
              <Link
                key={item.slug}
                to={href(navBase, item)}
                className={`relative flex min-w-0 flex-1 flex-col items-center gap-1 py-1 text-[10px] font-medium transition ${isActive ? t.bottomActive : t.bottomIdle}`}
              >
                {isActive && (
                  <motion.span layoutId="bottom-pill" className="absolute -top-2 h-0.5 w-8 rounded-full bg-current" />
                )}
                <item.icon className="size-5" />
                <span className="max-w-full truncate">{item.short ?? item.label}</span>
              </Link>
            )
          })}
          <button
            onClick={() => setDrawerOpen(true)}
            className={`flex min-w-0 flex-1 flex-col items-center gap-1 py-1 text-[10px] font-medium ${t.bottomIdle}`}
          >
            <MoreHorizontal className="size-5" />
            More
          </button>
        </div>
      </nav>
    </div>
  )
}
