import { ArrowLeft, BedDouble, CheckCheck, DoorOpen, MoreVertical, Pencil, Phone, Video } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTheme } from '../../context/ThemeContext'
import { parseApiError, type Employee } from '../../lib/api'
import {
  bnb, CHECKIN_METHODS, clientKeyOf, enabledMethods, GUEST_ID_TYPES, PAYMENT_METHODS, useBranchProfile, type Booking, type BookingRegister,
  type ClientCredit, type ExtraPackage, type GuestIdType, type PaymentMethod, type Room, type TillSession,
} from '../../lib/bnb'
import { phoneComplete, tail9ish } from './wa-util'
import { formatMoney } from '../../lib/hr'
import { printReceipt, type ReceiptLine } from '../receiptDoc'
import type { RegisterMode } from '../ReservationsPage'
import { Bubble, ChipBar, ChatScroll, Composer, SysChip, Wallpaper, wa } from './chat-ui'

/** A known client distilled from past bookings — powers the phone lookup. */
export interface GuestRef {
  name: string; phone: string; email: string
  id_type: GuestIdType | ''; id_number: string; nationality: string; notes: string
}

/** Known clients keyed by phone — newest booking wins, older stays fill gaps. */
export function clientDirectory(bookings: Booking[]): GuestRef[] {
  const map = new Map<string, GuestRef>()
  const add = (g: GuestRef) => {
    const key = tail9ish(g.phone)
    if (key.length < 9 || !g.name.trim()) return
    const prev = map.get(key)
    map.set(key, prev
      ? {
          name: prev.name || g.name, phone: prev.phone || g.phone, email: prev.email || g.email,
          id_type: prev.id_type || g.id_type, id_number: prev.id_number || g.id_number,
          nationality: prev.nationality || g.nationality, notes: prev.notes || g.notes,
        }
      : g)
  }
  for (const b of bookings) {
    add({ name: b.guest_name, phone: b.guest_phone, email: b.guest_email, id_type: b.guest_id_type, id_number: b.guest_id_number, nationality: b.guest_nationality, notes: b.guest_notes })
    for (const c of b.companions ?? [])
      add({ name: c.name, phone: c.phone, email: c.email, id_type: c.id_type, id_number: c.id_number, nationality: c.nationality, notes: c.notes })
  }
  return [...map.values()]
}

type Step =
  | 'menu' | 'phone' | 'name' | 'clientok' | 'idtype' | 'idnum'
  | 'guests' | 'guests_x' | 'comp_phone' | 'compok' | 'comp_name' | 'comp_room'
  | 'startdate' | 'nights' | 'nights_x' | 'hours' | 'hours_x'
  | 'roomtype' | 'room' | 'packages'
  | 'paymethod' | 'payref' | 'payamount' | 'payamount_x' | 'deposit' | 'deposit_x' | 'premethod' | 'preref'
  | 'refopt' | 'refname' | 'refphone' | 'refcomm' | 'refcomm_x' | 'review' | 'done'

interface PartyGuest { name: string; phone: string; room: Room | null; rate: number | null }

interface Draft {
  mode: RegisterMode
  guest_name: string; guest_phone: string; guest_email: string
  guest_id_type: GuestIdType | ''; guest_id_number: string
  guest_nationality: string; guest_notes: string
  party: PartyGuest[]
  /** Companion being asked for a name (names run before dates). */
  compIdx: number
  /** Companion being asked for a room (room picks run after dates). */
  roomIdx: number
  start: Date | null
  units: number
  roomType: string
  room: Room | null
  /** Agreed rate for the main room — null bills the room's listed price. */
  rate: number | null
  packages: number[]
  payMethod: PaymentMethod | ''
  payAmount: string
  payRef: string
  deposit: string
  ref_name: string; ref_phone: string
  /** Agreed voucher amount — '' prices it off the room's commission. */
  ref_commission: string
}

const blankDraft = (mode: RegisterMode = 'stay', presetRoom: Room | null = null): Draft => ({
  mode,
  guest_name: '', guest_phone: '', guest_email: '', guest_id_type: '', guest_id_number: '',
  guest_nationality: '', guest_notes: '',
  party: [], compIdx: 0, roomIdx: 0, start: null, units: 1, roomType: '',
  room: presetRoom, rate: null, packages: [],
  payMethod: '', payAmount: '', payRef: '', deposit: '',
  ref_name: '', ref_phone: '', ref_commission: '',
})

type Widget =
  | { type: 'rooms'; rooms: Room[]; busy: Map<number, string>; gi: number }
  | { type: 'bill'; lines: { label: string; detail: string; amount: number }[]; total: number }
  | { type: 'summary' }
  | { type: 'packages'; list: ExtraPackage[] }
  | { type: 'datepick' }
  | { type: 'receipt'; booking: Booking; lines: { label: string; detail: string; amount: number }[]; total: number }

interface Msg {
  id: number
  side: 'in' | 'out'
  ts: number
  text?: ReactNode
  widget?: Widget
  chips?: { act: string; label: string }[]
  read?: boolean
}

const MODE_LABEL: Record<RegisterMode, string> = { stay: 'Check in', reserve: 'Reservation', dayrest: 'Day rest' }
const needsRef = (m: PaymentMethod | '') => m === 'mpesa' || m === 'visa' || m === 'bank'

const fmtDT = (d: Date | string) => new Date(d).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** `datetime-local` value for a Date, in the browser's timezone. */
const localDT = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)

/**
 * The front-desk assistant — a WhatsApp-style conversation that walks the
 * receptionist through the whole client-registration procedure: mode, guest
 * details, party size, dates, room allocation, payment and confirmation.
 */
