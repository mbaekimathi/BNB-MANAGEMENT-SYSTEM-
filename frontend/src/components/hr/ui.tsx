import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, CheckCircle2, Inbox, Info, Loader2, X, type LucideIcon } from 'lucide-react'
import { Children, cloneElement, isValidElement, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactElement, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react'
import { Link, type LinkProps } from 'react-router-dom'
import type { Employee } from '../../lib/api'
import type { EmployeeBrief } from '../../lib/hr'
import type { WorkspaceTheme } from '../../lib/workspaces'
import { Avatar } from '../workspace/Avatar'

type T = { t: WorkspaceTheme }

export function PageHeader({ t, icon: Icon, title, text, actions }: T & { icon: LucideIcon; title: string; text: string; actions?: ReactNode }) {
  return (
    <section className={`relative overflow-hidden p-5 sm:p-6 ${t.radius} ${t.card}`}>
      <div className={`pointer-events-none absolute -right-20 -top-24 size-72 rounded-full blur-2xl ${t.glowA}`} />
      <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center">
        <span className={`grid size-14 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
          <Icon className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className={`text-xl sm:text-2xl ${t.heading}`}>{title}</h2>
          <p className={`mt-1 text-sm ${t.muted}`}>{text}</p>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </section>
  )
}

export function Panel({ t, title, actions, children, className = '' }: T & { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`p-4 sm:p-5 ${t.radius} ${t.card} ${className}`}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title && <h3 className={`text-sm ${t.heading}`}>{title}</h3>}
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}

export function Stat({ t, icon: Icon, label, value, hint, i = 0, flat = false }: T & { icon: LucideIcon; label: string; value: ReactNode; hint?: string; i?: number; flat?: boolean }) {
  if (flat) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.05 * i, duration: 0.35 }}
        className="flex items-center gap-3 px-4 py-3"
      >
        <span className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`truncate text-xs ${t.muted}`}>{label}</p>
          {hint && <p className={`truncate text-[11px] ${t.muted}`}>{hint}</p>}
        </div>
        <p className={`shrink-0 text-right text-sm font-semibold tabular-nums ${t.heading}`}>{value}</p>
      </motion.div>
    )
  }
  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.05 * i, duration: 0.35 }}
      className={`stat-card flex items-center gap-3 p-3 ${t.radius} ${t.card}`}
    >
      <span className={`grid size-9 shrink-0 place-items-center sm:size-10 ${t.radius} ${t.iconBox}`}>
        <Icon className="size-4" />
      </span>
      <div className="min-w-0">
        <p className={`truncate text-[10px] ${t.muted}`}>{label}</p>
        <p className={`truncate text-sm tabular-nums sm:text-base ${t.heading}`}>{value}</p>
        {hint && <p className={`text-[10px] leading-tight ${t.muted}`}>{hint}</p>}
      </div>
    </motion.div>
  )
}

type StatSide = { icon: LucideIcon; label: string; value: ReactNode; hint?: string }

/** Two stats merged into one compact card — label over value on each side of a
 *  divider so related figures can be compared at a glance. Takes one grid cell
 *  inside StatGroup; collapses to one combined row on phones. */
export function StatPair({ t, a, b, i = 0, flat = false }: T & { a: StatSide; b: StatSide; i?: number; flat?: boolean }) {
  const side = ({ label, value, hint }: StatSide, last: boolean) => (
    <div className={`min-w-0 flex-1 ${last ? 'pl-3' : 'pr-3'}`}>
      <p className={`truncate text-[10px] ${t.muted}`}>{label}</p>
      <p className={`truncate text-sm tabular-nums sm:text-base ${t.heading}`}>{value}</p>
      {hint && <p className={`text-[10px] leading-tight ${t.muted}`}>{hint}</p>}
    </div>
  )
  if (flat) {
    const Icon = a.icon
    return (
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.05 * i, duration: 0.35 }}
        className="flex items-center gap-3 px-4 py-3"
      >
        <span className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`truncate text-xs ${t.muted}`}>{a.label} · {b.label}</p>
          {(a.hint || b.hint) && <p className={`truncate text-[11px] ${t.muted}`}>{[a.hint, b.hint].filter(Boolean).join(' · ')}</p>}
        </div>
        <p className={`shrink-0 text-right text-sm font-semibold tabular-nums ${t.heading}`}>
          {a.value} <span className={`font-normal ${t.muted}`}>·</span> {b.value}
        </p>
      </motion.div>
    )
  }
  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.05 * i, duration: 0.35 }}
      className={`stat-card flex items-center divide-x divide-slate-900/10 p-3 dark:divide-white/10 ${t.radius} ${t.card}`}
    >
      {side(a, false)}
      {side(b, true)}
    </motion.div>
  )
}

/** A row of stat summaries — one divided list panel on phones, a card grid on
 *  sm+. `cols` sets the extra grid columns at lg/xl. */
export function StatGroup({ t, children, cols = 'lg:grid-cols-4' }: T & { children: ReactNode; cols?: string }) {
  const items = Children.toArray(children)
  return (
    <>
      <section className={`divide-y divide-slate-900/10 sm:hidden dark:divide-white/10 ${t.radius} ${t.card}`}>
        {items.map((c) => (isValidElement(c) ? cloneElement(c as ReactElement<{ flat?: boolean }>, { flat: true }) : c))}
      </section>
      <div className={`stat-cards hidden gap-3 sm:grid sm:grid-cols-2 sm:gap-4 ${cols}`}>{items}</div>
    </>
  )
}

const TONES: Record<Tone, string> = {
  green: 'bg-emerald-500/12 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300',
  amber: 'bg-amber-500/12 text-amber-700 ring-amber-500/30 dark:text-amber-300',
  red: 'bg-rose-500/12 text-rose-700 ring-rose-500/30 dark:text-rose-300',
  slate: 'bg-slate-500/12 text-slate-600 ring-slate-500/30 dark:text-slate-300',
  blue: 'bg-sky-500/12 text-sky-700 ring-sky-500/30 dark:text-sky-300',
}
export type Tone = 'green' | 'amber' | 'red' | 'slate' | 'blue'

export function Pill({ tone = 'slate', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${TONES[tone]}`}>{children}</span>
}

export function Button({ t, variant = 'primary', busy, children, className = '', ...props }: T & ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger'; busy?: boolean }) {
  const look =
    variant === 'primary'
      ? `${t.brandMark} hover:brightness-110`
      : variant === 'danger'
        ? 'text-rose-600 ring-1 ring-inset ring-rose-500/40 hover:bg-rose-500/10 dark:text-rose-300'
        : `${t.chip} hover:brightness-95 dark:hover:brightness-125`
  return (
    <button
      type="button"
      disabled={busy || props.disabled}
      className={`inline-flex h-9 items-center justify-center gap-1.5 px-3.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${t.radius} ${look} ${className}`}
      {...props}
    >
      {busy && <Loader2 className="size-3.5 animate-spin" />}
      {children}
    </button>
  )
}

/** A router Link styled like the ghost Button — for actions that navigate. */
export function LinkButton({ t, children, className = '', ...props }: T & LinkProps & { children: ReactNode }) {
  return (
    <Link
      className={`inline-flex h-9 items-center justify-center gap-1.5 px-3.5 text-xs font-semibold transition hover:brightness-95 dark:hover:brightness-125 ${t.radius} ${t.chip} ${className}`}
      {...props}
    >
      {children}
    </Link>
  )
}

const control = (t: WorkspaceTheme) =>
  `h-10 w-full min-w-0 bg-transparent px-3 text-sm outline-none transition focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`

export function Input({ t, label, error, ...props }: T & InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      {label && <span className={`text-[11px] font-medium ${t.muted}`}>{label}</span>}
      <input className={`${control(t)} ${error ? 'ring-1 ring-rose-500/60' : ''} [color-scheme:light] dark:[color-scheme:dark]`} {...props} />
      {error && <span className="text-[11px] text-rose-500">{error}</span>}
    </label>
  )
}

/** Segmented 6-digit PIN — an invisible input carries the value while the
 *  boxes mirror each digit. Used wherever a staff code confirms an action.
 *  `onComplete` fires the moment the sixth digit lands, so approvals can
 *  submit themselves instead of waiting for the confirm button. */
export function PinField({ t, value, onChange, onComplete, label = 'Staff 6-digit code', error, autoFocus = true }: T & {
  value: string
  onChange: (code: string) => void
  onComplete?: (code: string) => void
  label?: string
  error?: string
  autoFocus?: boolean
}) {
  const codeRef = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-col items-center gap-1">
      {label && <span className={`text-[11px] font-medium ${t.muted}`}>{label}</span>}
      <div className="relative w-fit cursor-text" onClick={() => codeRef.current?.focus()}>
        <input
          ref={codeRef}
          inputMode="numeric"
          autoComplete="off"
          autoFocus={autoFocus}
          maxLength={6}
          aria-label={label}
          value={value}
          onChange={(e) => {
            const next = e.target.value.replace(/\D/g, '').slice(0, 6)
            onChange(next)
            if (next.length === 6) onComplete?.(next)
          }}
          className="absolute inset-0 z-10 w-full opacity-0"
        />
        <div className="grid grid-cols-6 gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <span
              key={i}
              className={`grid size-10 place-items-center text-lg font-bold tabular-nums transition sm:size-11 ${t.radius} ${t.chip} ${
                i === value.length ? `${t.ring} ring-2` : ''
              } ${value[i] ? t.heading : t.muted}`}
            >
              {value[i] ? '●' : ''}
            </span>
          ))}
        </div>
      </div>
      {error && <span className="text-[11px] text-rose-500">{error}</span>}
    </div>
  )
}

