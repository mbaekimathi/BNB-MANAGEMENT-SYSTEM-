import { AnimatePresence, motion } from 'framer-motion'
import { BedDouble, CheckCheck, MessageCircle, MessageSquarePlus, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Loading } from '../../components/hr/ui'
import type { Employee } from '../../lib/api'
import { bnb, type Booking, type Room } from '../../lib/bnb'
import { useApi } from '../../lib/hr'
import { sameDay } from '../../lib/notifications'
import { useNow } from '../../lib/time'
import type { WorkspaceTheme } from '../../lib/workspaces'
import { ChatRow, ChatThemeToggle, WaAvatar, wa, Wallpaper } from './chat-ui'
import { AssistantChat, CheckOutChat, InHousePane, VacantRoomsChat } from './InfoChats'
import { dueCheckOuts, fmtD, fmtDT, freeRooms, inHouse } from './wa-util'
import FrontDeskChat from './FrontDeskChat'
import RoomChat from './RoomChat'

type Pane =
  | { kind: 'list' }
  | { kind: 'assistant' }
  | { kind: 'vacant' }
  | { kind: 'checkout' }
  | { kind: 'inhouse' }
  | { kind: 'fd'; room: Room | null }
  | { kind: 'room'; room: Room }

type Filter = 'all' | 'in' | 'reserved' | 'free' | 'departing'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'in', label: 'In house' },
  { id: 'reserved', label: 'Reserved' },
  { id: 'free', label: 'Free' },
  { id: 'departing', label: 'Departing' },
]

/** A room's state from the live bookings — occupied beats reserved beats free. */
function roomState(room: Room, bookings: Booking[], now: number) {
  const occ = bookings.find((b) => b.room === room.id && b.status === 'occupied')
  if (occ) return { live: occ as Booking | undefined, state: occ.end && sameDay(occ.end, now) ? ('departing' as const) : ('in' as const) }
  const res = bookings.find((b) => b.room === room.id && b.status === 'reserved')
  if (res) return { live: res as Booking | undefined, state: 'reserved' as const }
  if (room.status !== 'active') return { live: undefined, state: 'suspended' as const }
  return { live: undefined, state: 'free' as const }
}

/**
 * The front-desk chatbot — a WhatsApp-style launcher that floats over the
 * workspace. The panel stays mounted once opened so an in-progress
 * registration survives closing and reopening the window.
 */
export default function AssistantWidget({ me, t }: { me: Employee; t: WorkspaceTheme }) {
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const show = () => {
    setMounted(true)
    setOpen(true)
  }
  return (
    <>
      {/* Panel — full screen on phones, a floating chat window on desktop. */}
      {mounted && (
        <div
          role="dialog"
          aria-label="Front desk assistant"
          className={`fixed inset-0 z-40 flex flex-col overflow-hidden transition-all duration-200 ${wa.panel} ${wa.text} sm:inset-auto sm:bottom-24 sm:right-5 sm:h-[min(680px,calc(100dvh-8rem))] sm:w-[400px] sm:rounded-2xl sm:shadow-2xl sm:ring-1 sm:ring-black/10 dark:sm:ring-white/10 ${
            open ? 'opacity-100 sm:translate-y-0' : 'pointer-events-none invisible opacity-0 sm:translate-y-3'
          }`}
          style={{ transformOrigin: 'bottom right' }}
        >
          <BotPanel me={me} t={t} onClose={() => setOpen(false)} />
        </div>
      )}
      {/* Launcher — the round chat bubble. */}
      {/* Hidden while the panel is up — the panel header carries the close X. */}
      <motion.button
        type="button"
        onClick={show}
        whileTap={{ scale: 0.92 }}
        aria-label="Open front desk assistant"
        className={`fixed bottom-20 right-4 z-40 size-14 place-items-center rounded-full bg-[#00a884] text-white shadow-lg shadow-black/20 transition hover:bg-[#008069] md:bottom-6 md:right-6 ${open ? 'hidden' : 'grid'}`}
      >
        <MessageCircle className="size-7" />
      </motion.button>
    </>
  )
}

/** The widget's inside — a chat list (the assistant links + one thread per
 *  room) and the conversations themselves, switched by local state. Also
 *  rendered full-page at /branch-receptionist/chat — the chat app the
 *  dashboard's "Front desk chat" link redirects to. `full` turns on the
 *  WhatsApp-Web split view: sidebar left, conversation right. */
