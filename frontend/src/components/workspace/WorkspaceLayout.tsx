import { AnimatePresence, motion } from 'framer-motion'
import { ArrowLeft, Bell, BellRing, Calculator, Check, ChevronDown, ChevronUp, Clock, DoorClosed, Download, LayoutDashboard, Lock, LogIn, LogOut, Menu, MoreHorizontal, Plus, RefreshCw, UserCircle, X, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTheme } from '../../context/ThemeContext'
import { ThemeToggle } from '../ThemeToggle'
import { parseApiError, type Employee, type FieldErrors } from '../../lib/api'
import { bnb, methodOn, TILL_CHANGED, useBranchProfile, type TillClose, type TillStatus } from '../../lib/bnb'
import { formatMoney, hr, useApi, type ClockAction } from '../../lib/hr'
import { Input, Textarea } from '../hr/ui'
import { chime, useCheckoutNoticeWatcher, useDeskNotices } from '../../lib/notifications'
import { useNow } from '../../lib/time'
import { PROFILE_ITEM, type NavItem, type Workspace } from '../../lib/workspaces'
import { isBranchRole } from '../../lib/roles'
import { InstallAppButton } from '../InstallApp'
import { Avatar } from './Avatar'
import { ClearRequestNags } from './ClearRequestNags'
import { DepartureNags } from './DepartureNags'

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

/** Till gate for receptionists — no open session prompts them to open one ("clock
 *  in"); a session held by a colleague puts the desk into view-only behind a
 *  popup that can ask them to close or dismiss into a corner widget. The owner
 *  sees nothing but a colleague's close request and works normally. Rendered
 *  above the page content. */