export function Textarea({ t, label, error, ...props }: T & TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string; error?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      {label && <span className={`text-[11px] font-medium ${t.muted}`}>{label}</span>}
      <textarea className={`min-h-20 w-full min-w-0 bg-transparent px-3 py-2 text-sm outline-none transition focus:ring-2 ${t.radius} ${t.chip} ${t.ring} ${error ? 'ring-1 ring-rose-500/60' : ''}`} {...props} />
      {error && <span className="text-[11px] text-rose-500">{error}</span>}
    </label>
  )
}

export function Select({ t, label, error, children, ...props }: T & SelectHTMLAttributes<HTMLSelectElement> & { label?: string; error?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      {label && <span className={`text-[11px] font-medium ${t.muted}`}>{label}</span>}
      <select className={`${control(t)} ${error ? 'ring-1 ring-rose-500/60' : ''} [&>option]:bg-white [&>option]:text-slate-900 dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100`} {...props}>
        {children}
      </select>
      {error && <span className="text-[11px] text-rose-500">{error}</span>}
    </label>
  )
}

export function Loading({ t, rows = 4 }: T & { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`relative h-14 overflow-hidden ${t.radius} ${t.chip} opacity-70`}>
          <div
            className="absolute inset-0 animate-shimmer bg-[linear-gradient(100deg,transparent_25%,rgba(255,255,255,0.55)_50%,transparent_75%)] bg-[length:220%_100%] dark:bg-[linear-gradient(100deg,transparent_25%,rgba(255,255,255,0.09)_50%,transparent_75%)]"
            style={{ animationDelay: `${i * 140}ms` }}
          />
        </div>
      ))}
    </div>
  )
}