export function BotPanel({ me, t, onClose, full }: { me: Employee; t: WorkspaceTheme; onClose: () => void; full?: boolean }) {
  /** The full-page app opens straight on the registration menu — "What are we
   *  doing?" — with the link sidebar beside it; the floating widget keeps the
   *  chat list as its landing. */
  const [pane, setPane] = useState<Pane>(full ? { kind: 'fd', room: null } : { kind: 'list' })
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')

  const bookingsApi = useApi(() => bnb.bookings({ limit: 500 }), [])
  const roomsApi = useApi(bnb.rooms, [])
  const pkgsApi = useApi(bnb.packages, [])
  const tillsApi = useApi(bnb.currentTill, [])
  const bookings = useMemo(() => bookingsApi.data ?? [], [bookingsApi.data])
  const rooms = useMemo(() => [...(roomsApi.data ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })), [roomsApi.data])
  const loaded = !bookingsApi.loading && !roomsApi.loading
  const openTill = tillsApi.data
  const refresh = () => {
    bookingsApi.reload()
    tillsApi.reload()
  }

  const now = useNow(60_000).getTime()
  const free = useMemo(() => freeRooms(rooms, bookings), [rooms, bookings])
  const deps = useMemo(() => dueCheckOuts(bookings, now), [bookings, now])
  const house = useMemo(() => inHouse(bookings), [bookings])
  const assistant = `The ${me.branch_name ?? 'Raya Hotel'} assistant`

  /** Per-room ordering — newest activity first, like a chat list. */
  const roomRows = useMemo(() => {
    const live = bookings.filter((b) => b.status === 'occupied' || b.status === 'reserved')
    return rooms.map((room) => {
      const rs = roomState(room, live, now)
      const times = bookings.filter((b) => b.room === room.id).map((b) => Math.max(new Date(b.created_at).getTime(), new Date(b.start).getTime()))
      return { room, ...rs, lastTs: times.length ? Math.max(...times) : 0 }
    })
  }, [rooms, bookings, now])

  const needle = q.trim().toLowerCase()
  const digitsQ = needle.replace(/\D/g, '')
  const matchText = (r: { room: Room; live?: Booking }) =>
    !needle ||
    r.room.name.toLowerCase().includes(needle) ||
    r.live?.guest_name.toLowerCase().includes(needle) ||
    (digitsQ.length >= 3 && !!r.live?.guest_phone.replace(/\D/g, '').includes(digitsQ))
  const matchFilter = (r: { state: string }) =>
    filter === 'all' ? r.state !== 'suspended' : filter === 'free' ? r.state === 'free' : filter === 'in' ? r.state === 'in' || r.state === 'departing' : filter === 'departing' ? r.state === 'departing' : r.state === 'reserved'
  const shown = roomRows.filter((r) => matchText(r) && matchFilter(r))

  const preview = (r: { room: Room; live?: Booking; state: string }) => {
    if (r.live?.status === 'occupied')
      return <span className="inline-flex items-center gap-1"><CheckCheck className="size-3.5 shrink-0 text-[#3390b8] dark:text-[#53bdeb]" />{r.live.guest_name} · out {fmtD(r.live.end)}</span>
    if (r.live?.status === 'reserved') return <span className="inline-flex items-center gap-1"><CheckCheck className="size-3.5 shrink-0 text-[#3390b8] dark:text-[#53bdeb]" />{r.live.guest_name} · {fmtD(r.live.start)}</span>
    if (r.state === 'suspended') return `${r.room.status_label}${r.room.status_reason ? ` — ${r.room.status_reason}` : ''}`
    return r.room.listed_only ? `${r.room.type_label} · ${r.room.price}/night` : r.room.type_label
  }

  const timeFor = (r: { lastTs: number; live?: Booking; state: string }) => {
    if (r.state === 'departing' && r.live) return fmtDT(r.live.end)
    if (r.live) return fmtD(r.live.start)
    return r.lastTs ? fmtD(new Date(r.lastTs)) : ''
  }

  const back = () => setPane({ kind: 'list' })
  const register = () => setPane({ kind: 'fd', room: null })

  const view = (() => {
    switch (pane.kind) {
      case 'fd':
        return (
          <FrontDeskChat
            key={pane.room?.id ?? 'desk'}
            me={me}
            rooms={rooms}
            bookings={bookings}
            packages={pkgsApi.data ?? []}
            open={openTill}
            presetRoom={pane.room}
            onBack={back}
            onSaved={refresh}
          />
        )
      case 'room':
        return (
          <RoomChat
            key={pane.room.id}
            room={pane.room}
            bookings={bookings}
            open={openTill}
            loaded={loaded}
            onBack={back}
            onChanged={refresh}
            onBook={() => setPane({ kind: 'fd', room: pane.room })}
          />
        )
      case 'assistant':
        return (
          <AssistantChat
            me={me}
            rooms={rooms}
            bookings={bookings}
            onBack={back}
            onVacant={() => setPane({ kind: 'vacant' })}
            onCheckouts={() => setPane({ kind: 'checkout' })}
            onInHouse={() => setPane({ kind: 'inhouse' })}
            onRegister={register}
          />
        )
      case 'vacant':
        return (
          <VacantRoomsChat
            rooms={rooms}
            bookings={bookings}
            onBack={back}
            onBook={(room) => setPane({ kind: 'fd', room })}
            onRegister={register}
          />
        )
      case 'checkout':
        return <CheckOutChat bookings={bookings} onBack={back} onInHouse={() => setPane({ kind: 'inhouse' })} />
      case 'inhouse':
        return <InHousePane bookings={bookings} me={me} onBack={back} />
      default:
        return null
    }
  })()

  const paneKey =
    pane.kind === 'fd' ? `fd-${pane.room?.id ?? 'desk'}` : pane.kind === 'room' ? `room-${pane.room.id}` : pane.kind

  return (
    <div className="flex h-full min-h-0">
      {/* Chat list — the app's sidebar. Full width on phones; a fixed column
          beside the open chat on tablets and desktops in full-page mode. */}
      <div
        className={`h-full min-h-0 w-full flex-col ${pane.kind === 'list' ? 'flex' : 'hidden'} ${
          full ? `md:flex md:w-[min(24rem,40%)] md:shrink-0 md:border-r lg:w-[min(26rem,35%)] ${wa.divider}` : ''
        }`}
      >
        <header className={`flex items-center gap-2.5 px-3 py-2 ${wa.panelSoft}`}>
          <WaAvatar name={me.full_name || me.first_name} photo={me.photo} className="size-10" />
          <div className="min-w-0 flex-1">
            <p className={`truncate text-[15px] font-semibold ${wa.text}`}>{me.branch_name ?? 'Front desk'}</p>
            <p className={`truncate text-[11.5px] ${wa.muted}`}>{openTill ? `Day session open · ${openTill.opened_by_name ?? 'you'}` : 'Day session closed'}</p>
          </div>
          <button
            type="button"
            onClick={() => setPane({ kind: 'fd', room: null })}
            aria-label="New registration"
            title="New registration"
            className={`grid size-10 place-items-center rounded-full transition ${wa.muted} hover:bg-black/5 dark:hover:bg-white/10`}
          >
            <MessageSquarePlus className="size-5" />
          </button>
          <ChatThemeToggle />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={`grid size-10 place-items-center rounded-full transition ${wa.muted} hover:bg-black/5 dark:hover:bg-white/10`}
          >
            <X className="size-5" />
          </button>
        </header>

        {/* Search */}
        <div className={`px-3 pb-2 pt-1 ${wa.panel}`}>
          <div className={`flex items-center gap-3 rounded-lg px-3 py-1.5 ${wa.panelSoft}`}>
            <Search className={`size-4 shrink-0 ${wa.muted}`} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search rooms or guests"
              className={`min-w-0 flex-1 bg-transparent py-1 text-[14px] outline-none placeholder:text-[#667781] dark:placeholder:text-[#8696a0] ${wa.text}`}
            />
          </div>
        </div>

        {/* Filter chips */}
        <div className={`flex gap-2 overflow-x-auto px-3 pb-2 ${wa.panel}`}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium transition ${
                filter === f.id ? 'bg-[#00a884] text-white' : `${wa.chipIn} hover:opacity-80`
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Rows — the assistant links first, then the per-room chats. */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ChatRow
            name={assistant}
            preview="Ask about rooms, check-outs & clients"
            active={pane.kind === 'assistant'}
            onClick={() => setPane({ kind: 'assistant' })}
            right={
              <span className="grid size-5 place-items-center rounded-full bg-[#00a884]/15">
                <MessageCircle className="size-3 text-[#008069] dark:text-[#00a884]" />
              </span>
            }
          />
          <ChatRow
            name="Vacant rooms"
            preview={`${free.length} free right now`}
            active={pane.kind === 'vacant'}
            onClick={() => setPane({ kind: 'vacant' })}
          />
          <ChatRow
            name="Clients to check out"
            preview={`${deps.length} due out today`}
            badge={deps.length || undefined}
            active={pane.kind === 'checkout'}
            onClick={() => setPane({ kind: 'checkout' })}
          />
          <ChatRow
            name="Register client"
            preview="Check in, reserve or day rest — by texting"
            active={pane.kind === 'fd'}
            onClick={register}
            right={
              <span className="grid size-5 place-items-center rounded-full bg-[#00a884]/15">
                <BedDouble className="size-3 text-[#008069] dark:text-[#00a884]" />
              </span>
            }
          />
          <ChatRow
            name="In-house clients"
            preview={`${house.length} in house — rooms & balances`}
            active={pane.kind === 'inhouse'}
            onClick={() => setPane({ kind: 'inhouse' })}
          />
          <p className={`px-4 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider ${wa.muted}`}>Room chats</p>
          {!me.branch ? (
            <p className={`px-4 py-8 text-center text-[13px] ${wa.muted}`}>
              Your account isn't allocated to a branch yet — the front desk comes online once a manager assigns you one.
            </p>
          ) : !loaded && !rooms.length ? (
            <div className="grid place-items-center py-10"><Loading t={t} /></div>
          ) : (
            shown.map((r) => (
              <ChatRow
                key={r.room.id}
                name={r.room.name}
                photo={r.room.photo}
                preview={preview(r)}
                time={timeFor(r)}
                badge={r.state === 'departing' ? 1 : undefined}
                active={pane.kind === 'room' && pane.room.id === r.room.id}
                onClick={() => setPane({ kind: 'room', room: r.room })}
              />
            ))
          )}
          {loaded && me.branch && !shown.length && (
            <p className={`px-4 py-8 text-center text-[13px] ${wa.muted}`}>
              {rooms.length ? 'No rooms match this filter.' : 'No rooms at this branch yet.'}
            </p>
          )}
        </div>
      </div>

      {/* Conversation — on phones it takes over the whole app; on tablets and
          desktops in full-page mode it sits beside the sidebar, WhatsApp-Web
          style, with a welcome screen until a thread is picked. */}
      <div
        className={`h-full min-h-0 min-w-0 flex-1 flex-col ${pane.kind !== 'list' ? 'flex' : 'hidden'} ${
          full ? 'md:flex' : ''
        }`}
      >
        {pane.kind === 'list' ? (
          full ? <WelcomePane /> : null
        ) : (
          <AnimatePresence mode="wait">
            <motion.div
              key={paneKey}
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -24 }}
              transition={{ duration: 0.15 }}
              className="flex h-full min-h-0 flex-col"
            >
              {view}
            </motion.div>
          </AnimatePresence>
        )}
      </div>
    </div>
  )
}

/** WhatsApp Web's empty right column — shown in the full-page app before a
 *  thread is picked. */
function WelcomePane() {
  return (
    <div className={`relative grid h-full place-items-center overflow-hidden ${wa.chatBg}`}>
      <Wallpaper />
      <div className="relative flex max-w-sm flex-col items-center gap-3 px-6 text-center">
        <span className="grid size-16 place-items-center rounded-full bg-[#00a884]/15 text-[#008069] dark:text-[#00a884]">
          <MessageCircle className="size-8" />
        </span>
        <p className={`text-xl font-semibold ${wa.text}`}>The front-desk chat</p>
        <p className={`text-[13.5px] leading-relaxed ${wa.muted}`}>
          Pick a thread on the left — the assistant, vacant rooms, check-outs or the in-house list — or start a
          registration and book a client by texting, step by step.
        </p>
      </div>
    </div>
  )
}
