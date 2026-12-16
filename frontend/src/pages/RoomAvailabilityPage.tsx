import { motion } from 'framer-motion'
import { BedDouble, Building2, CalendarCheck, Clock, RefreshCw, Search, Users, Wrench } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button, Empty, ErrorNote, Loading, PageHeader, Panel, Pill, Select, Stat, type Tone } from '../components/hr/ui'
import type { Employee } from '../lib/api'
import { bnb, type Booking, type Room } from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import { useNow } from '../lib/time'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

const fmtD = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' })
const fmtDT = (iso: string) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** What's left of an occupied stay — a ticking countdown to checkout that
 *  flips to "past" once the guest overruns. */
const stayLeft = (endIso: string, now: number) => {
  const ms = new Date(endIso).getTime() - now
  const m = Math.ceil(Math.abs(ms) / 60_000)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const span = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m % 60}m` : `${m}m`
  return ms <= 0 ? { late: true, text: `${span} past checkout` } : { late: false, text: `${span} to checkout` }
}

type State = 'free' | 'occupied' | 'reserved' | 'unavailable'

const STATE_TONE: Record<State, Tone> = { free: 'green', occupied: 'blue', reserved: 'amber', unavailable: 'red' }
const STATE_LABEL: Record<State, string> = { free: 'Free', occupied: 'Occupied', reserved: 'Reserved', unavailable: 'Unavailable' }
const STATE_ORDER: Record<State, number> = { free: 0, reserved: 1, occupied: 2, unavailable: 3 }
const FILTERS: { value: State | 'all'; label: string }[] = [
  { value: 'all', label: 'All rooms' },
  { value: 'free', label: 'Free' },
  { value: 'occupied', label: 'Occupied' },
  { value: 'reserved', label: 'Reserved' },
  { value: 'unavailable', label: 'Unavailable' },
]

/** A room's live state right now — occupied beats a pending reservation. */
function stateOf(room: Room, occupied: Booking | undefined, next: Booking | undefined): State {
  if (occupied) return 'occupied'
  if (room.status !== 'active') return 'unavailable'
  if (next) return 'reserved'
  return 'free'
}

export default function RoomAvailabilityPage({ item, t, me, hidePrice }: { item: NavItem; t: WorkspaceTheme; me: Employee; hidePrice?: boolean }) {
  const rooms = useApi(() => bnb.rooms({ scope: 'all' }))
  const bookings = useApi(() => bnb.bookings({ active: '1', scope: 'all' }))
  /** ?highlight=<room id> — a deep link (e.g. from a report's room cell) scrolls
   *  to that room's card and rings it. */
  const [params] = useSearchParams()
  const highlight = Number(params.get('highlight'))
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<State | 'all'>('all')
  /** The session branch opens the board; 'all' shows every branch's rooms. */
  const [branchFilter, setBranchFilter] = useState<number | 'all'>(me.branch ?? 'all')

  /** Branch options come from the room list itself — branch staff can't call
   *  the company-only branches endpoint. The session branch is always present
   *  even if it has no rooms registered yet. */
  const branches = useMemo(() => {
    const m = new Map<number, string>()
    if (me.branch) m.set(me.branch, me.branch_name ?? `Branch ${me.branch}`)
    for (const r of rooms.data ?? []) m.set(r.branch, r.branch_name ?? `Branch ${r.branch}`)
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [rooms.data, me.branch, me.branch_name])

  /** A highlighted room outside the branch filter would never render — widen
   *  to all branches so the deep link still lands on its card. */
  useEffect(() => {
    const r = (rooms.data ?? []).find((x) => x.id === highlight)
    if (highlight && r && branchFilter !== 'all' && r.branch !== branchFilter) setBranchFilter('all')
  }, [highlight, rooms.data, branchFilter])

  const live = useMemo(() => (bookings.data ?? []).filter((b) => b.status === 'occupied' || b.status === 'reserved'), [bookings.data])
  const occupiedBy = useMemo(() => new Map(live.filter((b) => b.status === 'occupied').map((b) => [b.room, b])), [live])
  const nextBy = useMemo(() => {
    const m = new Map<number, Booking>()
    for (const b of live.filter((x) => x.status === 'reserved' && x.room != null).sort((a, b2) => a.start.localeCompare(b2.start)))
      if (!m.has(b.room as number)) m.set(b.room as number, b)
    return m
  }, [live])

  const rows = useMemo(
    () =>
      (rooms.data ?? []).map((r) => {
        const occ = occupiedBy.get(r.id)
        const next = nextBy.get(r.id)
        return { room: r, occ, next, state: stateOf(r, occ, next) }
      }),
    [rooms.data, occupiedBy, nextBy],
  )
  const scoped = branchFilter === 'all' ? rows : rows.filter(({ room }) => room.branch === branchFilter)
  const count = (s: State) => scoped.filter((r) => r.state === s).length
  const list = scoped
    .filter(
      ({ room, occ, next, state }) =>
        (filter === 'all' || state === filter) &&
        (!q || `${room.name} ${room.type_label} ${occ?.guest_name ?? ''} ${next?.guest_name ?? ''}`.toLowerCase().includes(q.toLowerCase())),
    )
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.room.name.localeCompare(b.room.name, undefined, { numeric: true }))

  const loading = (rooms.loading || bookings.loading) && !rooms.data
  const error = rooms.error || bookings.error

  return (
    <div className="space-y-5">
      <PageHeader t={t} icon={item.icon} title={item.label} text={item.description} />

      {!me.branch ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there are no rooms to show. Ask your manager or IT support to allocate you."
          />
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-4">
            <Stat t={t} i={0} icon={BedDouble} label="Free now" value={rooms.data ? count('free') : '—'} />
            <Stat t={t} i={1} icon={Users} label="Occupied" value={rooms.data ? count('occupied') : '—'} />
            <Stat t={t} i={2} icon={CalendarCheck} label="Reserved" value={rooms.data ? count('reserved') : '—'} />
            <Stat t={t} i={3} icon={Wrench} label="Unavailable" value={rooms.data ? count('unavailable') : '—'} />
          </div>

          <Panel t={t} title={branchFilter === 'all' ? 'Rooms across all branches' : `Rooms at ${branches.find((b) => b.id === branchFilter)?.name ?? me.branch_name ?? 'your branch'}`}>
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative sm:max-w-xs sm:flex-1">
                <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search room or guest"
                  className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
                />
              </div>
              {branches.length > 1 && (
                <div className="sm:w-48">
                  <Select t={t} value={branchFilter} onChange={(e) => setBranchFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))} aria-label="Branch">
                    <option value="all">All branches</option>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </Select>
                </div>
              )}
              <div className="flex flex-wrap gap-1.5">
                {FILTERS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setFilter(f.value)}
                    aria-pressed={filter === f.value}
                    className={`h-8 px-3 text-xs font-semibold transition ${t.radius} ${filter === f.value ? t.navActive : t.chip}`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <Button t={t} variant="ghost" onClick={() => { rooms.reload(); bookings.reload() }} className="sm:ml-auto">
                <RefreshCw className={`size-3.5 ${rooms.loading || bookings.loading ? 'animate-spin' : ''}`} /> Refresh
              </Button>
            </div>

            {error ? (
              <ErrorNote t={t} message={error} onRetry={() => { rooms.reload(); bookings.reload() }} />
            ) : loading ? (
              <Loading t={t} />
            ) : !list.length ? (
              <Empty
                t={t}
                icon={BedDouble}
                title={rows.length ? 'No rooms match' : 'No rooms yet'}
                text={rows.length ? 'Try a different search or filter.' : 'The branch manager can register rooms from Room management.'}
              />
            ) : (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {list.map(({ room, occ, next, state }, i) => (
                  <RoomCard key={room.id} t={t} room={room} occ={occ} next={next} state={state} i={i} highlight={room.id === highlight} showBranch={branchFilter === 'all'} hidePrice={hidePrice} />
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}
    </div>
  )
}

function RoomCard({ t, room, occ, next, state, i, highlight, showBranch, hidePrice }: { t: WorkspaceTheme; room: Room; occ?: Booking; next?: Booking; state: State; i: number; highlight?: boolean; showBranch?: boolean; hidePrice?: boolean }) {
  const cardRef = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (highlight) cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlight])
  const now = useNow(30_000).getTime()
  const stay = occ ? stayLeft(occ.end, now) : null
  return (
    <motion.li
      ref={cardRef}
      initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3) }}
      className={`flex items-center gap-3 p-3 ${t.radius} ${t.card} ${t.cardHover} ${
        highlight ? 'outline-2 -outline-offset-2 outline-sky-400/70 bg-sky-500/[0.07] dark:bg-sky-400/10' : ''
      }`}
    >
      {room.photo ? (
        <img src={room.photo} alt="" loading="lazy" className={`size-14 shrink-0 object-cover ${t.radius}`} />
      ) : (
        <span className={`grid size-14 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
          <BedDouble className="size-6" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-sm font-semibold">{room.name}</p>
          <Pill tone={STATE_TONE[state]}>{state === 'unavailable' ? room.status_label : STATE_LABEL[state]}</Pill>
        </div>
        <p className={`truncate text-xs ${t.muted}`}>
          {showBranch && <><Building2 className="mr-1 inline size-3" />{room.branch_name ?? `Branch ${room.branch}`} · </>}
          {room.type_label} · {room.capacity} {room.capacity === 1 ? 'guest' : 'guests'}
          {hidePrice ? '' : room.listed_only
            ? ` · ${formatMoney(room.price)}/night`
            : occ ? ` · ${formatMoney(Number(occ.nightly))}${occ.kind === 'day_rest' ? ' day rest' : '/night'}${occ.rate != null ? ' agreed' : ''}` : ''}
        </p>
        {occ ? (
          <>
            <p className="truncate text-xs">
              <Clock className="mr-1 inline size-3" />{occ.guest_name} · {fmtD(occ.start)} → {fmtDT(occ.end)}
            </p>
            <p className={`truncate text-[11px] font-medium ${stay!.late ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
              {stay!.text}
            </p>
          </>
        ) : next ? (
          <p className="truncate text-xs">
            <CalendarCheck className="mr-1 inline size-3" />{next.guest_name} · {fmtD(next.start)} → {fmtDT(next.end)}
          </p>
        ) : (
          <p className={`truncate text-xs ${t.muted}`}>
            {room.status !== 'active' ? <><Wrench className="mr-1 inline size-3" />{room.status_reason || room.status_label}</> : 'Ready for the next guest'}
          </p>
        )}
      </div>
    </motion.li>
  )
}