function TillGate({ workspace, user, basePath }: { workspace: Workspace; user: Employee; basePath: string }) {
  const t = workspace.theme
  const gated = user.role === 'branch_receptionist' && !!user.branch
  const { data, reload } = useApi(async () => ({ open: gated ? await bnb.currentTill() : null }), [gated])
  const [dismissed, setDismissed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState('')
  /** First tap on "clock them out" only arms it — the second opens the count
   *  step, where the requester enters the payment counts or skips. */
  const [armOut, setArmOut] = useState(false)
  const [counting, setCounting] = useState(false)
  /** Viewport bounds the docked view-only widget can't be dragged out of. */
  const dragBound = useRef<HTMLDivElement>(null)
  const open = data?.open ?? null
  const mine = !!open && open.opened_by === user.id
  const held = !!open && !mine

  // Poll while gated so a colleague's request — or the till freeing up — lands live.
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

  // The held till closing re-arms the prompt so the open-till modal pops.
  const wasHeld = useRef(false)
  useEffect(() => {
    if (wasHeld.current && !held) {
      setDismissed(false)
      setCounting(false)
      setArmOut(false)
    }
    wasHeld.current = held
  }, [held])

  // A fresh close request chimes the holder — once per request, not on mount.
  const seenRequest = useRef<string | null | undefined>(undefined)
  const requestAt = mine ? open?.close_requested_at ?? null : null
  useEffect(() => {
    if (seenRequest.current === undefined) {
      seenRequest.current = requestAt
      return
    }
    if (requestAt && requestAt !== seenRequest.current) chime()
    seenRequest.current = requestAt
  }, [requestAt])

  if (!gated || !data) return null

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setFlash('')
    try {
      await fn()
      reload()
    } catch (e) {
      setFlash(parseApiError(e).message)
      setDismissed(false) // reopen the popup so the error is visible
    } finally {
      setBusy(false)
      setArmOut(false)
    }
  }

  // The holder's side — a colleague asked them to close the till.
  if (mine) {
    if (!open?.close_requested_at) return null
    return (
      <div className={`mb-5 flex items-center gap-3 px-4 py-3 text-sm ${t.radius} ${t.chip}`}>
        <BellRing className="size-4 shrink-0" />
        <p className="min-w-0 flex-1">
          <b>{open.close_requested_by_name ?? 'A colleague'}</b> asked you to close the till — hand it over when you're done.
          {flash ? <span className="mt-0.5 block text-xs text-red-500">{flash}</span> : null}
        </p>
        <Link to={`${basePath}/accounts/counter`} className={`inline-flex shrink-0 items-center gap-2 px-3 py-1.5 text-xs font-semibold ${t.radius} ${t.navActive}`}>
          <Calculator className="size-3.5" /> Open counter
        </Link>
        <button
          type="button" disabled={busy}
          onClick={() => act(() => bnb.dismissTillRequest(open.id))}
          className={`shrink-0 px-3 py-1.5 text-xs font-semibold ${t.radius} ${t.navIdle} disabled:opacity-60`}
        >
          Dismiss
        </button>
      </div>
    )
  }

  if (held && open) {
    const name = open.opened_by_name ?? 'Another receptionist'
    const first = open.opened_by_name?.split(' ')[0] ?? 'them'
    /** A close request already waits on the holder — mine or a colleague's. */
    const asked = !!open.close_requested_at
    const ask = () =>
      act(async () => {
        await bnb.requestTillClose(open.id)
        setDismissed(true) // dock to the corner — the widget shows the request waiting
      })
    /** Ending the holder's session is a two-tap confirm — the second tap opens
     *  the count step, where the requester counts each channel on the way out
     *  or skips to close uncounted. */
    const clockOut = () => {
      if (!armOut) {
        setArmOut(true)
        return
      }
      setArmOut(false)
      setDismissed(false)
      setCounting(true)
    }

    if (counting) {
      return <TillClockOutForm t={t} session={open} onDone={reload} onBack={() => setCounting(false)} />
    }

    if (dismissed) {
      return (
        <>
          {/* Viewport bounds — dragConstraints target, keeps the widget on screen. */}
          <div ref={dragBound} aria-hidden className="pointer-events-none fixed inset-0 z-40" />
          <motion.div
            role="status" aria-label="Till held by a colleague — drag to move"
            drag dragConstraints={dragBound} dragMomentum={false} dragElastic={0.15}
            whileDrag={{ scale: 1.03 }}
            title="Drag to move"
            initial={{ opacity: 0, y: -16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: 'spring', stiffness: 340, damping: 30 }}
            className={`fixed inset-x-0 top-20 z-40 mx-auto w-72 max-w-[calc(100vw-2rem)] cursor-grab touch-none overflow-hidden shadow-2xl ring-2 ring-amber-500/80 active:cursor-grabbing ${t.radius} ${t.root}`}
          >
            {/* Pulsing amber wash — the held till must stay unmissable docked. */}
            <span aria-hidden className="pointer-events-none absolute inset-0 animate-pulse bg-amber-500/10" />
            <div className="relative flex items-center gap-3 px-4 py-3">
              <span className={`relative grid size-9 shrink-0 place-items-center bg-amber-500/15 text-amber-600 dark:text-amber-400 ${t.radius}`}>
                <Lock className="size-4" />
                <span aria-hidden className="absolute -right-0.5 -top-0.5 flex size-2.5">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-amber-400 opacity-75" />
                  <span className="relative inline-flex size-2.5 rounded-full bg-amber-500" />
                </span>
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold uppercase tracking-wide text-amber-600 dark:text-amber-400">View only</p>
                <p className={`truncate text-[11px] ${t.muted}`}>{name} has the till</p>
              </div>
              <button
                type="button" onClick={() => setDismissed(false)}
                aria-label="Show till options" title="Show till options"
                className={`grid size-8 shrink-0 place-items-center ${t.radius} ${t.navIdle}`}
              >
                <ChevronUp className="size-4" />
              </button>
            </div>
            <div className={`relative flex border-t ${t.sidebarDivider}`}>
              <button
                type="button" disabled={busy || asked} onClick={ask}
                className={`flex flex-1 items-center justify-center gap-1.5 px-2 py-2.5 text-xs font-semibold transition disabled:opacity-70 ${t.navIdle}`}
              >
                {asked ? <><Check className="size-3.5" /> Requested</> : busy ? 'Asking…' : <><DoorClosed className="size-3.5" /> Ask {first}</>}
              </button>
              <button
                type="button" disabled={busy} onClick={clockOut}
                className={`flex flex-1 items-center justify-center gap-1.5 border-l px-2 py-2.5 text-xs font-semibold transition disabled:opacity-70 ${t.sidebarDivider} ${
                  armOut ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400' : t.navIdle
                }`}
              >
                {armOut ? 'Sure?' : <><LogOut className="size-3.5" /> Clock out</>}
              </button>
            </div>
          </motion.div>
        </>
      )
    }

    return (
      <motion.div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
        <button type="button" aria-label="Dismiss" onClick={() => setDismissed(true)} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
        <motion.div
          role="dialog" aria-modal="true" aria-label="Till held by a colleague"
          initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
          transition={{ type: 'spring', stiffness: 340, damping: 30 }}
          className={`relative my-auto w-full max-w-md overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
        >
          <div className="flex items-center gap-3 px-5 py-4">
            <span className={`grid size-10 shrink-0 place-items-center bg-amber-500/15 text-amber-600 dark:text-amber-400 ${t.radius}`}>
              <Lock className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`text-base ${t.heading}`}>View only — {name} has the till</h3>
              <p className={`text-xs ${t.muted}`}>Session open at {user.branch_name ?? 'your branch'}</p>
            </div>
          </div>
          <p className={`px-5 text-sm ${t.muted}`}>
            You can look around, but nothing can be changed until the till is yours — ask {first} to close it, or clock them out if their shift has ended.
            {flash ? <span className="mt-1 block text-red-500">{flash}</span> : null}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-4">
            <button type="button" onClick={() => setDismissed(true)} className={`px-4 py-2 text-sm font-medium ${t.radius} ${t.navIdle}`}>Dismiss</button>
            <button
              type="button" disabled={busy} onClick={clockOut}
              className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold ${t.radius} disabled:opacity-60 ${
                armOut ? 'bg-rose-500 text-white' : t.navIdle
              }`}
            >
              <LogOut className="size-4" /> {armOut ? `Sure? End ${first}'s session` : `Clock ${first} out`}
            </button>
            <button
              type="button" disabled={busy || asked} onClick={ask}
              className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold ${t.radius} ${t.navActive} disabled:opacity-60`}
            >
              {asked ? <><Check className="size-4" /> Request sent</> : busy ? 'Asking…' : <><DoorClosed className="size-4" /> Ask {first} to close</>}
            </button>
          </div>
        </motion.div>
      </motion.div>
    )
  }
  if (dismissed) return null

  return (
    <motion.div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <button type="button" aria-label="Dismiss" onClick={() => setDismissed(true)} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label="Open the till"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto w-full max-w-md overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <div className="flex items-center gap-3 px-5 py-4">
          <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
            <Calculator className="size-5" />
          </span>
          <div className="min-w-0">
            <h3 className={`text-base ${t.heading}`}>Open the till to start your shift</h3>
            <p className={`text-xs ${t.muted}`}>No session is open at {user.branch_name ?? 'your branch'} yet</p>
          </div>
        </div>
        <p className={`px-5 text-sm ${t.muted}`}>
          Opening the till puts the day's money under your session — check-ins, expenses, stock and drawings stay locked until someone opens it.
        </p>
        <div className="flex items-center justify-end gap-2 px-5 py-4">
          <button type="button" onClick={() => setDismissed(true)} className={`px-4 py-2 text-sm font-medium ${t.radius} ${t.navIdle}`}>Not now</button>
          <Link to={`${basePath}/accounts/counter?open`} className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold ${t.radius} ${t.navActive}`}>
            <Calculator className="size-4" /> Open the till
          </Link>
        </div>
      </motion.div>
    </motion.div>
  )
}

