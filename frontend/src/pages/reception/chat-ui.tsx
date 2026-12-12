import { motion } from 'framer-motion'
import { CheckCheck, Mic, Moon, Paperclip, Send, Smile, Sun } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { useTheme } from '../../context/ThemeContext'

/** WhatsApp palette — the same hues the real app uses in light and dark mode. */
export const wa = {
  panel: 'bg-white dark:bg-[#111b21]',
  panelSoft: 'bg-[#f0f2f5] dark:bg-[#202c33]',
  chatBg: 'bg-[#efeae2] dark:bg-[#0b141a]',
  accent: '#00a884',
  accentDark: '#008069',
  divider: 'border-[#c2ccd2] dark:border-[#222d34]',
  text: 'text-[#111b21] dark:text-[#e9edef]',
  muted: 'text-[#54656f] dark:text-[#8696a0]',
  bubbleIn: 'bg-white dark:bg-[#202c33] text-[#111b21] dark:text-[#e9edef]',
  bubbleOut: 'bg-[#d9fdd3] dark:bg-[#005c4b] text-[#111b21] dark:text-[#e9edef]',
  chipIn: 'bg-[#e9edef] text-[#3b4a54] dark:bg-[#233138] dark:text-[#8696a0]',
  hoverRow: 'hover:bg-[#f5f6f6] dark:hover:bg-[#202c33]',
  input: 'bg-white dark:bg-[#2a3942]',
}

/** Stable avatar background picked from the name — like WhatsApp's letter avatars. */
const AV_COLORS = ['#00a884', '#008069', '#0ea5e9', '#8b5cf6', '#e1705a', '#d4a017', '#5b8c5a', '#b0578d', '#3a7ca5', '#c25e7e']
export const avColor = (name: string) => {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AV_COLORS[h % AV_COLORS.length]
}

export const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()

export function WaAvatar({ name, photo, className = 'size-12', text = 'text-sm' }: { name: string; photo?: string | null; className?: string; text?: string }) {
  if (photo) return <img src={photo} alt={name} className={`${className} shrink-0 rounded-full object-cover`} />
  return (
    <span
      className={`grid ${className} shrink-0 select-none place-items-center rounded-full font-semibold text-white ${text}`}
      style={{ backgroundColor: avColor(name || '?') }}
    >
      {initials(name || '?')}
    </span>
  )
}

