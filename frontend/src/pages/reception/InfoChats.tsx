import { ArrowLeft, BedDouble, DoorOpen, LogOut, Search, Users } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Employee } from '../../lib/api'
import { clientKey, type Booking, type Room } from '../../lib/bnb'
import { formatMoney } from '../../lib/hr'
import { fmtTime, sameDay } from '../../lib/notifications'
import { clientPath } from '../../lib/roles'
import { useNow } from '../../lib/time'
import { Bubble, ChipBar, ChatScroll, ChatThemeToggle, Composer, SysChip, Wallpaper, WaAvatar, wa } from './chat-ui'
import { dueCheckOuts, fmtD, fmtDT, freeRooms, inHouse } from './wa-util'

interface Msg {
  id: number
  side: 'in' | 'out'
  ts: number
  text?: ReactNode
  widget?: ReactNode
  chips?: { act: string; label: string }[]
}

/** The shared message plumbing — push, instant bot replies and chip consume,
 *  the same pattern the registration and room chats use. */
function useChat() {
  const [msgs, setMsgs] = useState<Msg[]>([])
  const idRef = useRef(1)

  const push = useCallback((m: Omit<Msg, 'id' | 'ts'>) => {
    setMsgs((ms) => [...ms, { ...m, id: idRef.current++, ts: Date.now() }])
  }, [])

  const bot = useCallback((items: Omit<Msg, 'id' | 'ts' | 'side'>[]) => {
    items.forEach((m) => push({ ...m, side: 'in' }))
  }, [push])

  const say = useCallback((text: ReactNode) => push({ side: 'out', text }), [push])
  const consume = useCallback((id: number) => {
    setMsgs((ms) => ms.map((m) => (m.chips && m.id <= id ? { ...m, chips: undefined } : m)))
  }, [])

  return { msgs, push, bot, say, consume }
}

/** WhatsApp header + wallpaper frame every info thread sits inside. */
function Shell({ name, sub, icon, onBack, children }: {
  name: string
  sub: string
  icon: ReactNode
  onBack?: () => void
  children: ReactNode
}) {
  return (
    <div className={`flex h-full min-h-0 flex-col ${wa.chatBg}`}>
      <header className={`flex items-center gap-2 px-2 py-1.5 sm:gap-3 sm:px-4 ${wa.panelSoft}`}>
        {onBack && (
          <button type="button" onClick={onBack} aria-label="Back" className={`grid size-9 place-items-center rounded-full ${wa.muted}`}>
            <ArrowLeft className="size-5" />
          </button>
        )}
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#00a884]/15 text-[#008069] dark:text-[#00a884]">{icon}</span>
        <div className="min-w-0 flex-1">
          <p className={`truncate text-[15px] font-medium ${wa.text}`}>{name}</p>
          <p className={`truncate text-[12.5px] ${wa.muted}`}>{sub}</p>
        </div>
        <ChatThemeToggle />
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Wallpaper />
        {children}
      </div>
    </div>
  )
}

function Thread({ msgs, onChip, top, disabled }: {
  msgs: Msg[]
  onChip: (m: Msg, act: string) => void
  /** Static chips/cards pinned to the top of the scroll — date and notice. */
  top?: ReactNode
  disabled?: boolean
}) {
  return (
    <ChatScroll deps={[msgs.length]}>
      {top}
      {msgs.map((m) => (
        <div key={m.id}>
          <Bubble side={m.side} ts={m.ts} read wide={!!m.widget}>
            {m.text && <div className="whitespace-pre-wrap break-words">{m.text}</div>}
            {m.widget}
          </Bubble>
          {m.chips && <ChipBar chips={m.chips} disabled={disabled} onPick={(act) => onChip(m, act)} />}
        </div>
      ))}
    </ChatScroll>
  )
}

/* ---------- The Raya Hotel assistant ---------- */

const ASSISTANT_CHIPS = [
  { act: 'vacant', label: 'Vacant rooms' },
  { act: 'checkout', label: 'Clients to check out' },
  { act: 'inhouse', label: 'In-house clients' },
  { act: 'register', label: 'Register a client' },
]

/**
 * The branch's info assistant — a WhatsApp bot thread. Ask it (or tap the
 * quick replies) for vacant rooms, today's check-outs and the in-house list;
 * it posts the answers and links through to the full threads.
 */