/** Step two of the clock-out flow — the waiting receptionist counts each
 *  channel as the holder's session ends, or skips and closes it uncounted.
 *  Counts aren't required on purpose: the money is the holder's to account
 *  for, so every field stays optional and an empty close is the skip path. */
function TillClockOutForm({ t, session, onDone, onBack }: {
  t: Workspace['theme']
  session: TillStatus
  onDone: () => void
  onBack: () => void
}) {
  const profile = useBranchProfile().data
  /** The full session carries the expected figures the counts compare to —
   *  the gate's light status doesn't. */
  const { data } = useApi(() => bnb.tills({ open: '1' }), [session.id])
  const full = (data ?? []).find((s) => s.id === session.id) ?? null
  const [cash, setCash] = useState('')
  const [mpesa, setMpesa] = useState('')
  const [card, setCard] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [flash, setFlash] = useState('')
  const [busy, setBusy] = useState(false)
  const first = session.opened_by_name?.split(' ')[0] ?? 'the holder'

  const channels = [
    { key: 'cash', label: 'cash', expected: full ? Number(full.expected) : null },
    { key: 'mpesa', label: 'M-Pesa', expected: full ? Number(full.expected_mpesa) : null },
    { key: 'visa', label: 'Visa card', expected: full ? Number(full.expected_card) : null },
  ].filter((c) => methodOn(profile, c.key))
  const values: Record<string, string> = { cash, mpesa, visa: card }
  const diffs = channels
    .filter((c) => values[c.key] !== '' && c.expected !== null)
    .map((c) => ({ label: c.label, diff: Number(values[c.key]) - (c.expected ?? 0) }))
  const balanced = diffs.length > 0 && diffs.every((d) => d.diff === 0)

  const submit = async (counts: Partial<TillClose>) => {
    setBusy(true)
    setFlash('')
    setErrors({})
    try {
      await bnb.clockOutTill(session.id, counts)
      onDone()
    } catch (e) {
      const p = parseApiError(e)
      setErrors(p.fields)
      setFlash(p.message)
    } finally {
      setBusy(false)
    }
  }

  const submitCounted = (e: FormEvent) => {
    e.preventDefault()
    const counts: Partial<TillClose> = {}
    if (cash !== '') counts.closing_count = Number(cash)
    if (mpesa !== '') counts.closing_mpesa = Number(mpesa)
    if (card !== '') counts.closing_card = Number(card)
    if (note.trim()) counts.closing_note = note.trim()
    void submit(counts)
  }

  return (
    <motion.div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <button type="button" aria-label="Back" onClick={onBack} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.form
        onSubmit={submitCounted}
        role="dialog" aria-modal="true" aria-label={`End ${first}'s till session`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-md flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <div className="flex items-center gap-3 px-5 py-4">
          <span className={`grid size-10 shrink-0 place-items-center bg-amber-500/15 text-amber-600 dark:text-amber-400 ${t.radius}`}>
            <Calculator className="size-5" />
          </span>
          <div className="min-w-0">
            <h3 className={`text-base ${t.heading}`}>End {first}'s session</h3>
            <p className={`text-xs ${t.muted}`}>Count the drawer on their behalf — or skip</p>
          </div>
        </div>
        <div className="flex flex-col gap-3 overflow-y-auto px-5 pb-1">
          <p className={`text-sm ${t.muted}`}>
            Enter what each channel holds if you've counted it — anything left blank stays uncounted on {first}'s report.
          </p>
          {full && channels.some((c) => c.expected !== null) && (
            <div className={`space-y-1 px-3 py-2.5 text-sm ${t.radius} ${t.chip}`}>
              {channels.map((c) => (
                <div key={c.key} className="flex items-center justify-between gap-3">
                  <span className={t.muted}>Expected — {c.label}</span>
                  <span className="font-semibold">{formatMoney(c.expected ?? 0)}</span>
                </div>
              ))}
            </div>
          )}
          {methodOn(profile, 'cash') && (
            <Input t={t} label="Cash counted" type="number" min="0" step="0.01" autoFocus
              placeholder="Cash counted in the drawer"
              value={cash} onChange={(e) => setCash(e.target.value)} error={errors.closing_count} />
          )}
          {methodOn(profile, 'mpesa') && (
            <Input t={t} label="M-Pesa counted" type="number" min="0" step="0.01" autoFocus={!methodOn(profile, 'cash')}
              placeholder="M-Pesa balance at close"
              value={mpesa} onChange={(e) => setMpesa(e.target.value)} error={errors.closing_mpesa} />
          )}
          {methodOn(profile, 'visa') && (
            <Input t={t} label="Visa card counted" type="number" min="0" step="0.01" autoFocus={!methodOn(profile, 'cash') && !methodOn(profile, 'mpesa')}
              placeholder="Card balance at close"
              value={card} onChange={(e) => setCard(e.target.value)} error={errors.closing_card} />
          )}
          {diffs.length > 0 && (
            <p className={`text-xs ${balanced ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>
              {balanced
                ? 'Balanced — every count matches its expected total.'
                : diffs.map((d) => (d.diff === 0
                    ? `${d.label} balanced`
                    : `${d.label} ${formatMoney(Math.abs(d.diff))} ${d.diff > 0 ? 'over' : 'short'}`)).join(' · ')}
            </p>
          )}
          <Textarea t={t} label="Closing note (optional)" placeholder="Handover notes for the next shift."
            value={note} onChange={(e) => setNote(e.target.value)} error={errors.closing_note} />
          {flash ? <p className="text-xs text-rose-500">{flash}</p> : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-4">
          <button type="button" disabled={busy} onClick={onBack} className={`px-4 py-2 text-sm font-medium ${t.radius} ${t.navIdle} disabled:opacity-60`}>
            Back
          </button>
          <button type="button" disabled={busy} onClick={() => void submit({})} className={`px-4 py-2 text-sm font-semibold ${t.radius} ${t.navIdle} disabled:opacity-60`}>
            {busy ? 'Closing…' : 'Skip — close uncounted'}
          </button>
          <button type="submit" disabled={busy} className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold ${t.radius} ${t.navActive} disabled:opacity-60`}>
            <DoorClosed className="size-4" /> {busy ? 'Closing…' : 'Close the till'}
          </button>
        </div>
      </motion.form>
    </motion.div>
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
  return (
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
    </motion.div>
  )
}

/** Everyone except receptionists (whose till open is their clock-in) must clock
 *  in before using the system. The shift then stays open until the employee
 *  clocks out themselves — the system never ends a shift on its own. */
function AttendanceGate({ workspace, user, basePath, onLogout }: { workspace: Workspace; user: Employee; basePath: string; onLogout: () => void }) {
  const t = workspace.theme
  const mustClock = user.role !== 'branch_receptionist'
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
        Clock in to access the system — your working time is tracked from now until you clock out.{flash ? <span className="mt-1 block text-red-500">{flash}</span> : null}
      </GateModal>
    )
  }

  return null
}

/** The receptionist's notification bell — runs the checkout watcher (the log
 *  fills itself and chimes on new alerts) and carries a live unread badge that
 *  pops each time the count changes. Opens the notifications page. */
function NotificationBell({ workspace, basePath }: { workspace: Workspace; basePath: string }) {
  const t = workspace.theme
  useCheckoutNoticeWatcher()
  const { unread } = useDeskNotices()
  return (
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

export function WorkspaceLayout({ workspace, user, basePath, active, module, account, hideLinks, anchors, onLogout, children }: Props) {
  const t = workspace.theme
  const { resolved } = useTheme()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const bottomItems = useVisibleItems(module?.children ?? (account ? [PROFILE_ITEM, ...(workspace.accountNav ?? [])] : workspace.nav), user).filter((i) => !i.hidden).slice(0, 4)
  const navBase = module ? `${basePath}/${module.slug}` : basePath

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
            <HeaderClock className={t.muted} />
            <RefreshButton t={t} />
            {user.role === 'branch_receptionist' && <NotificationBell workspace={workspace} basePath={basePath} />}
            {(user.role === 'admin' || user.role === 'branch_manager') && <ClearRequestNags t={t} admin={user.role === 'admin'} />}
            <ThemeToggle className={t.iconButton} />
            <UserMenu workspace={workspace} user={user} basePath={basePath} onLogout={onLogout} />
          </div>
        </header>

        <main className="flex-1 px-4 pb-28 pt-6 sm:px-6 md:pb-10 lg:px-8">
          <div className="mx-auto w-full max-w-7xl">
            <TillGate workspace={workspace} user={user} basePath={basePath} />
            <AttendanceGate workspace={workspace} user={user} basePath={basePath} onLogout={onLogout} />
            {user.role === 'branch_receptionist' && <DepartureNags t={t} me={user} />}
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