/** One chat-list row — avatar, name, last-message preview, time and a green unread badge. */
export function ChatRow({ name, photo, preview, time, badge, active, muted, onClick, right }: {
  name: string; photo?: string | null; preview: ReactNode; time?: string; badge?: number
  active?: boolean; muted?: boolean; onClick: () => void; right?: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition ${wa.hoverRow} ${active ? 'bg-[#f0f2f5] dark:bg-[#2a3942]' : ''}`}
    >
      <WaAvatar name={name} photo={photo} />
      <span className={`min-w-0 flex-1 border-t py-2.5 ${wa.divider} ${active ? 'border-transparent' : ''}`}>
        <span className="flex items-baseline justify-between gap-2">
          <span className={`truncate text-[15px] ${wa.text} ${muted ? 'italic' : ''}`}>{name}</span>
          <span className={`shrink-0 text-[11px] ${badge ? 'font-semibold text-[#008069] dark:text-[#00a884]' : wa.muted}`}>{time}</span>
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-2">
          <span className={`truncate text-[13px] ${wa.muted}`}>{preview}</span>
          <span className="flex shrink-0 items-center gap-1">
            {right}
            {!!badge && (
              <span className="grid min-w-5 place-items-center rounded-full bg-[#25d366] px-1.5 py-0.5 text-[11px] font-bold text-white">
                {badge}
              </span>
            )}
          </span>
        </span>
      </span>
    </button>
  )
}

export const fmtTime = (ts: number | string) =>
  new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The chat app's own light/dark switch — flips the app theme, so every
 *  `dark:` class in the `wa` palette follows. */
export function ChatThemeToggle() {
  const { resolved, toggle } = useTheme()
  const dark = resolved === 'dark'
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`grid size-10 place-items-center rounded-full transition ${wa.muted} hover:bg-black/5 dark:hover:bg-white/10`}
    >
      {dark ? <Sun className="size-5" /> : <Moon className="size-5" />}
    </button>
  )
}

/** The WhatsApp double-tick — grey when sent, blue once "read" (saved). The
 *  light-mode blues/greys sit a step darker than WhatsApp's so they stay
 *  legible on the pale green outgoing bubble. */
export function Ticks({ read = true }: { read?: boolean }) {
  return (
    <CheckCheck
      className={`size-[15px] ${read ? 'text-[#3390b8] dark:text-[#53bdeb]' : 'text-[#54656f] dark:text-[#8696a0]'}`}
    />
  )
}

/** A message bubble. `side` in = left/white, out = right/green; `sys` = centred chip. */
export function Bubble({ side, ts, read, children, wide }: { side: 'in' | 'out'; ts: number; read?: boolean; children: ReactNode; wide?: boolean }) {
  const out = side === 'out'
  return (
    <motion.div
      initial={{ opacity: 0, y: 10, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.18 }}
      className={`flex ${out ? 'justify-end' : 'justify-start'} px-3 sm:px-8`}
    >
      <div
        className={`relative mt-1.5 rounded-lg px-2.5 pb-1.5 pt-1.5 text-[14.2px] leading-snug shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${
          out ? wa.bubbleOut : wa.bubbleIn
        } ${wide ? 'w-full max-w-[560px]' : 'max-w-[85%] sm:max-w-[70%]'} ${
          out ? 'rounded-tr-none' : 'rounded-tl-none'
        }`}
      >
        {children}
        <span className={`float-right mb-0.5 ml-2 mt-1 flex translate-y-1 items-center gap-1 text-[11px] ${wa.muted}`}>
          {fmtTime(ts)}
          {out && <Ticks read={read} />}
        </span>
      </div>
    </motion.div>
  )
}

/** Centred date / notice chip — "TODAY" or the encryption notice. */
export function SysChip({ children }: { children: ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex justify-center px-4 pt-3">
      <span className="rounded-lg bg-[#fdf3c6] px-3 py-1.5 text-center text-[12px] font-medium text-[#3b4a54] shadow-sm dark:bg-[#182229] dark:font-normal dark:text-[#8696a0]">
        {children}
      </span>
    </motion.div>
  )
}

/** Quick-reply buttons under a bot message — WhatsApp interactive-message style. */
export function ChipBar({ chips, onPick, disabled }: {
  chips: { act: string; label: string }[]
  onPick: (act: string) => void
  disabled?: boolean
}) {
  if (!chips.length) return null
  return (
    <div className="flex justify-start px-3 pb-1 sm:px-8">
      <div className="flex max-w-[85%] flex-wrap gap-2 sm:max-w-[70%]">
        {chips.map((c) => (
          <button
            key={c.act}
            type="button"
            disabled={disabled}
            onClick={() => onPick(c.act)}
            className="rounded-full border border-[#008069]/60 bg-white px-3.5 py-1.5 text-[13px] font-medium text-[#008069] shadow-sm transition hover:bg-[#008069] hover:text-white disabled:cursor-default disabled:opacity-45 dark:border-[#00a884]/50 dark:bg-transparent dark:text-[#00a884] dark:hover:bg-[#00a884]"
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** The three-dots "typing…" indicator shown while the bot composes a reply. */
export function TypingBubble() {
  return (
    <div className="flex justify-start px-3 sm:px-8">
      <div className={`mt-1.5 flex items-center gap-1.5 rounded-lg rounded-tl-none px-4 py-3 shadow-sm ${wa.bubbleIn}`}>
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="size-2 rounded-full bg-[#667781] dark:bg-[#8696a0]"
            animate={{ opacity: [0.3, 1, 0.3], y: [0, -3, 0] }}
            transition={{ duration: 1, repeat: Infinity, delay: i * 0.18 }}
          />
        ))}
      </div>
    </div>
  )
}

/** WhatsApp's doodle wallpaper — a faint repeating SVG tile over the chat colour. */
export function Wallpaper() {
  // One 240px tile of faint line doodles (bubble, star, phone, heart) drawn in
  // the foreground colour at very low opacity — light and dark variants.
  const tile = (fg: string, op: number) =>
    `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='240' viewBox='0 0 240 240'%3E%3Cg fill='none' stroke='${fg}' stroke-opacity='${op}' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M30 40h44a10 10 0 0 1 10 10v24a10 10 0 0 1-10 10H52l-14 12v-12h-8a10 10 0 0 1-10-10V50a10 10 0 0 1 10-10z'/%3E%3Cpath d='M170 30l5 12 12 5-12 5-5 12-5-12-12-5 12-5z'/%3E%3Ccircle cx='200' cy='150' r='16'/%3E%3Cpath d='M196 150h8M200 146v8'/%3E%3Cpath d='M60 170c-8-8-20-2-20 8 0 12 20 22 20 22s20-10 20-22c0-10-12-16-20-8z'/%3E%3Cpath d='M120 90a8 8 0 0 1 8 8v30a8 8 0 0 1-8 8h-14l-10 10v-10h-8a8 8 0 0 1-8-8V98a8 8 0 0 1 8-8z'/%3E%3Cpath d='M150 190c4-4 12-4 16 0l6 6c2 2 2 5 0 7l-6 6c-14-2-26-14-28-28l6-6c2-2 5-2 7 0z'/%3E%3Ccircle cx='40' cy='130' r='7'/%3E%3Cpath d='M210 80l3 7 7 3-7 3-3 7-3-7-7-3 7-3z'/%3E%3C/g%3E%3C/svg%3E")`
  return (
    <>
      <div className="absolute inset-0 dark:hidden" style={{ backgroundImage: tile('%2386919a', 0.35) }} />
      <div className="absolute inset-0 hidden dark:block" style={{ backgroundImage: tile('%23e9edef', 0.06) }} />
    </>
  )
}

/** The bottom composer — emoji + attach icons, pill input, mic/send round button. */
export function Composer({ value, onChange, onSend, placeholder = 'Type a message', disabled }: {
  value: string; onChange: (v: string) => void; onSend: () => void; placeholder?: string; disabled?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  const send = () => {
    if (!value.trim() || disabled) return
    onSend()
  }
  return (
    <div className={`flex items-end gap-1.5 px-2 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] sm:px-4 ${wa.panelSoft}`}>
      <div className={`flex min-w-0 flex-1 items-center gap-1 rounded-3xl px-2 py-1 ${wa.input}`}>
        <button type="button" tabIndex={-1} aria-label="Emoji" className={`grid size-9 shrink-0 place-items-center rounded-full ${wa.muted}`}>
          <Smile className="size-6" />
        </button>
        <input
          ref={ref}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
          placeholder={placeholder}
          className={`min-w-0 flex-1 bg-transparent py-2 text-[15px] outline-none placeholder:text-[#667781] dark:placeholder:text-[#8696a0] ${wa.text} disabled:opacity-60`}
        />
        <button type="button" tabIndex={-1} aria-label="Attach" className={`grid size-9 shrink-0 place-items-center rounded-full ${wa.muted}`}>
          <Paperclip className="size-5 -rotate-45" />
        </button>
      </div>
      <button
        type="button"
        onClick={send}
        disabled={disabled}
        aria-label={value.trim() ? 'Send' : 'Voice message'}
        className="grid size-11 shrink-0 place-items-center rounded-full bg-[#00a884] text-white shadow-md transition hover:bg-[#008069] disabled:opacity-50"
      >
        {value.trim() ? <Send className="size-5 -translate-x-px translate-y-px" /> : <Mic className="size-5" />}
      </button>
    </div>
  )
}
export function ChatScroll({ children, deps }: { children: ReactNode; deps: unknown[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return (
    <div ref={ref} className="relative flex-1 overflow-y-auto overscroll-contain pb-3">
      {children}
    </div>
  )
}