export default function FrontDeskChat({ me, rooms, bookings, packages, tills, presetRoom, startMode, onBack, onSaved }: {
  me: Employee
  rooms: Room[]
  bookings: Booking[]
  packages: ExtraPackage[]
  tills: TillSession[]
  presetRoom?: Room | null
  startMode?: RegisterMode
  onBack?: () => void
  onSaved: () => void
}) {
  const nav = useNavigate()
  const { resolved: theme, toggle: toggleTheme } = useTheme()
  const clients = useMemo(() => clientDirectory(bookings), [bookings])
  const liveBookings = useMemo(() => bookings.filter((b) => b.status === 'reserved' || b.status === 'occupied'), [bookings])
  const activePackages = useMemo(() => packages.filter((p) => p.status === 'active'), [packages])
  /** Money channels the branch accepts — a method switched off in branch
   *  settings drops out of the payment chips the flow offers. */
  const profile = useBranchProfile().data
  const checkinMethods = useMemo(() => enabledMethods(profile, CHECKIN_METHODS), [profile])
  const payMethods = useMemo(() => enabledMethods(profile, PAYMENT_METHODS), [profile])

  const open = tills.find((s) => s.status === 'open')
  const foreign = !!open && open.opened_by !== me.id

  const [msgs, setMsgs] = useState<Msg[]>([])
  const [step, setStep] = useState<Step>('menu')
  const [draft, setDraft] = useState<Draft>(() => blankDraft(startMode ?? 'stay', presetRoom ?? null))
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  // House-held credit the draft's client carries — looked up once their
  // identity is complete, applied on save unless the desk skips it.
  const [credit, setCredit] = useState<ClientCredit | null>(null)
  const [applyCredit, setApplyCredit] = useState(true)
  const idRef = useRef(1)

  const push = useCallback((m: Omit<Msg, 'id' | 'ts'>) => {
    setMsgs((ms) => [...ms, { ...m, id: idRef.current++, ts: Date.now() }])
  }, [])

  /** Bot replies land instantly — no typing delay. */
  const bot = useCallback((items: Omit<Msg, 'id' | 'ts' | 'side'>[]) => {
    items.forEach((m) => push({ ...m, side: 'in', read: true }))
  }, [push])

  const me_say = useCallback((text: ReactNode) => push({ side: 'out', text, read: true }), [push])

  /** Consume a message's quick-replies once answered — old chips go inert. */
  const consume = useCallback((id: number) => {
    setMsgs((ms) => ms.map((m) => (m.chips && m.id <= id ? { ...m, chips: undefined } : m)))
  }, [])

  /* ---------- derived booking math ---------- */

  const pkgById = useMemo(() => new Map(activePackages.map((p) => [p.id, p])), [activePackages])
  const dayRest = draft.mode === 'dayrest'

  // Outstanding house-held credit on the draft client's rollup key — fetched
  // once the name is known so the review can announce it before saving.
  const creditKey = draft.guest_name.trim()
    ? clientKeyOf({
        name: draft.guest_name, phone: draft.guest_phone,
        email: draft.guest_email, id_number: draft.guest_id_number,
      })
    : ''
  useEffect(() => {
    setCredit(null)
    if (!creditKey) return
    let live = true
    bnb.clientCredit(creditKey).then((c) => { if (live) setCredit(c) }).catch(() => {})
    return () => { live = false }
  }, [creditKey])
  const creditTotal = credit ? Number(credit.total) : 0
  // Still owed on earlier out-on-credit stays — the review flags it so the
  // desk knows the account carries a balance.
  const owedTotal = credit ? Number(credit.owed) : 0

  /** A draft's check-out — `units` are nights for stays/reserves, hours for day rests. */
  const endFor = (d: Draft) => (d.start ? new Date(d.start.getTime() + d.units * (d.mode === 'dayrest' ? 3_600_000 : 86_400_000)) : null)

  /** Rooms already booked over a draft's period → the block reason per room id. */
  const busyFor = (d: Draft) => {
    const taken = new Map<number, string>()
    const s = d.start
    const e = endFor(d)
    if (!s || !e) return taken
    for (const b of liveBookings) {
      if (b.room != null && new Date(b.start) < e && new Date(b.end) > s)
        taken.set(b.room, `${b.status === 'occupied' ? 'Occupied' : 'Reserved'} · ${b.guest_name}`)
    }
    return taken
  }

  /** The live draft's check-out — shown on the summary card and sent on save. */
  const end = endFor(draft)
  const listRate = (r: Room) => (dayRest ? Number(r.day_rest_price ?? r.price) : Number(r.price))
  /** An agreed rate beats the listed one — null bills the room's price. */
  const roomCharge = (r: Room | null, rate?: number | null) => (r ? (rate ?? listRate(r)) * (dayRest ? 1 : draft.units) : 0)
  const pkgTotal = draft.packages.reduce((n, id) => n + Number(pkgById.get(id)?.amount ?? 0), 0)
  const bill = roomCharge(draft.room, draft.rate) + draft.party.reduce((n, p) => n + roomCharge(p.room, p.rate), 0) + pkgTotal

  /* ---------- the flow ---------- */

  const go = useCallback((s: Step, d: Draft) => {
    setStep(s)
    switch (s) {
      case 'menu':
        bot([{
          text: `What are we doing, ${me.first_name}?`,
          chips: [
            { act: 'mode:stay', label: 'Check in now' },
            { act: 'mode:reserve', label: 'Reserve a room' },
            { act: 'mode:dayrest', label: 'Day rest' },
          ],
        }])
        break
      case 'phone':
        bot([{
          text: `Great — a ${MODE_LABEL[d.mode].toLowerCase()}. What's the guest's phone number?`,
          chips: [{ act: 'phone:skip', label: 'Skip' }],
        }])
        break
      case 'name':
        bot([{ text: "And the guest's full name?" }])
        break
      case 'idtype':
        bot([{
          text: 'Which ID are they checking in with?',
          chips: [...GUEST_ID_TYPES.map((g) => ({ act: `id:${g.value}`, label: g.label })), { act: 'id:skip', label: 'Skip' }],
        }])
        break
      case 'idnum':
        bot([{ text: 'Type the document number.' }])
        break
      case 'guests':
        bot([{
          text: 'How many guests is this booking for?',
          chips: [
            { act: 'guests:1', label: '1' }, { act: 'guests:2', label: '2' },
            { act: 'guests:3', label: '3' }, { act: 'guests:4', label: '4' },
            { act: 'guests:x', label: 'More…' },
          ],
        }])
        break
      case 'guests_x':
        bot([{ text: 'Type the party size (2–30).' }])
        break
      case 'comp_phone': {
        const n = d.compIdx + 2
        bot([{
          text: `Guest ${n} of ${d.party.length + 1} — their phone number?`,
          chips: [{ act: 'phone:skip', label: 'Skip' }],
        }])
        break
      }
      case 'comp_name': {
        const n = d.compIdx + 2
        bot([{ text: `Guest ${n} of ${d.party.length + 1} — their name?` }])
        break
      }
      case 'comp_room': {
        const p = d.party[d.roomIdx]
        bot([{
          text: `Which room does ${p.name.split(' ')[0]} take?`,
          widget: { type: 'rooms', rooms: pickableRooms(d, d.roomIdx), busy: busyFor(d), gi: d.roomIdx },
        }])
        break
      }
      case 'startdate':
        bot([
          { text: 'When are they arriving?' },
          {
            text: 'Pick the check-in date and time.',
            widget: { type: 'datepick' },
            chips: [{ act: 'date:today', label: 'Today' }, { act: 'date:tomorrow', label: 'Tomorrow' }],
          },
        ])
        break
      case 'nights':
        bot([{
          text: d.mode === 'reserve' ? 'How many nights are they holding?' : 'How many nights are they staying?',
          chips: [
            { act: 'nights:1', label: '1 night' }, { act: 'nights:2', label: '2' },
            { act: 'nights:3', label: '3' }, { act: 'nights:7', label: '7' },
            { act: 'nights:x', label: 'Other…' },
          ],
        }])
        break
      case 'nights_x':
        bot([{ text: 'Type the number of nights.' }])
        break
      case 'hours':
        bot([{
          text: 'How many hours do they need?',
          chips: [
            { act: 'hours:1', label: '1 hr' }, { act: 'hours:2', label: '2' },
            { act: 'hours:3', label: '3' }, { act: 'hours:4', label: '4' },
            { act: 'hours:6', label: '6' }, { act: 'hours:x', label: 'Other…' },
          ],
        }])
        break
      case 'hours_x':
        bot([{ text: 'Type the hours (1–12).' }])
        break
      case 'roomtype': {
        const types = [...new Map(rooms.filter((r) => r.status === 'active').map((r) => [r.room_type, r.type_label])).entries()]
        if (types.length < 2 || d.room) return go('room', d)
        bot([{
          text: 'Any preference on the room type?',
          chips: [{ act: 'rtype:', label: 'Any type' }, ...types.map(([v, l]) => ({ act: `rtype:${v}`, label: l }))],
        }])
        break
      }
      case 'room':
        bot([{
          text: d.mode === 'reserve' ? 'Pick the room to allocate — or leave it for arrival.' : 'Pick the room to allocate.',
          widget: { type: 'rooms', rooms: pickableRooms(d, -1), busy: busyFor(d), gi: -1 },
          chips: d.mode === 'reserve' ? [{ act: 'roomskip', label: 'No room yet — allocate on arrival' }] : undefined,
        }])
        break
      case 'packages': {
        if (!activePackages.length) return go('paymethod', d)
        bot([{ text: 'Any extra packages on top of the room?', widget: { type: 'packages', list: activePackages } }])
        break
      }
      case 'paymethod': {
        if (d.mode === 'reserve') return go('deposit', d)
        bot([
          billMsg(d),
          {
            text: 'How is the guest paying?',
            chips: checkinMethods.map((m) => ({ act: `pay:${m.value}`, label: m.label })),
          },
        ])
        break
      }
      case 'payref':
        bot([{ text: `Type the ${d.payMethod === 'mpesa' ? 'M-Pesa' : 'transaction'} reference.` }])
        break
      case 'payamount': {
        const total = billFor(d)
        bot([{
          text: 'How much are they paying now?',
          chips: [{ act: 'amount:full', label: `Full bill · ${formatMoney(total)}` }, { act: 'amount:x', label: 'Other amount…' }],
        }])
        break
      }
      case 'payamount_x':
        bot([{ text: 'Type the amount received.' }])
        break
      case 'deposit': {
        const total = billFor(d)
        const lines = billLinesFor(d)
        bot([
          ...(lines.length ? [billMsg(d)] : []),
          {
            text: 'Are they paying anything ahead — a prepayment to hold the booking?',
            chips: [
              { act: 'deposit:0', label: 'No prepayment' },
              ...(total > 0 ? [{ act: `deposit:${Math.round(total / 2)}`, label: `${formatMoney(Math.round(total / 2))} (half)` }] : []),
              { act: 'deposit:x', label: 'Custom amount…' },
            ],
          },
        ])
        break
      }
      case 'deposit_x':
        bot([{ text: 'Type the prepayment amount.' }])
        break
      case 'premethod':
        bot([{
          text: `How did they pay the ${formatMoney(Number(d.deposit) || 0)}?`,
          chips: payMethods.map((m) => ({ act: `prepay:${m.value}`, label: m.label })),
        }])
        break
      case 'preref':
        bot([{ text: `Type the ${d.payMethod === 'mpesa' ? 'M-Pesa' : 'transaction'} reference.` }])
        break
      case 'refopt':
        bot([{
          text: 'Last thing — was this guest referred by a client?',
          chips: [{ act: 'ref:no', label: 'No referral' }, { act: 'ref:yes', label: 'Add referrer' }, { act: 'ref:ota', label: 'Bookings.com' }],
        }])
        break
      case 'refname':
        bot([{ text: "The referrer's name?" }])
        break
      case 'refphone':
        bot([{ text: "And their phone number?" }])
        break
      case 'refcomm': {
        const auto = refAutoFor(d)
        bot([{
          text: auto > 0
            ? `The gift voucher pays ${formatMoney(auto)} automatically — ${d.room!.name}'s ${formatMoney(d.room!.commission!)} commission${d.mode === 'dayrest' ? '' : ` × ${d.units} night${d.units === 1 ? '' : 's'}`}. Settle a different amount?`
            : 'What should the gift voucher pay? Nothing is priced automatically — the room has no commission set.',
          chips: [
            { act: 'refcomm:auto', label: `Auto · ${formatMoney(auto)}` },
            { act: 'refcomm:x', label: 'Set an amount…' },
          ],
        }])
        break
      }
      case 'refcomm_x':
        bot([{ text: 'Type the voucher amount.' }])
        break
      case 'review':
        bot([
          { text: 'Here is the booking — check it over.', widget: { type: 'summary' } },
          ...(owedTotal > 0
            ? [{ text: `Flagged — ${d.guest_name.split(' ')[0] || 'they'} still owes ${formatMoney(owedTotal)} from an earlier stay (checked out on credit). The balance stays on their account.` }]
            : []),
          ...(creditTotal > 0
            ? [{
                text: applyCredit
                  ? `Heads up — ${d.guest_name.split(' ')[0] || 'they'} has ${formatMoney(creditTotal)} advance credit on their account. It settles onto this bill, no money moves.`
                  : `Their ${formatMoney(creditTotal)} advance credit stays on their account — it won't apply to this bill.`,
                chips: applyCredit
                  ? [{ act: 'credit:no', label: "Don't apply the credit" }, { act: 'confirm', label: 'Confirm booking' }, { act: 'restart', label: 'Start over' }]
                  : [{ act: 'credit:yes', label: `Apply ${formatMoney(creditTotal)}` }, { act: 'confirm', label: 'Confirm booking' }, { act: 'restart', label: 'Start over' }],
              }]
            : [{ text: 'Everything look right?', chips: [{ act: 'confirm', label: 'Confirm booking' }, { act: 'restart', label: 'Start over' }] }]),
        ])
        break
      case 'done':
        break
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.first_name, rooms, activePackages, liveBookings, creditTotal, owedTotal, applyCredit, checkinMethods, payMethods])

  /** Rooms offered to party position gi (-1 = main guest, n = companion n) —
   *  free rooms first, taken ones greyed at the bottom. */
  function pickableRooms(d: Draft, gi: number) {
    const taken = busyFor(d)
    const filtered = rooms.filter((r) => (d.roomType ? r.room_type === d.roomType : true))
    const ok = filtered.filter((r) => usableFor(d, r, gi, taken))
    const off = filtered.filter((r) => !usableFor(d, r, gi, taken))
    return [...ok, ...off]
  }

  function usableFor(d: Draft, r: Room, gi: number, taken: Map<number, string>) {
    if (r.status !== 'active' || taken.has(r.id)) return false
    if (gi === -1) return !d.party.some((p) => p.room?.id === r.id)
    return r.id !== d.room?.id && !d.party.some((p, i) => i !== gi && p.room?.id === r.id)
  }

  const billFor = (d: Draft) => {
    const pkTot = d.packages.reduce((n, id) => n + Number(pkgById.get(id)?.amount ?? 0), 0)
    const charge = (r: Room | null, rate?: number | null) =>
      r ? (d.mode === 'dayrest' ? (rate ?? Number(r.day_rest_price ?? r.price)) : (rate ?? Number(r.price)) * d.units) : 0
    return charge(d.room, d.rate) + d.party.reduce((n, p) => n + charge(p.room, p.rate), 0) + pkTot
  }
  /** The voucher's automatic price — the picked room's commission for every
   *  billed day (a day rest counts as one). A typed amount overrides it. */
  const refAutoFor = (d: Draft) =>
    d.room?.commission ? Number(d.room.commission) * (d.mode === 'dayrest' ? 1 : d.units) : 0
  const billLinesFor = (d: Draft): ReceiptLine[] => {
    const unit = d.mode === 'dayrest' ? `${d.units}h day rest` : `${d.units} night${d.units === 1 ? '' : 's'} @`
    const lines: ReceiptLine[] = []
    const rate = (r: Room, agreed?: number | null) => (d.mode === 'dayrest' ? agreed ?? Number(r.day_rest_price ?? r.price) : agreed ?? Number(r.price))
    if (d.room) lines.push({ guest: d.guest_name, label: d.room.name + (d.room.type_label ? ` · ${d.room.type_label}` : ''), detail: `${unit} ${formatMoney(rate(d.room, d.rate))}${d.mode === 'dayrest' ? '' : '/night'}`, amount: rate(d.room, d.rate) * (d.mode === 'dayrest' ? 1 : d.units) })
    for (const p of d.party)
      if (p.room) lines.push({ guest: p.name, label: p.room.name, detail: `${unit} ${formatMoney(rate(p.room, p.rate))}${d.mode === 'dayrest' ? '' : '/night'}`, amount: rate(p.room, p.rate) * (d.mode === 'dayrest' ? 1 : d.units) })
    for (const id of d.packages) {
      const p = pkgById.get(id)
      if (p) lines.push({ guest: d.guest_name, label: p.name, detail: 'Extra package', amount: Number(p.amount) })
    }
    return lines
  }

  /** The bill bubble — rows stay editable so the receptionist can agree a
   *  different room rate until the booking is saved. */
  const billMsg = (d: Draft): Omit<Msg, 'id' | 'ts' | 'side'> => {
    const lines = billLinesFor(d)
    const total = lines.reduce((n, l) => n + l.amount, 0)
    return {
      text: `Here is the bill — ${lines.map((l) => `${l.label} ${formatMoney(l.amount)}`).join(', ')}. Total ${formatMoney(total)}. Tap a price to change it.`,
      widget: { type: 'bill', lines, total },
    }
  }

  /* ---------- step transitions ---------- */

  const nextAfterRoom = (d: Draft) => go('packages', d)

  /** Companions' details run first, then dates, then each companion's room —
   *  the period has to be known before a room can be checked for clashes. */
  const afterGuests = (d: Draft) => {
    if (d.compIdx < d.party.length) return go('comp_phone', d)
    if (d.mode === 'reserve') return go('startdate', d)
    // Check-ins and day rests move in now — the clock starts at the answer.
    const nd = { ...d, start: new Date() }
    setDraft(nd)
    return go(dayRestOrNights(nd), nd)
  }
  const dayRestOrNights = (d: Draft) => (d.mode === 'dayrest' ? 'hours' : 'nights') as Step

  const afterDates = (d: Draft) => {
    if (d.roomIdx < d.party.length) return go('comp_room', d)
    return go(d.room ? 'packages' : 'roomtype', d)
  }

  /** Start a fresh draft (optionally carrying the preset room / mode). */
  const restart = useCallback((mode?: RegisterMode) => {
    const d = blankDraft(mode ?? 'stay', presetRoom ?? null)
    setDraft(d)
    setApplyCredit(true)
    if (mode) {
      if (foreign) {
        bot([{ text: `${open?.opened_by_name ?? 'Another receptionist'} has the counter till open — registrations are view-only until they close it.`, chips: [{ act: 'menu', label: 'Back to menu' }] }])
        setStep('menu')
        return
      }
      if (mode !== 'reserve' && !open) {
        bot([
          { text: `The counter till is closed — open it before checking anyone in or collecting money.` },
          { text: 'Open it now, or hold a reservation instead?', chips: [{ act: 'nav:accounts/counter', label: 'Open the counter' }, { act: 'mode:reserve', label: 'Reserve a room' }] },
        ])
        setStep('menu')
        return
      }
      go('phone', d)
    } else go('menu', d)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foreign, open, presetRoom, go, bot])

  // Opening — the chat goes straight to the options (or jumps into a mode when
  // the URL asked for one). No greeting, no typing delay.
  const greeted = useRef(false)
  useEffect(() => {
    if (greeted.current) return
    greeted.current = true
    if (startMode) restart(startMode)
    else go('menu', blankDraft('stay', presetRoom ?? null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------- chip handling ---------- */

  const onChip = (msg: Msg, act: string) => {
    consume(msg.id)
    const [kind, val] = act.split(/:(.*)/) as [string, string?]
    const d = draft

    const echo = (label: string) => me_say(label)
    const chipLabel = msg.chips?.find((c) => c.act === act)?.label ?? act

    switch (kind) {
      case 'menu': echo(chipLabel); return go('menu', d)
      case 'restart':
        echo('Start over')
        return restart()
      case 'nav': {
        echo(chipLabel)
        return nav(`/branch-receptionist/${val}`)
      }
      case 'mode': {
        const mode = val as RegisterMode
        echo(chipLabel)
        const nd = { ...blankDraft(mode, presetRoom ?? null), guest_name: d.guest_name, guest_phone: d.guest_phone }
        setDraft(nd)
        if (foreign) {
          bot([{ text: `${open?.opened_by_name ?? 'Another receptionist'} has the counter till open — registrations are view-only until they close it.` }])
          return go('menu', nd)
        }
        if (mode !== 'reserve' && !open) {
          bot([
            { text: 'The counter till is closed — open it before checking anyone in or collecting money.' },
            { text: 'Open it now, or hold a reservation instead?', chips: [{ act: 'nav:accounts/counter', label: 'Open the counter' }, { act: 'mode:reserve', label: 'Reserve a room' }] },
          ])
          return
        }
        return go('phone', nd)
      }
      case 'client': {
        echo(chipLabel)
        if (val === 'use' && foundRef.current) {
          const g = foundRef.current
          const nd = { ...d, guest_name: g.name.toUpperCase(), guest_email: g.email, guest_id_type: g.id_type, guest_id_number: g.id_number, guest_nationality: g.nationality, guest_notes: g.notes }
          setDraft(nd)
          bot([{ text: `Done — ${g.name}'s saved details are in.` }])
          return go('guests', nd)
        }
        return go('name', d)
      }
      case 'phone': {
        // 'phone:skip' — phones are optional on both guest prompts.
        if (step !== 'phone' && step !== 'comp_phone') return
        echo(chipLabel)
        return go(step === 'comp_phone' ? 'comp_name' : 'name', d)
      }
      case 'compclient': {
        echo(chipLabel)
        const g = compFound.current
        compFound.current = null
        if (val === 'use' && g) {
          const nd = { ...d, party: d.party.map((p, i) => (i === d.compIdx ? { ...p, name: g.name.toUpperCase() } : p)), compIdx: d.compIdx + 1 }
          setDraft(nd)
          bot([{ text: `Done — ${g.name}'s saved details are in.` }])
          return afterGuests(nd)
        }
        return go('comp_name', d)
      }
      case 'id': {
        echo(chipLabel)
        if (val === 'skip') {
          const nd: Draft = { ...d, guest_id_type: '', guest_id_number: '' }
          setDraft(nd)
          return go('guests', nd)
        }
        const nd = { ...d, guest_id_type: val as GuestIdType }
        setDraft(nd)
        return go('idnum', nd)
      }
      case 'guests': {
        echo(chipLabel)
        if (val === 'x') return go('guests_x', d)
        const n = Number(val)
        const nd = { ...d, party: Array.from({ length: Math.max(0, n - 1) }, () => ({ name: '', phone: '', room: null, rate: null })), compIdx: 0, roomIdx: 0 }
        setDraft(nd)
        return afterGuests(nd)
      }
      case 'date': {
        echo(chipLabel)
        const dt = new Date()
        if (val === 'tomorrow') dt.setDate(dt.getDate() + 1)
        dt.setMinutes(0, 0, 0)
        const nd = { ...d, start: dt }
        setDraft(nd)
        bot([{ text: `${fmtDT(dt)} — got it.` }])
        return go('nights', nd)
      }
      case 'nights': {
        echo(chipLabel)
        if (val === 'x') return go('nights_x', d)
        const nd = { ...d, units: Number(val) }
        setDraft(nd)
        return afterDates(nd)
      }
      case 'hours': {
        echo(chipLabel)
        if (val === 'x') return go('hours_x', d)
        const nd = { ...d, units: Number(val) }
        setDraft(nd)
        return afterDates(nd)
      }
      case 'rtype': {
        echo(chipLabel)
        const nd = { ...d, roomType: val ?? '' }
        setDraft(nd)
        return go('room', nd)
      }
      case 'room': {
        const r = rooms.find((x) => x.id === Number(val))
        if (!r) return
        echo(r.name)
        if (step === 'comp_room') {
          const nd = { ...d, party: d.party.map((p, i) => (i === d.roomIdx ? { ...p, room: r } : p)), roomIdx: d.roomIdx + 1 }
          setDraft(nd)
          return afterDates(nd)
        }
        const nd = { ...d, room: r }
        setDraft(nd)
        return nextAfterRoom(nd)
      }
      case 'roomshare': {
        echo('Shares the main room')
        const nd = { ...d, party: d.party.map((p, i) => (i === d.roomIdx ? { ...p, room: null, rate: null } : p)), roomIdx: d.roomIdx + 1 }
        setDraft(nd)
        return afterDates(nd)
      }
      case 'roomskip': {
        // Reservations may be taken without a room — allocation happens on arrival.
        echo('Allocate on arrival')
        const nd = { ...d, room: null }
        setDraft(nd)
        return nextAfterRoom(nd)
      }
      case 'pkgtoggle': {
        const id = Number(val)
        const nd = { ...d, packages: d.packages.includes(id) ? d.packages.filter((x) => x !== id) : [...d.packages, id] }
        setDraft(nd)
        return
      }
      case 'pkgdone': {
        echo(d.packages.length ? `${d.packages.length} package${d.packages.length === 1 ? '' : 's'} added` : 'No packages')
        return go('paymethod', d)
      }
      case 'pay': {
        const m = val as PaymentMethod
        echo(chipLabel)
        const nd = { ...d, payMethod: m }
        setDraft(nd)
        if (m === 'later') return go('refopt', nd)
        if (needsRef(m)) return go('payref', nd)
        return go('payamount', nd)
      }
      case 'amount': {
        echo(chipLabel)
        if (val === 'x') return go('payamount_x', d)
        const nd = { ...d, payAmount: String(billFor(d)) }
        setDraft(nd)
        return go('refopt', nd)
      }
      case 'deposit': {
        echo(chipLabel)
        if (val === 'x') return go('deposit_x', d)
        const nd = { ...d, deposit: val === '0' ? '' : String(val) }
        setDraft(nd)
        // A prepayment needs its channel — a method is picked before moving on.
        return go(Number(val) > 0 ? 'premethod' : 'refopt', nd)
      }
      case 'prepay': {
        const m = val as PaymentMethod
        echo(chipLabel)
        const nd = { ...d, payMethod: m }
        setDraft(nd)
        if (needsRef(m)) return go('preref', nd)
        return go('refopt', nd)
      }
      case 'credit': {
        echo(chipLabel)
        setApplyCredit(val === 'yes')
        return go('review', d)
      }
      case 'ref': {
        echo(chipLabel)
        if (val === 'no') {
          const nd = { ...d, ref_name: '', ref_phone: '', ref_commission: '' }
          setDraft(nd)
          return go('review', nd)
        }
        if (val === 'ota') {
          // A Bookings.com booking — recorded as the referrer with no phone and
          // a zero commission, so no voucher fee ever pays out.
          const nd = { ...d, ref_name: 'BOOKINGS.COM', ref_phone: '', ref_commission: '0' }
          setDraft(nd)
          return go('review', nd)
        }
        return go('refname', d)
      }
      case 'refcomm': {
        echo(chipLabel)
        if (val === 'x') return go('refcomm_x', d)
        const nd = { ...d, ref_commission: '' }
        setDraft(nd)
        return go('review', nd)
      }
      case 'confirm':
        echo('Confirm booking')
        return void save(d)
      case 'new':
        echo('New registration')
        return restart()
      case 'print': {
        echo('Print the receipt')
        const last = lastSaved.current
        if (last) {
          bot([{ text: 'Printing the receipt…' }])
          printReceipt(last.booking, last.lines).catch(() => bot([{ text: "Couldn't print — the booking is saved either way." }]))
        }
        return
      }
    }
  }

  /* ---------- typed answers ---------- */

  const foundRef = useRef<GuestRef | null>(null)
  const compFound = useRef<GuestRef | null>(null)

  const onSend = () => {
    const v = text.trim()
    if (!v) return
    setText('')
    me_say(v)
    answer(v)
  }

  const answer = (v: string) => {
    const d = draft
    if (/^(restart|start over|menu|cancel|stop)$/i.test(v.trim())) return restart()
    const num = Number(v.replace(/[^\d.]/g, ''))
    switch (step) {
      case 'menu': {
        const q = v.toLowerCase()
        if (/reserv|book|hold/.test(q)) return onChip({ id: idRef.current, side: 'in', ts: 0, chips: [{ act: 'mode:reserve', label: 'Reserve a room' }] } as Msg, 'mode:reserve')
        if (/day.?rest|hours?/.test(q)) return onChip({ id: idRef.current, side: 'in', ts: 0, chips: [{ act: 'mode:dayrest', label: 'Day rest' }] } as Msg, 'mode:dayrest')
        if (/check.?in|stay|arriv|night/.test(q)) return onChip({ id: idRef.current, side: 'in', ts: 0, chips: [{ act: 'mode:stay', label: 'Check in now' }] } as Msg, 'mode:stay')
        return go('menu', d)
      }
      case 'phone': {
        if (/^(skip|no phone)$/i.test(v.trim())) return go('name', d)
        if (!phoneComplete(v)) return bot([{ text: 'That number looks short — type the full phone number, or tap Skip.' }])
        const nd = { ...d, guest_phone: v.trim() }
        setDraft(nd)
        const matches = clients.filter((c) => tail9ish(c.phone) === tail9ish(v))
        if (matches.length === 1) {
          foundRef.current = matches[0]
          setStep('clientok')
          return bot([{
            text: `This number is registered to ${matches[0].name}. Fill in their saved details?`,
            chips: [{ act: 'client:use', label: 'Use saved details' }, { act: 'client:keep', label: 'Keep what I typed' }],
          }])
        }
        foundRef.current = null
        return go('name', nd)
      }
      case 'name': {
        if (v.trim().length < 2) return bot([{ text: 'A full name helps — at least two letters.' }])
        const nd = { ...d, guest_name: v.trim().toUpperCase() }
        setDraft(nd)
        return go('idtype', nd)
      }
      case 'clientok':
        return bot([{ text: 'Pick one of the buttons above.' }])
      case 'idtype':
        return bot([{ text: 'Tap a document type above, or Skip.' }])
      case 'idnum': {
        if (v.trim().length < 3) return bot([{ text: 'Type the document number as printed on the ID.' }])
        const nd = { ...d, guest_id_number: v.trim() }
        setDraft(nd)
        return go('guests', nd)
      }
      case 'guests':
      case 'guests_x': {
        const n = Math.floor(num)
        if (!(n >= 1 && n <= 30)) return bot([{ text: 'How many guests — a number between 1 and 30.' }])
        const nd = { ...d, party: Array.from({ length: Math.max(0, n - 1) }, () => ({ name: '', phone: '', room: null, rate: null })), compIdx: 0, roomIdx: 0 }
        setDraft(nd)
        return afterGuests(nd)
      }
      case 'comp_phone': {
        if (/^(skip|no phone)$/i.test(v.trim())) return go('comp_name', d)
        if (!phoneComplete(v)) return bot([{ text: 'That number looks short — type the full phone number, or tap Skip.' }])
        const nd = { ...d, party: d.party.map((p, i) => (i === d.compIdx ? { ...p, phone: v.trim() } : p)) }
        setDraft(nd)
        const matches = clients.filter((c) => tail9ish(c.phone) === tail9ish(v))
        if (matches.length === 1) {
          compFound.current = matches[0]
          setStep('compok')
          return bot([{
            text: `This number is registered to ${matches[0].name}. Fill in their saved details?`,
            chips: [{ act: 'compclient:use', label: 'Use saved details' }, { act: 'compclient:keep', label: 'Keep what I typed' }],
          }])
        }
        compFound.current = null
        return go('comp_name', nd)
      }
      case 'compok':
        return bot([{ text: 'Pick one of the buttons above.' }])
      case 'comp_name': {
        if (v.trim().length < 2) return bot([{ text: 'Their name, please — at least two letters.' }])
        const nd = { ...d, party: d.party.map((p, i) => (i === d.compIdx ? { ...p, name: v.trim().toUpperCase() } : p)), compIdx: d.compIdx + 1 }
        setDraft(nd)
        return afterGuests(nd)
      }
      case 'comp_room':
        return bot([{ text: 'Tap a room card above to allocate it, or "Shares main room".' }])
      case 'startdate':
        return bot([{ text: 'Use the date picker above, or tap Today / Tomorrow.' }])
      case 'nights':
      case 'nights_x': {
        const n = Math.floor(num)
        if (!(n >= 1 && n <= 365)) return bot([{ text: 'How many nights — between 1 and 365.' }])
        const nd = { ...d, units: n }
        setDraft(nd)
        return afterDates(nd)
      }
      case 'hours':
      case 'hours_x': {
        const n = Math.floor(num)
        if (!(n >= 1 && n <= 12)) return bot([{ text: 'A day rest runs 1 to 12 hours.' }])
        const nd = { ...d, units: n }
        setDraft(nd)
        return afterDates(nd)
      }
      case 'roomtype':
      case 'room': {
        const q = v.toLowerCase()
        if (d.mode === 'reserve' && /^(skip|later|none|no room)/.test(q)) {
          const nd = { ...d, room: null }
          setDraft(nd)
          return nextAfterRoom(nd)
        }
        const r = rooms.find((x) => x.name.toLowerCase() === q || x.name.toLowerCase().includes(q))
        if (r && usableFor(d, r, -1, busyFor(d))) return onChip({ id: idRef.current, side: 'in', ts: 0 } as Msg, `room:${r.id}`)
        return bot([{ text: `I couldn't find a free room called "${v}" for that period — tap a card above${d.mode === 'reserve' ? ', or "No room yet"' : ''}.` }])
      }
      case 'packages':
        return bot([{ text: 'Tap packages above to add them, then Done — or Skip.' }])
      case 'paymethod':
        return bot([{ text: 'Pick a payment method above.' }])
      case 'payref': {
        const nd = { ...d, payRef: v.trim() }
        setDraft(nd)
        return go('payamount', nd)
      }
      case 'payamount':
      case 'payamount_x': {
        if (!(num > 0)) return bot([{ text: 'Type the amount received — numbers only.' }])
        const nd = { ...d, payAmount: String(num) }
        setDraft(nd)
        return go('refopt', nd)
      }
      case 'deposit':
      case 'deposit_x': {
        if (!(num >= 0) || v.trim() === '') return bot([{ text: 'Type the prepayment amount — or tap "No prepayment".' }])
        const nd = { ...d, deposit: String(num) }
        setDraft(nd)
        return go(num > 0 ? 'premethod' : 'refopt', nd)
      }
      case 'premethod':
        return bot([{ text: 'Pick how they paid — one of the methods above.' }])
      case 'preref': {
        const nd = { ...d, payRef: v.trim() }
        setDraft(nd)
        return go('refopt', nd)
      }
      case 'refopt':
        return bot([{ text: 'Tap "No referral", "Add referrer" or "Bookings.com" above.' }])
      case 'refname': {
        const nd = { ...d, ref_name: v.trim().toUpperCase() }
        setDraft(nd)
        return go('refphone', nd)
      }
      case 'refphone': {
        if (!phoneComplete(v)) return bot([{ text: 'Type the referrer’s full phone number.' }])
        const nd = { ...d, ref_phone: v.trim() }
        setDraft(nd)
        return go('refcomm', nd)
      }
      case 'refcomm':
      case 'refcomm_x': {
        if (/^(auto|skip)$/i.test(v.trim())) {
          const nd = { ...d, ref_commission: '' }
          setDraft(nd)
          return go('review', nd)
        }
        if (!/\d/.test(v) || !(num >= 0)) return bot([{ text: 'Type the voucher amount — or "auto" for the room’s standard commission.' }])
        const nd = { ...d, ref_commission: String(num) }
        setDraft(nd)
        return go('review', nd)
      }
      case 'review':
        return bot([{ text: 'Confirm the booking above, or start over.' }])
      case 'done':
        bot([{
          text: 'All done here. Start another registration whenever you’re ready.',
          chips: [{ act: 'new', label: 'New registration' }],
        }])
        return
    }
  }

  /* ---------- save ---------- */

  const lastSaved = useRef<{ booking: Booking; lines: ReceiptLine[] } | null>(null)

  async function save(d: Draft) {
    const e = endFor(d)
    // Reservations may be taken without a room — everything else needs one.
    if (!d.start || !e || (d.mode !== 'reserve' && !d.room)) return bot([{ text: 'Something is missing — let’s start over.' }])
    const clash = d.room
      ? liveBookings.find((b) => b.room === d.room!.id && new Date(b.start) < e && new Date(b.end) > d.start!)
      : undefined
    if (clash) {
      bot([{ text: `${d.room!.name} just got ${clash.status} by ${clash.guest_name} — pick another room.`, widget: { type: 'rooms', rooms: pickableRooms(d, -1), busy: busyFor(d), gi: -1 } }])
      onSaved()
      return setStep('room')
    }
    setSaving(true)
    const payload: BookingRegister = {
      room: d.room ? d.room.id : null,
      guest_name: d.guest_name,
      guest_phone: d.guest_phone.trim(),
      guest_email: d.guest_email.trim(),
      guest_id_type: d.guest_id_number.trim() ? (d.guest_id_type || 'national_id') : '',
      guest_id_number: d.guest_id_number.trim(),
      guest_nationality: d.guest_nationality.trim(),
      guest_notes: d.guest_notes.trim(),
      companions: d.party.map((c) => ({
        name: c.name.trim(), phone: c.phone.trim(), email: '', id_type: '' as const, id_number: '',
        nationality: '', notes: '', room: c.room ? c.room.id : null, start: null, end: null,
        rate: c.room ? (c.rate ?? null) : null,
      })),
      rate: d.rate ?? null,
      referrer_name: d.ref_name.trim(),
      referrer_phone: d.ref_phone.trim(),
      // Blank keeps the voucher on the room's automatic commission pricing.
      referrer_commission: d.ref_commission === '' ? null : Number(d.ref_commission),
      packages: d.packages.map((id) => ({ guest: 0, package: id })),
      guests: 1 + d.party.length,
      kind: d.mode === 'reserve' ? 'reservation' : d.mode === 'dayrest' ? 'day_rest' : 'stay',
      start: d.start.toISOString(),
      end: e.toISOString(),
      payments:
        d.mode === 'reserve'
          ? Number(d.deposit) > 0 && d.payMethod
            // A prepayment is a real payment on the reservation — the till must
            // be open, so send it and let the server say otherwise.
            ? [{ guest: 0, amount: Number(d.deposit), method: d.payMethod as PaymentMethod, reference: d.payRef.trim() || 'Reservation prepayment', paid_at: null }]
            : []
          : d.payMethod === 'later'
            ? [{ guest: 0, amount: 0, method: 'later' as PaymentMethod, reference: '', paid_at: null }]
            : [{ guest: 0, amount: Number(d.payAmount || billFor(d)), method: d.payMethod as PaymentMethod, reference: d.payRef.trim(), paid_at: null }],
    }
    try {
      const saved = await bnb.registerBooking(payload)
      // House-held credit the client opted to spend — settles onto the bill as
      // a voucher payment; a failure leaves the credit outstanding to retry.
      let final = saved
      let creditNote = ''
      if (applyCredit && creditTotal > 0) {
        try {
          final = (await bnb.redeemCredit(saved.id)).booking
          creditNote = ` Their ${formatMoney(creditTotal)} advance credit applied to the bill.`
        } catch { /* The booking stands — the credit stays redeemable. */ }
      }
      setStep('done')
      const lines = billLinesFor(d)
      lastSaved.current = { booking: final, lines }
      const total = lines.reduce((n, l) => n + l.amount, 0)
      bot([
        { text: `Done — ${saved.guest_name} is ${saved.room_name ? `booked into ${saved.room_name}` : 'reserved — a room gets allocated when they arrive'}.${creditNote}`, widget: { type: 'receipt', booking: final, lines, total } },
        {
          text: 'Anything else?',
          chips: [{ act: 'new', label: 'New registration' }, { act: 'print', label: 'Print receipt' }, { act: 'nav:guests-in-house/in-house', label: 'Guests in house' }],
        },
      ])
      onSaved()
    } catch (err) {
      const { message } = parseApiError(err)
      bot([
        { text: `Couldn't save that — ${message}` },
        { text: 'Fix and try again?', chips: [{ act: 'confirm', label: 'Try again' }, { act: 'restart', label: 'Start over' }] },
      ])
      onSaved()
    } finally {
      setSaving(false)
    }
  }

  /* ---------- widgets ---------- */

  /** Room lists expand in place — the "+N more rooms" footer reveals every
   *  card, keyed by the message so each list remembers its own state. */
  const [roomsAll, setRoomsAll] = useState<Record<number, boolean>>({})

  const roomWidget = (w: Extract<Widget, { type: 'rooms' }>, mid: number) => {
    const { rooms: list, gi } = w
    /** Only the live prompt answers — picked rooms and stale lists go inert. */
    const live = (gi === -1 && step === 'room') || (gi >= 0 && step === 'comp_room' && gi === draft.roomIdx)
    const all = !!roomsAll[mid]
    return (
      <div className="mt-1 space-y-2">
        <div className="grid gap-2">
          {(all ? list : list.slice(0, 12)).map((r) => {
            const blocked = w.busy.get(r.id)
            const off = blocked || r.status !== 'active' || !usableFor(draft, r, gi, w.busy)
            const rate = dayRest ? Number(r.day_rest_price ?? r.price) : Number(r.price)
            return (
              <button
                key={r.id}
                type="button"
                disabled={!!off || saving || !live}
                onClick={() => onChip({ id: mid, side: 'in', ts: 0 } as Msg, `room:${r.id}`)}
                className={`flex items-center gap-3 rounded-xl border p-2 text-left transition ${wa.divider} ${
                  off ? 'opacity-45' : 'hover:border-[#00a884] hover:bg-[#00a884]/5'
                }`}
              >
                {r.photo ? (
                  <img src={r.photo} alt={r.name} className="size-14 shrink-0 rounded-lg object-cover" />
                ) : (
                  <span className="grid size-14 shrink-0 place-items-center rounded-lg bg-[#00a884]/10 text-[#00a884]">
                    <BedDouble className="size-6" />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-sm font-semibold ${wa.text}`}>{r.name}</span>
                  <span className={`block truncate text-xs ${wa.muted}`}>
                    {r.type_label} · sleeps {r.capacity}
                  </span>
                  <span className={`block text-xs font-medium ${blocked ? 'text-rose-500' : off ? 'text-amber-600' : 'text-[#00a884]'}`}>
                    {blocked ?? (r.status !== 'active' ? r.status_label : `${formatMoney(rate)}${dayRest ? ' flat' : '/night'}`)}
                  </span>
                </span>
                {!off && <DoorOpen className="size-4 shrink-0 text-[#00a884]" />}
              </button>
            )
          })}
        </div>
        {gi >= 0 && live && (
          <button
            type="button"
            onClick={() => onChip({ id: mid, side: 'in', ts: 0 } as Msg, 'roomshare')}
            className="w-full rounded-full border border-[#00a884]/50 px-3 py-1.5 text-[13px] font-medium text-[#00a884] transition hover:bg-[#00a884] hover:text-white"
          >
            Shares the main room — no extra charge
          </button>
        )}
        {list.length > 12 && (
          <button
            type="button"
            onClick={() => setRoomsAll((m) => ({ ...m, [mid]: !all }))}
            className="w-full py-1 text-center text-[12px] font-medium text-[#00a884] transition hover:underline"
          >
            {all ? 'Show less' : `+${list.length - 12} more rooms`}
          </button>
        )}
      </div>
    )
  }

  /** Which bill row's rate is being edited right now — 'main' or 'p{idx}'. */
  const [rateEdit, setRateEdit] = useState<{ key: string; value: string } | null>(null)

  /** The bill renders from the live draft so an edited rate reprices in place —
   *  tapping a room's price opens an input for the agreed rate. Editable until
   *  the booking is saved. */
  const billWidget = () => {
    const d = draft
    const live = !saving && step !== 'menu' && step !== 'done'
    const unit = d.mode === 'dayrest' ? `${d.units}h day rest` : `${d.units} night${d.units === 1 ? '' : 's'} @`
    const per = d.mode === 'dayrest' ? ' flat' : '/night'
    const listed = (r: Room) => (d.mode === 'dayrest' ? Number(r.day_rest_price ?? r.price) : Number(r.price))
    const rows = (
      [
        d.room ? { key: 'main', guest: '', room: d.room, rate: d.rate } : null,
        ...d.party.map((p, i) => (p.room ? { key: `p${i}`, guest: p.name.split(' ')[0], room: p.room, rate: p.rate } : null)),
      ].filter(Boolean) as { key: string; guest: string; room: Room; rate: number | null }[]
    )
    const commit = () => {
      if (!rateEdit) return
      const n = Number(rateEdit.value)
      const v = n > 0 ? n : null
      setDraft(
        rateEdit.key === 'main'
          ? { ...d, rate: v }
          : { ...d, party: d.party.map((p, i) => (`p${i}` === rateEdit.key ? { ...p, rate: v } : p)) },
      )
      setRateEdit(null)
    }
    return (
      <div className={`mt-1 min-w-[min(15rem,100%)] rounded-lg border px-3 py-2 ${wa.divider}`}>
        {rows.map((row) => {
          // A 'listed prices only' branch prices every night at the card — an
          // agreed rate can't be picked, so the edit affordance stays hidden.
          const eff = profile?.listed_prices_only ? listed(row.room) : row.rate ?? listed(row.room)
          const editing = rateEdit?.key === row.key
          return (
            <div key={row.key} className="flex items-center justify-between gap-3 py-0.5">
              <span className="min-w-0">
                <span className={`block truncate text-[13px] ${wa.text}`}>
                  {row.guest ? `${row.guest} · ` : ''}{row.room.name}{row.room.type_label ? ` · ${row.room.type_label}` : ''}
                </span>
                <span className={`block text-[11px] ${wa.muted}`}>
                  {unit} {formatMoney(eff)}{per}{row.rate != null && !profile?.listed_prices_only ? ' · agreed' : ''}
                </span>
              </span>
              {editing ? (
                <input
                  autoFocus
                  type="number"
                  min={0}
                  value={rateEdit.value}
                  onChange={(e) => setRateEdit({ key: row.key, value: e.target.value })}
                  onBlur={commit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commit()
                  }}
                  className={`w-24 shrink-0 rounded-md border bg-transparent px-1.5 py-0.5 text-right text-[13px] tabular-nums outline-none focus:border-[#00a884] ${wa.divider} ${wa.text}`}
                />
              ) : live && !profile?.listed_prices_only ? (
                <button
                  type="button"
                  aria-label={`Edit the ${row.room.name} rate`}
                  title="Tap to agree a different rate"
                  onClick={() => setRateEdit({ key: row.key, value: String(eff) })}
                  className="flex shrink-0 items-center gap-1 rounded-md px-1 py-0.5 transition hover:bg-[#00a884]/10"
                >
                  <span className={`text-[13px] font-medium tabular-nums underline decoration-dotted underline-offset-2 ${wa.text}`}>
                    {formatMoney(eff * (d.mode === 'dayrest' ? 1 : d.units))}
                  </span>
                  <Pencil className={`size-3 ${wa.muted}`} />
                </button>
              ) : (
                <span className={`shrink-0 text-[13px] font-medium tabular-nums ${wa.text}`}>{formatMoney(eff * (d.mode === 'dayrest' ? 1 : d.units))}</span>
              )}
            </div>
          )
        })}
        {d.packages.map((id) => {
          const p = pkgById.get(id)
          return p ? (
            <div key={`pkg-${id}`} className="flex items-center justify-between gap-3 py-0.5">
              <span className="min-w-0">
                <span className={`block truncate text-[13px] ${wa.text}`}>{p.name}</span>
                <span className={`block text-[11px] ${wa.muted}`}>Extra package</span>
              </span>
              <span className={`shrink-0 text-[13px] font-medium tabular-nums ${wa.text}`}>{formatMoney(p.amount)}</span>
            </div>
          ) : null
        })}
        <div className={`mt-1 flex justify-between border-t pt-1.5 ${wa.divider}`}>
          <span className={`text-[13px] font-bold ${wa.text}`}>Total</span>
          <span className="text-[13px] font-bold tabular-nums text-[#00a884]">{formatMoney(billFor(d))}</span>
        </div>
        {live && <p className={`mt-1 text-[10.5px] ${wa.muted}`}>Tap a price to agree a different rate — clear it to go back to the listed price.</p>}
      </div>
    )
  }

  const summaryWidget = () => {
    const d = draft
    const rows: [string, ReactNode][] = [
      ['Booking', MODE_LABEL[d.mode]],
      ['Guest', d.guest_name],
      ['Phone', d.guest_phone || '—'],
      d.guest_id_number ? ['ID', `${GUEST_ID_TYPES.find((g) => g.value === d.guest_id_type)?.label ?? d.guest_id_type} ${d.guest_id_number}`] : null,
      ['Party', `${1 + d.party.length} guest${d.party.length ? 's' : ''}`],
      ['Rooms', [d.room?.name ?? (d.mode === 'reserve' ? 'Allocated on arrival' : null), ...d.party.map((p) => `${p.name.split(' ')[0]}: ${p.room?.name ?? 'shares'}`)].filter(Boolean).join(', ')],
      ['In', d.start ? fmtDT(d.start) : '—'],
      ['Out', end ? fmtDT(end) : '—'],
      ['Bill', formatMoney(bill)],
      d.packages.length ? ['Packages', d.packages.map((id) => pkgById.get(id)?.name).filter(Boolean).join(', ')] : null,
      d.mode === 'reserve'
        ? ['Prepayment', Number(d.deposit) > 0 ? `${PAYMENT_METHODS.find((m) => m.value === d.payMethod)?.label ?? d.payMethod} · ${formatMoney(Number(d.deposit))}${d.payRef ? ` · ${d.payRef}` : ''}` : 'None']
        : ['Payment', d.payMethod === 'later' ? 'Pay later' : `${PAYMENT_METHODS.find((m) => m.value === d.payMethod)?.label ?? d.payMethod} · ${formatMoney(Number(d.payAmount || bill))}${d.payRef ? ` · ${d.payRef}` : ''}`],
      d.ref_name ? ['Referred by', `${d.ref_name}${d.ref_phone ? ` ${d.ref_phone}` : ''}`] : null,
      d.ref_name ? ['Gift voucher', `${formatMoney(d.ref_commission === '' ? refAutoFor(d) : Number(d.ref_commission))}${d.ref_commission === '' ? ' · auto' : ''}`] : null,
    ].filter(Boolean) as [string, ReactNode][]
    return (
      <div className={`mt-1 min-w-[min(15.625rem,100%)] rounded-lg border px-3 py-2 ${wa.divider}`}>
        {rows.map(([k, v], i) => (
          <div key={i} className="flex items-baseline justify-between gap-4 py-0.5">
            <span className={`shrink-0 text-[12px] ${wa.muted}`}>{k}</span>
            <span className={`text-right text-[13px] font-medium ${wa.text}`}>{v}</span>
          </div>
        ))}
      </div>
    )
  }

  const packagesWidget = (w: Extract<Widget, { type: 'packages' }>, mid: number) => {
    const live = step === 'packages'
    return (
      <div className="mt-1 space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {w.list.map((p) => {
            const on = draft.packages.includes(p.id)
            return (
              <button
                key={p.id}
                type="button"
                disabled={!live}
                onClick={() => onChip({ id: mid, side: 'in', ts: 0 } as Msg, `pkgtoggle:${p.id}`)}
                className={`rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition disabled:opacity-60 ${
                  on ? 'border-[#00a884] bg-[#00a884] text-white' : `border-[#00a884]/50 text-[#00a884] ${wa.text}`
                }`}
              >
                {p.name} · {formatMoney(p.amount)}
              </button>
            )
          })}
        </div>
        {live && (
          <button
            type="button"
            onClick={() => onChip({ id: mid, side: 'in', ts: 0 } as Msg, 'pkgdone')}
            className="rounded-full bg-[#00a884] px-4 py-1.5 text-[13px] font-semibold text-white"
          >
            {draft.packages.length ? 'Done' : 'Skip'}
          </button>
        )}
      </div>
    )
  }

  const dateWidget = (mid: number) => (
    <input
      type="datetime-local"
      disabled={step !== 'startdate'}
      className={`mt-1 w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:border-[#00a884] disabled:opacity-60 ${wa.divider} ${wa.text} bg-transparent dark:[color-scheme:dark]`}
      min={localDT(new Date())}
      onChange={(e) => {
        const d = e.target.value ? new Date(e.target.value) : null
        if (!d || isNaN(d.getTime())) return
        const nd = { ...draft, start: d }
        setDraft(nd)
        consume(mid)
        me_say(fmtDT(d))
        go('nights', nd)
      }}
    />
  )

  const receiptWidget = (w: Extract<Widget, { type: 'receipt' }>) => {
    const b = w.booking
    return (
      <div className={`mt-1 min-w-[min(15.625rem,100%)] rounded-lg border px-3 py-2 ${wa.divider}`}>
        <div className="flex items-center justify-between">
          <span className={`text-[13px] font-bold ${wa.text}`}>{b.kind_label} #{b.id}</span>
          <span className="rounded-full bg-[#00a884]/15 px-2 py-0.5 text-[11px] font-semibold text-[#00a884]">{b.status_label}</span>
        </div>
        <p className={`mt-1 text-[13px] ${wa.text}`}>{b.guest_name} · {b.guest_phone || 'no phone'}</p>
        <p className={`text-[12px] ${wa.muted}`}>{b.room_name ?? 'Room pending allocation'} · {fmtDT(new Date(b.start))} → {fmtDT(new Date(b.end))}</p>
        <div className={`mt-1.5 flex justify-between border-t pt-1.5 text-[13px] ${wa.divider}`}>
          <span className={wa.muted}>Bill {formatMoney(b.bill)}</span>
          <span className={wa.muted}>Paid {formatMoney(b.paid)}</span>
          <span className={`font-semibold ${Number(b.balance) > 0 ? 'text-amber-600' : 'text-[#00a884]'}`}>
            Bal {formatMoney(b.balance)}
          </span>
        </div>
        <div className={`mt-1 flex items-center justify-end gap-1 text-[11px] ${wa.muted}`}>
          Saved <CheckCheck className="size-3.5" style={{ color: wa.tickRead }} />
        </div>
      </div>
    )
  }

  const widgetFor = (m: Msg) => {
    const w = m.widget!
    switch (w.type) {
      case 'rooms': return roomWidget(w, m.id)
      case 'bill': return billWidget()
      case 'summary': return summaryWidget()
      case 'packages': return packagesWidget(w, m.id)
      case 'datepick': return dateWidget(m.id)
      case 'receipt': return receiptWidget(w)
    }
  }

  /* ---------- render ---------- */

  const subtitle = saving ? 'saving…' : step === 'done' ? 'online' : 'front desk assistant'

  return (
    <div className={`flex h-full min-h-0 flex-col ${wa.chatBg}`}>
      {/* Chat header — room/contact bar like WhatsApp */}
      <header className={`flex items-center gap-2 px-2 py-1.5 sm:gap-3 sm:px-4 ${wa.panelSoft}`}>
        {onBack && (
          <button type="button" onClick={onBack} aria-label="Back" className={`grid size-9 place-items-center rounded-full ${wa.muted}`}>
            <ArrowLeft className="size-5" />
          </button>
        )}
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#00a884] text-white">
          <BedDouble className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`truncate text-[15px] font-medium ${wa.text}`}>Front Desk{presetRoom ? ` · ${presetRoom.name}` : ''}</p>
          <p className={`truncate text-[12.5px] ${wa.muted}`}>{subtitle}</p>
        </div>
        <button type="button" aria-label="Video call" className={`hidden size-9 place-items-center rounded-full sm:grid ${wa.muted}`}><Video className="size-5" /></button>
        <button type="button" aria-label="Call" className={`hidden size-9 place-items-center rounded-full sm:grid ${wa.muted}`}><Phone className="size-[18px]" /></button>
        <div className="relative">
          <button
            type="button"
            aria-label="Menu"
            onClick={() => setMenuOpen((o) => !o)}
            className={`grid size-9 place-items-center rounded-full ${wa.muted}`}
          >
            <MoreVertical className="size-5" />
          </button>
          {menuOpen && (
            <>
              <button type="button" aria-label="Close menu" onClick={() => setMenuOpen(false)} className="fixed inset-0 z-10 cursor-default" />
              <div className={`absolute right-0 top-full z-20 mt-1 w-52 overflow-hidden rounded-xl py-1.5 shadow-xl ring-1 ring-black/5 ${wa.panel}`}>
                <button type="button" onClick={() => { setMenuOpen(false); restart() }} className={`block w-full px-4 py-2.5 text-left text-sm ${wa.text} ${wa.hoverRow}`}>
                  New registration
                </button>
                <button type="button" onClick={() => { setMenuOpen(false); nav('/branch-receptionist/room-availability') }} className={`block w-full px-4 py-2.5 text-left text-sm ${wa.text} ${wa.hoverRow}`}>
                  Free rooms board
                </button>
                <button type="button" onClick={() => { setMenuOpen(false); nav('/branch-receptionist/guests-in-house/in-house') }} className={`block w-full px-4 py-2.5 text-left text-sm ${wa.text} ${wa.hoverRow}`}>
                  Guests in house
                </button>
                <button type="button" onClick={() => { setMenuOpen(false); toggleTheme() }} className={`block w-full px-4 py-2.5 text-left text-sm ${wa.text} ${wa.hoverRow}`}>
                  {theme === 'dark' ? 'Light mode' : 'Dark mode'}
                </button>
              </div>
            </>
          )}
        </div>
      </header>

      {/* Conversation */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Wallpaper />
        <ChatScroll deps={[msgs.length]}>
          <SysChip>TODAY</SysChip>
          <SysChip>Bookings and payments made here are saved to the branch ledger.</SysChip>
          {msgs.map((m) => (
            <div key={m.id}>
              <Bubble side={m.side} ts={m.ts} read={m.read} wide={!!m.widget}>
                {m.text && <div className="whitespace-pre-wrap break-words">{m.text}</div>}
                {m.widget && widgetFor(m)}
              </Bubble>
              {m.chips && <ChipBar chips={m.chips} disabled={saving} onPick={(act) => onChip(m, act)} />}
            </div>
          ))}
        </ChatScroll>
      </div>

      <Composer value={text} onChange={setText} onSend={onSend} disabled={saving} />
    </div>
  )
}