export function ErrorNote({ message, onRetry, t }: T & { message: string; onRetry?: () => void }) {
  return (
    <div className={`flex flex-wrap items-center gap-3 p-4 text-sm text-rose-600 ring-1 ring-inset ring-rose-500/30 dark:text-rose-300 ${t.radius}`}>
      <AlertTriangle className="size-4 shrink-0" />
      <span className="flex-1">{message}</span>
      {onRetry && <Button t={t} variant="ghost" onClick={onRetry}>Try again</Button>}
    </div>
  )
}

export function Empty({ t, icon: Icon = Inbox, title, text }: T & { icon?: LucideIcon; title: string; text?: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <span className={`grid size-12 place-items-center ${t.radius} ${t.iconBox}`}>
        <Icon className="size-5" />
      </span>
      <p className={`text-sm ${t.heading}`}>{title}</p>
      {text && <p className={`max-w-sm text-xs ${t.muted}`}>{text}</p>}
    </div>
  )
}

/** How long a toast stays up — errors linger a little longer so they can be read. */
const FLASH_MS = 5_000
const FLASH_ERR_MS = 8_000

const FLASH_ICON: Record<Tone, LucideIcon> = {
  green: CheckCircle2,
  amber: AlertTriangle,
  red: AlertTriangle,
  slate: Info,
  blue: Info,
}
const FLASH_BAR: Record<Tone, string> = {
  green: 'bg-emerald-500',
  amber: 'bg-amber-500',
  red: 'bg-rose-500',
  slate: 'bg-slate-400',
  blue: 'bg-sky-500',
}
const FLASH_TEXT: Record<Tone, string> = {
  green: 'text-emerald-600 dark:text-emerald-400',
  amber: 'text-amber-600 dark:text-amber-400',
  red: 'text-rose-600 dark:text-rose-400',
  slate: 'text-slate-500 dark:text-slate-400',
  blue: 'text-sky-600 dark:text-sky-400',
}