export function AssistantChat({ me, rooms, bookings, onBack, onVacant, onCheckouts, onInHouse, onRegister }: {
  me: Employee
  rooms: Room[]
  bookings: Booking[]
  onBack?: () => void
  onVacant: () => void
  onCheckouts: () => void
  onInHouse: () => void
  onRegister: () => void
}) {
  const { msgs, bot, say, consume } = useChat()
  const [text, setText] = useState('')
  const seeded = useRef(false)
  const name = `The ${me.branch_name ?? 'Raya Hotel'} assistant`

  const now = useNow(60_000).getTime()
  const free = useMemo(() => freeRooms(rooms, bookings), [rooms, bookings])
  const deps = useMemo(() => dueCheckOuts(bookings, now), [bookings, now])
  const house = useMemo(() => inHouse(bookings), [bookings])

  const vacantAnswer = (full = false) =>
    bot([
      {
        text: free.length
          ? `${free.length} room${free.length === 1 ? '' : 's'} free right now:\n${(full ? free : free.slice(0, 10))
              .map((r) => `• ${r.name} — ${r.type_label}, sleeps ${r.capacity}${r.listed_only ? ` · ${formatMoney(r.price)}/night` : ''}`)
              .join('\n')}${!full && free.length > 10 ? `\n…and ${free.length - 10} more.` : ''}`
          : 'Nothing is free right now — every room is occupied, reserved or out of service.',
      },
      {
        text: 'Need anything else?',
        chips: [
          ...(!full && free.length > 10 ? [{ act: 'all:vacant', label: `Show all ${free.length} rooms` }] : []),
          { act: 'go:vacant', label: 'Open vacant rooms' },
          { act: 'register', label: 'Register a client' },
          { act: 'menu', label: 'Back to menu' },
        ],
      },
    ])

  const checkoutAnswer = (full = false) =>
    bot([
      {
        text: deps.length
          ? `${deps.length} guest${deps.length === 1 ? '' : 's'} due to check out:\n${(full ? deps : deps.slice(0, 10))
              .map((b) => `• ${b.guest_name} — ${b.room_name} · out ${fmtTime(b.end)} · bal ${formatMoney(b.balance)}`)
              .join('\n')}${!full && deps.length > 10 ? `\n…and ${deps.length - 10} more.` : ''}`
          : `Nobody is due out today — ${house.length} guest${house.length === 1 ? '' : 's'} in house.`,
      },
      {
        text: 'Need anything else?',
        chips: [
          ...(!full && deps.length > 10 ? [{ act: 'all:checkout', label: `Show all ${deps.length}` }] : []),
          { act: 'go:checkout', label: 'Open check-out list' },
          { act: 'go:inhouse', label: 'In-house clients' },
          { act: 'menu', label: 'Back to menu' },
        ],
      },
    ])

  const inHouseAnswer = () => {
    const owing = house.reduce((n, b) => n + Math.max(0, Number(b.balance)), 0)
    return bot([
      {
        text: house.length
          ? `${house.length} booking${house.length === 1 ? '' : 's'} in house — ${formatMoney(owing)} still to collect in balances. The In-house clients list shows every guest with their room and balance.`
          : 'Nobody is checked in right now.',
      },
      {
        text: 'Need anything else?',
        chips: [
          { act: 'go:inhouse', label: 'Open the list' },
          { act: 'register', label: 'Register a client' },
          { act: 'menu', label: 'Back to menu' },
        ],
      },
    ])
  }

  useEffect(() => {
    if (seeded.current) return
    seeded.current = true
    bot([{ text: 'What do you need?', chips: ASSISTANT_CHIPS }])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const menu = () => bot([{ text: 'What do you need?', chips: ASSISTANT_CHIPS }])

  /** What one option does — shared by the in-message chips and the bar of
   *  always-on options pinned above the composer. */
  const run = (act: string, label: string) => {
    switch (act) {
      case 'vacant': say(label); return vacantAnswer()
      case 'all:vacant': say(label); return vacantAnswer(true)
      case 'checkout': say(label); return checkoutAnswer()
      case 'all:checkout': say(label); return checkoutAnswer(true)
      case 'inhouse': say(label); return inHouseAnswer()
      case 'register': return onRegister()
      case 'go:vacant': return onVacant()
      case 'go:checkout': return onCheckouts()
      case 'go:inhouse': return onInHouse()
      case 'menu': say(label); return menu()
    }
  }

  const onChip = (m: Msg, act: string) => {
    consume(m.id)
    return run(act, m.chips?.find((c) => c.act === act)?.label ?? act)
  }

  const onSend = () => {
    const v = text.trim()
    if (!v) return
    setText('')
    say(v)
    const q = v.toLowerCase()
    if (/vacant|free|available|empty/.test(q)) return vacantAnswer()
    if (/check.?out|depart|leaving|leav/.test(q)) return checkoutAnswer()
    if (/in.?house|guest|client|stay|balance/.test(q)) return inHouseAnswer()
    if (/register|book|check.?in|reserv/.test(q)) return onRegister()
    bot([{ text: `I can pull the vacant rooms, today's check-outs or the in-house list — or take you to register a client.`, chips: ASSISTANT_CHIPS }])
  }

  return (
    <Shell name={name} sub="online" icon={<DoorOpen className="size-5" />} onBack={onBack}>
      <Thread
        msgs={msgs}
        onChip={onChip}
        top={
          <>
            <SysChip>TODAY</SysChip>
            <SysChip>This assistant reads the live branch books — figures are always current.</SysChip>
          </>
        }
      />
      {/* Always-on options — what to view stays one tap away even after the
          in-message quick replies are used up. */}
      <div className={`flex items-center gap-2 overflow-x-auto px-3 py-2 ${wa.panelSoft}`}>
        <span className={`shrink-0 text-[10.5px] font-semibold uppercase tracking-wider ${wa.muted}`}>View</span>
        {ASSISTANT_CHIPS.map((c) => (
          <button
            key={c.act}
            type="button"
            onClick={() => run(c.act, c.label)}
            className="shrink-0 rounded-full border border-[#008069]/60 dark:border-[#00a884]/50 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-[#008069] dark:text-[#00a884] shadow-sm transition hover:bg-[#00a884] hover:text-white dark:bg-transparent dark:hover:bg-[#00a884]"
          >
            {c.label}
          </button>
        ))}
      </div>
      <Composer value={text} onChange={setText} onSend={onSend} placeholder="Ask the assistant…" />
    </Shell>
  )
}

/* ---------- Vacant rooms ---------- */

/**
 * The room-card list posted into the vacant-rooms thread — capped at `page`
 * cards so a big branch doesn't flood the chat; the "+N more rooms" footer
 * expands the list in place to show every room.
 */
function RoomCards({ list, onBook, page = 15 }: { list: Room[]; onBook: (r: Room) => void; page?: number }) {
  const [all, setAll] = useState(false)
  const shown = all ? list : list.slice(0, page)
  return (
    <div className="mt-1 grid grid-cols-1 gap-2">
      {shown.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => onBook(r)}
          className={`flex items-center gap-3 rounded-xl border p-2 text-left transition ${wa.divider} hover:border-[#008069] dark:hover:border-[#00a884] hover:bg-[#00a884]/5`}
        >
          {r.photo ? (
            <img src={r.photo} alt={r.name} className="size-12 shrink-0 rounded-lg object-cover" />
          ) : (
            <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-[#00a884]/10 text-[#008069] dark:text-[#00a884]">
              <BedDouble className="size-5" />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className={`block truncate text-sm font-semibold ${wa.text}`}>{r.name}</span>
            <span className={`block truncate text-xs ${wa.muted}`}>{r.type_label} · sleeps {r.capacity}</span>
            {r.listed_only ? <span className="block text-xs font-medium text-[#008069] dark:text-[#00a884]">{formatMoney(r.price)}/night</span> : null}
          </span>
          <DoorOpen className="size-4 shrink-0 text-[#008069] dark:text-[#00a884]" />
        </button>
      ))}
      {list.length > page && (
        <button
          type="button"
          onClick={() => setAll((a) => !a)}
          className="py-1 text-center text-[12px] font-medium text-[#008069] dark:text-[#00a884] transition hover:underline"
        >
          {all ? 'Show less' : `+${list.length - page} more rooms`}
        </button>
      )}
    </div>
  )
}

/**
 * The vacant-rooms thread — on open it posts every free room as tappable
 * cards; tapping one jumps straight into registering a client for it.
 */
export function VacantRoomsChat({ rooms, bookings, onBack, onBook, onRegister }: {
  rooms: Room[]
  bookings: Booking[]
  onBack?: () => void
  /** Tapping a room card hands it to the registration chat, preset. */
  onBook: (room: Room) => void
  onRegister: () => void
}) {
  const { msgs, bot, say, consume } = useChat()
  const [text, setText] = useState('')
  const seeded = useRef(false)

  const free = useMemo(() => freeRooms(rooms, bookings), [rooms, bookings])

  const postList = () =>
    bot([
      free.length
        ? { text: `${free.length} room${free.length === 1 ? '' : 's'} free right now — tap one to book it.`, widget: <RoomCards list={free} onBook={onBook} /> }
        : { text: 'Nothing free right now — every active room is occupied or reserved.' },
      {
        text: 'Anything else?',
        chips: [
          { act: 'register', label: 'Register a client' },
          { act: 'refresh', label: 'Refresh' },
          { act: 'menu', label: 'Back to menu' },
        ],
      },
    ])

  const menu = () =>
    bot([
      {
        text: 'What do you want to do?',
        chips: [
          { act: 'list', label: 'See the free rooms' },
          { act: 'book', label: 'Book a room' },
          { act: 'register', label: 'Register a client' },
        ],
      },
    ])

  useEffect(() => {
    if (seeded.current) return
    seeded.current = true
    menu()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onChip = (m: Msg, act: string) => {
    consume(m.id)
    const label = m.chips?.find((c) => c.act === act)?.label ?? act
    if (act === 'register') return onRegister()
    say(label)
    if (act === 'list' || act === 'book' || act === 'refresh') return postList()
    if (act === 'menu') return menu()
  }

  const onSend = () => {
    const v = text.trim()
    if (!v) return
    setText('')
    say(v)
    const q = v.toLowerCase()
    if (/^menu$/.test(q)) return menu()
    const room = free.find((r) => r.name.toLowerCase() === q || r.name.toLowerCase().includes(q))
    if (room && /book|register|take|give/.test(q)) return onBook(room)
    postList()
  }

  return (
    <Shell name="Vacant rooms" sub={`${free.length} free right now`} icon={<BedDouble className="size-5" />} onBack={onBack}>
      <Thread msgs={msgs} onChip={onChip} top={<SysChip>VACANT ROOMS</SysChip>} />
      <Composer value={text} onChange={setText} onSend={onSend} placeholder="Type a room name to book it…" />
    </Shell>
  )
}

/* ---------- Clients to check out ---------- */

/**
 * The check-out list posted into the thread — capped at `page` rows; the
 * "+N more" footer expands it in place to show every departure.
 */
function DepList({ list, now, page = 15 }: { list: Booking[]; now: number; page?: number }) {
  const [all, setAll] = useState(false)
  const shown = all ? list : list.slice(0, page)
  return (
    <div className="mt-1 min-w-[min(15rem,100%)]">
      {shown.map((b) => {
        const overdue = !sameDay(b.end, now)
        const bal = Number(b.balance)
        return (
          <div key={b.id} className={`flex items-center justify-between gap-3 border-b py-2 last:border-0 ${wa.divider}`}>
            <span className="min-w-0">
              <span className={`block truncate text-[13.5px] font-semibold ${wa.text}`}>{b.guest_name}</span>
              <span className={`block truncate text-[12px] ${wa.muted}`}>
                {b.room_name} · {overdue ? 'overdue —' : 'out'} {fmtTime(b.end)}
              </span>
            </span>
            <span className={`shrink-0 text-[12.5px] font-semibold ${bal > 0 ? 'text-amber-600' : 'text-[#008069] dark:text-[#00a884]'}`}>
              {formatMoney(b.balance)}
            </span>
          </div>
        )
      })}
      {list.length > page && (
        <button
          type="button"
          onClick={() => setAll((a) => !a)}
          className="w-full pt-1 text-center text-[12px] font-medium text-[#008069] dark:text-[#00a884] transition hover:underline"
        >
          {all ? 'Show less' : `+${list.length - page} more`}
        </button>
      )}
    </div>
  )
}

/**
 * The check-out thread — every occupied stay whose time is up by close of
 * today, posted as a list with the guest's room and balance.
 */
export function CheckOutChat({ bookings, onBack, onInHouse }: {
  bookings: Booking[]
  onBack?: () => void
  onInHouse: () => void
}) {
  const { msgs, bot, say, consume } = useChat()
  const [text, setText] = useState('')
  const seeded = useRef(false)
  const now = useNow(60_000).getTime()

  const deps = useMemo(() => dueCheckOuts(bookings, now), [bookings, now])

  const postList = () =>
    bot([
      deps.length
        ? { text: `${deps.length} guest${deps.length === 1 ? '' : 's'} to check out — collect the balance and free the room.`, widget: <DepList list={deps} now={now} /> }
        : { text: 'Nobody is due to check out — the desk is clear for today.' },
      {
        text: 'Anything else?',
        chips: [
          { act: 'inhouse', label: 'In-house clients' },
          { act: 'refresh', label: 'Refresh' },
          { act: 'menu', label: 'Back to menu' },
        ],
      },
    ])

  const menu = () =>
    bot([
      {
        text: 'What do you want to see?',
        chips: [
          { act: 'list', label: "Today's check-outs" },
          { act: 'inhouse', label: 'In-house clients' },
        ],
      },
    ])

  useEffect(() => {
    if (seeded.current) return
    seeded.current = true
    menu()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onChip = (m: Msg, act: string) => {
    consume(m.id)
    const label = m.chips?.find((c) => c.act === act)?.label ?? act
    if (act === 'inhouse') return onInHouse()
    say(label)
    if (act === 'list' || act === 'refresh') return postList()
    if (act === 'menu') return menu()
  }

  const onSend = () => {
    const v = text.trim()
    if (!v) return
    setText('')
    say(v)
    if (/^menu$/.test(v.trim().toLowerCase())) return menu()
    postList()
  }

  return (
    <Shell name="Clients to check out" sub={`${deps.length} due out`} icon={<LogOut className="size-5" />} onBack={onBack}>
      <Thread msgs={msgs} onChip={onChip} top={<SysChip>CHECK-OUTS · {fmtD(new Date(now))}</SysChip>} />
      <Composer value={text} onChange={setText} onSend={onSend} placeholder="Type anything to refresh…" />
    </Shell>
  )
}

/* ---------- In-house clients ---------- */

/**
 * The in-house clients page — every guest currently checked in, listed with
 * their room number and balance. Tapping a row opens the client's portal.
 */
export function InHousePane({ bookings, me, onBack }: {
  bookings: Booking[]
  me: Employee
  onBack?: () => void
}) {
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const house = useMemo(() => inHouse(bookings), [bookings])

  const needle = q.trim().toLowerCase()
  const digitsQ = needle.replace(/\D/g, '')
  const shown = house.filter(
    (b) =>
      !needle ||
      b.guest_name.toLowerCase().includes(needle) ||
      (b.room_name ?? '').toLowerCase().includes(needle) ||
      (digitsQ.length >= 3 && b.guest_phone.replace(/\D/g, '').includes(digitsQ)),
  )
  const owing = house.reduce((n, b) => n + Math.max(0, Number(b.balance)), 0)

  return (
    <div className={`flex h-full min-h-0 flex-col ${wa.panel}`}>
      <header className={`flex items-center gap-2 px-2 py-1.5 sm:gap-3 sm:px-4 ${wa.panelSoft}`}>
        {onBack && (
          <button type="button" onClick={onBack} aria-label="Back" className={`grid size-9 place-items-center rounded-full ${wa.muted}`}>
            <ArrowLeft className="size-5" />
          </button>
        )}
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#00a884]/15 text-[#008069] dark:text-[#00a884]">
          <Users className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`truncate text-[15px] font-medium ${wa.text}`}>In-house clients</p>
          <p className={`truncate text-[12.5px] ${wa.muted}`}>
            {house.length} guest{house.length === 1 ? '' : 's'} · {formatMoney(owing)} in balances
          </p>
        </div>
        <ChatThemeToggle />
      </header>

      <div className={`px-3 pb-2 pt-1 ${wa.panel}`}>
        <div className={`flex items-center gap-3 rounded-lg px-3 py-1.5 ${wa.panelSoft}`}>
          <Search className={`size-4 shrink-0 ${wa.muted}`} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search a client or room"
            className={`min-w-0 flex-1 bg-transparent py-1 text-[14px] outline-none placeholder:text-[#667781] dark:placeholder:text-[#8696a0] ${wa.text}`}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {!house.length ? (
          <p className={`px-4 py-10 text-center text-[13px] ${wa.muted}`}>Nobody is checked in right now.</p>
        ) : !shown.length ? (
          <p className={`px-4 py-10 text-center text-[13px] ${wa.muted}`}>No client matches "{q}".</p>
        ) : (
          shown.map((b) => {
            const bal = Number(b.balance)
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => nav(`${clientPath(me)}/${encodeURIComponent(clientKey(b))}`)}
                className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition ${wa.hoverRow}`}
              >
                <WaAvatar name={b.guest_name} />
                <span className={`min-w-0 flex-1 border-t py-2.5 ${wa.divider}`}>
                  <span className="flex items-baseline justify-between gap-2">
                    <span className={`truncate text-[15px] ${wa.text}`}>{b.guest_name}</span>
                    <span className={`shrink-0 text-[11px] ${wa.muted}`}>out {fmtDT(b.end)}</span>
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2">
                    <span className={`truncate text-[13px] ${wa.muted}`}>
                      {b.room_name} · {b.guests} guest{b.guests === 1 ? '' : 's'} · {b.kind_label}
                    </span>
                    <span className={`shrink-0 text-[12.5px] font-semibold ${bal > 0 ? 'text-amber-600' : 'text-[#008069] dark:text-[#00a884]'}`}>
                      {bal > 0 ? `bal ${formatMoney(b.balance)}` : 'settled'}
                    </span>
                  </span>
                </span>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