/** One toast instance — keyed on the message, so every new message remounts it
 *  with a fresh countdown. Holds its own open state: the timer or the X flips
 *  it closed and the inner AnimatePresence plays the slide-out. */
function FlashToast({ message, tone }: { message: string; tone: Tone }) {
  const [open, setOpen] = useState(true)
  const ms = tone === 'red' ? FLASH_ERR_MS : FLASH_MS

  useEffect(() => {
    const t = setTimeout(() => setOpen(false), ms)
    return () => clearTimeout(t)
  }, [ms])

  const Icon = FLASH_ICON[tone]
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role={tone === 'red' ? 'alert' : 'status'}
          initial={{ opacity: 0, y: 16, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 400, damping: 32 }}
          className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] right-5 z-[90] w-[min(24rem,calc(100vw-2.5rem))] overflow-hidden rounded-xl bg-white text-slate-800 shadow-2xl ring-1 ring-slate-900/10 dark:bg-slate-900 dark:text-slate-100 dark:ring-white/10"
        >
          <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${FLASH_BAR[tone]}`} />
          <div className="flex items-start gap-3 py-3 pl-4 pr-2.5">
            <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${FLASH_TEXT[tone]}`} />
            <p className="min-w-0 flex-1 text-xs font-medium leading-relaxed">{message}</p>
            <button
              type="button"
              onClick={() => setOpen(false)}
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
            className={`block h-0.5 origin-left ${FLASH_BAR[tone]} opacity-50`}
          />
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Action feedback as a floating toast — pops in at the bottom-right over the
 *  page (and any open dialog), then closes itself after a few seconds. The X
 *  dismisses early; a slim bar drains to show the time left. `sticky` keeps
 *  the old in-flow banner for messages that must persist (form hints). */
export function Flash({ message, tone = 'green', sticky = false }: { message: string; tone?: Tone; sticky?: boolean }) {
  if (sticky) {
    return (
      <AnimatePresence>
        {message && (
          <motion.p
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className={`rounded-lg px-3 py-2 text-xs ring-1 ring-inset ${TONES[tone]}`}
            role="status"
          >
            {message}
          </motion.p>
        )}
      </AnimatePresence>
    )
  }
  return createPortal(
    <AnimatePresence>
      {message && <FlashToast key={message} message={message} tone={tone} />}
    </AnimatePresence>,
    document.body,
  )
}

export function Person({ t, user, sub }: T & { user: Employee | EmployeeBrief; sub?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar user={user as Employee} className={`size-10 ${t.radius}`} ring={t.ring} />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold">{user.full_name}</p>
        <p className={`truncate text-xs ${t.muted}`}>{sub ?? `${user.code} · ${user.role_label}`}</p>
      </div>
    </div>
  )
}

export function Row({ t, children, i = 0 }: T & { children: ReactNode; i?: number }) {
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: -12 }}
      transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
      className={`flex flex-col gap-3 p-3 sm:flex-row sm:items-center ${t.radius} ${t.chip}`}
    >
      {children}
    </motion.li>
  )
}
