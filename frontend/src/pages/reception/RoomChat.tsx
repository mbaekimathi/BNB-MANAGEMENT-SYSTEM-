import { ArrowLeft, BedDouble, MoreVertical, Phone, Video } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTheme } from '../../context/ThemeContext'
import { parseApiError } from '../../lib/api'
import { bnb, CHECKIN_METHODS, checkoutRelease, clientKey, enabledMethods, methodNeedsRef, useBranchProfile, type Booking, type PaymentMethod, type Room, type TillStatus } from '../../lib/bnb'
import { formatMoney } from '../../lib/hr'
import { fmtD, fmtDT } from './wa-util'
import { Bubble, ChipBar, ChatScroll, Composer, SysChip, Wallpaper, wa } from './chat-ui'

const needsRef = methodNeedsRef

interface Msg {
  id: number
  side: 'in' | 'out'
  ts: number
  text?: ReactNode
  booking?: Booking
  chips?: { act: string; label: string }[]
  /** Marker — render the room's current quick actions live instead of frozen chips. */
  actions?: boolean
}

/** Status line under the room name — what WhatsApp shows as "online / last seen". */
function presence(room: Room, live: Booking | undefined, next: Booking | undefined) {
  if (room.status !== 'active') return `${room.status_label.toLowerCase()} — can't take bookings`
  if (live?.status === 'occupied') return `occupied · out ${fmtDT(live.end)}`
  if (live?.status === 'reserved') return `reserved · ${live.guest_name} arrives ${fmtD(live.start)}`
  if (next) return `free now · next booking ${fmtD(next.start)}`
  return 'free now'
}

/**
 * One room's conversation — its bookings arrive as messages, oldest at the top.
 * Live bookings carry quick actions (check in, check out, payment, cancel)
 * handled through the same API the desk pages use.
 */
export default function RoomChat({ room, bookings, open, loaded, onBack, onChanged, onBook }: {
  room: Room
  bookings: Booking[]
  open: TillStatus | null
  /** Waits on the shared fetch before seeding the thread — else it opens empty. */
  loaded: boolean
  onBack?: () => void
  onChanged: () => void
  /** "Book this room" — the host switches to the registration chat preset here. */
  onBook: () => void
}) {
  const nav = useNavigate()
  const { resolved: theme, toggle: toggleTheme } = useTheme()
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  /** Payment mini-flow: which booking is being paid, and which prompt we're on. */
  const [pay, setPay] = useState<{ booking: Booking; method: PaymentMethod | ''; amount: string; ref: string; step: 'method' | 'ref' | 'amount'; checkin?: boolean } | null>(null)
  const idRef = useRef(1)
  const seeded = useRef(false)

  const history = bookings.filter((b) => b.room === room.id).sort((a, b) => a.start.localeCompare(b.start))
  /** The thread seeds the latest 15 bookings — anything older sits behind a
   *  "+N earlier bookings" button at the top until it's expanded. */
  const [older, setOlder] = useState(false)
  const earlier = history.slice(0, -15)
  const live = history.find((b) => b.status === 'occupied') ?? history.find((b) => b.status === 'reserved')
  const next = history.find((b) => b.status === 'reserved' && new Date(b.start).getTime() > Date.now())
  /** Money channels the branch accepts — a method switched off in branch
   *  settings drops out of the payment chips the flow offers. */
  const profile = useBranchProfile().data
  const checkinMethods = enabledMethods(profile, CHECKIN_METHODS)

  const push = useCallback((m: Omit<Msg, 'id' | 'ts'>) => {
    setMsgs((ms) => [...ms, { ...m, id: idRef.current++, ts: Date.now() }])
  }, [])

  const bot = useCallback((items: Omit<Msg, 'id' | 'ts' | 'side'>[]) => {
    items.forEach((m) => push({ ...m, side: 'in' }))
  }, [push])

  const consume = useCallback((id: number) => {
    setMsgs((ms) => ms.map((m) => ((m.chips || m.actions) && m.id <= id ? { ...m, chips: undefined, actions: undefined } : m)))
  }, [])

  /** The room's opening message — its bookings replayed as the thread, once the
   *  shared fetch has landed so the timeline isn't empty. */
  useEffect(() => {
    if (seeded.current || !loaded) return
    seeded.current = true
    const recent = history.slice(-15)
    setMsgs(
      recent.map((b) => ({ id: idRef.current++, side: 'in' as const, ts: new Date(b.created_at).getTime(), booking: b })),
    )
    bot([
      {
        text: live
          ? live.status === 'occupied'
            ? `${live.guest_name} is in house — out ${fmtDT(live.end)}. Balance ${formatMoney(live.balance)}${checkoutRelease(live, Date.now()) > 0 ? ` · ${formatMoney(checkoutRelease(live, Date.now()))} held ahead` : ''}.`
            : `${live.guest_name} holds this room from ${fmtDT(live.start)}.`
          : `${room.name} is free${next ? ` — next up, ${next.guest_name} on ${fmtD(next.start)}` : ''}.`,
      },
      { text: 'What can I do for you?', actions: true },
    ])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  function actionChips(): { act: string; label: string }[] {
    const chips: { act: string; label: string }[] = []
    if (live?.status === 'reserved' && room.status === 'active') chips.push({ act: `checkin:${live.id}`, label: 'Check in' })
    if (live?.status === 'reserved') chips.push({ act: `cancel:${live.id}`, label: 'Cancel booking' })
    if (live?.status === 'occupied') {
      chips.push({ act: `pay:${live.id}`, label: 'Record payment' })
      chips.push({ act: `checkout:${live.id}`, label: 'Check out' })
    }
    if (room.status === 'active') chips.push({ act: 'book', label: `Book ${room.name}` })
    chips.push({ act: 'nav:room-availability', label: 'Rooms board' })
    return chips
  }

  /** After an action lands, refresh the shared data then confirm in-thread. */
  async function act(fn: () => Promise<Booking>, done: string | ((b: Booking) => string)) {
    setBusy(true)
    try {
      const r = await fn()
      onChanged()
      bot([{ text: typeof done === 'function' ? done(r) : done }, { text: 'Anything else?', actions: true }])
    } catch (err) {
      bot([{ text: `Couldn't — ${parseApiError(err).message}` }, { text: 'Try again?', actions: true }])
    } finally {
      setBusy(false)
    }
  }

  /** Confirmation line after a checkout lands — credit means the guest left
   *  still owing for the nights they slept. */
  const doneText = (b: Booking, tail = '') => (next: Booking) =>
    (next.status === 'credit'
      ? `${b.guest_name} checked out on credit — ${room.name} is free, balance still due.`
      : `${b.guest_name} checked out — ${room.name} is free.`) + tail

  /** Checkout settles any advance first — money paid past the repriced bill
   *  (an early departure's unslept nights) refunds through a channel, or the
   *  house holds it as client credit. */
  const startCheckout = (b: Booking) => {
    const held = checkoutRelease(b, Date.now())
    if (!(held > 0)) return void act(() => bnb.checkoutBooking(b.id), doneText(b))
    bot([{
      text: `${b.guest_name} paid ahead — ${formatMoney(held)} releases over the repriced bill. Refund it, or does the house hold it as credit on their account?`,
      chips: [
        { act: `cos:keep:${b.id}`, label: `Hold ${formatMoney(held)} as credit` },
        { act: `cos:refund:${b.id}`, label: `Refund ${formatMoney(held)}` },
      ],
    }])
  }

  const startPay = async (b: Booking) => {
    // Money the house already holds for this client settles the bill without
    // the till — their advance credit redeems first, then the booking's held
    // balance covers the rest.
    let credit = 0
    try { credit = Number((await bnb.clientCredit(clientKey(b))).total) || 0 } catch { /* A failed lookup doesn't hold the payment. */ }
    const owing = Math.max(0, Number(b.balance))
    const held = Math.max(0, Number(b.held))
    const creditChip = credit > 0 ? [{ act: `credit:${b.id}`, label: `Use ${formatMoney(credit)} credit` }] : []
    if (!open && held < owing) {
      return bot([{
        text: `${b.guest_name} owes ${formatMoney(owing)} — the counter till is closed${credit > 0 ? `, but ${formatMoney(credit)} credit can come off the bill first` : ''}. Open it before taking money.`,
        chips: [...creditChip, { act: 'nav:accounts/counter', label: 'Open the counter' }],
      }])
    }
    setPay({ booking: b, method: '', amount: String(owing), ref: '', step: 'method' })
    const chips: { act: string; label: string }[] = [...creditChip]
    // The held balance settles the bill outright when it covers what's due.
    if (owing > 0 && held >= owing) chips.push({ act: 'pm:balance', label: `Held balance (${formatMoney(held)})` })
    if (open) chips.push(...checkinMethods.filter((m) => m.value !== 'later').map((m) => ({ act: `pm:${m.value}`, label: m.label })))
    bot([{
      text: `${b.guest_name} owes ${formatMoney(owing)} on this booking. How are they paying?`,
      chips,
    }])
  }

  /** Checking in a reservation collects on arrival first — the desk picks a
   *  channel, or the guest goes in pay-later when money can't move now. */
  const startCheckin = async (b: Booking) => {
    // Flag what the client carries before the room changes hands — advance
    // credit to redeem, or a balance still owed from an out-on-credit stay.
    let creditTotal = 0
    try {
      const c = await bnb.clientCredit(clientKey(b))
      creditTotal = Number(c.total) || 0
      const flags = [
        Number(c.owed) > 0 ? `still owes ${formatMoney(Number(c.owed))} from an earlier stay — checked out on credit` : '',
        creditTotal > 0 ? `has ${formatMoney(creditTotal)} advance credit on their account` : '',
      ].filter(Boolean)
      if (flags.length) bot([{ text: `Heads up — ${b.guest_name} ${flags.join(' and ')}.` }])
    } catch { /* A failed lookup doesn't hold the check-in. */ }
    const owing = Math.max(0, Number(b.balance))
    // Fully settled ahead — nothing to collect, the guest just takes the room.
    if (!(owing > 0)) return void act(() => bnb.checkinBooking(b.id).then((r) => r.booking), `${b.guest_name} checked into ${room.name}.`)
    // The client's advance credit files as a prepayment — no till needed.
    const creditChip = creditTotal > 0 ? [{ act: `credit:${b.id}`, label: `Use ${formatMoney(creditTotal)} credit` }] : []
    if (!open) {
      return bot([{
        text: `${b.guest_name} owes ${formatMoney(owing)} on the reservation. The counter till is closed — check them in to pay later?`,
        chips: [...creditChip, { act: `ci:later:${b.id}`, label: 'Check in — pays later' }, { act: 'menu', label: 'Wait' }],
      }])
    }
    setPay({ booking: b, method: '', amount: String(owing), ref: '', step: 'method', checkin: true })
    bot([{
      text: `${b.guest_name} owes ${formatMoney(owing)} on the reservation — how are they settling it?`,
      chips: [...creditChip, ...checkinMethods.map((m) => ({ act: `pm:${m.value}`, label: m.label }))],
    }])
  }

  const onChip = async (msg: Msg, act_: string) => {
    consume(msg.id)
    const [kind, val] = act_.split(/:(.*)/) as [string, string?]
    const label = (msg.chips ?? (msg.actions ? actionChips() : [])).find((c) => c.act === act_)?.label ?? act_
    push({ side: 'out', text: label })

    switch (kind) {
      case 'book':
        return onBook()
      case 'nav':
        return nav(`/branch-receptionist/${val}`)
      case 'checkin': {
        const b = history.find((x) => x.id === Number(val))
        if (b) return startCheckin(b)
        return
      }
      case 'ci': {
        // 'later' through a closed till — the guest settles in stay.
        const [m, id] = (val ?? '').split(':')
        const b = history.find((x) => x.id === Number(id))
        if (b) return void act(
          () => bnb.checkinBooking(b.id, { method: m as PaymentMethod }).then((r) => r.booking),
          `${b.guest_name} checked into ${room.name} — ${formatMoney(Number(b.balance))} still due.`,
        )
        return
      }
      case 'checkout': {
        const b = history.find((x) => x.id === Number(val))
        if (b) return startCheckout(b)
        return
      }
      case 'cos': {
        const [choice, id] = (val ?? '').split(':')
        const b = history.find((x) => x.id === Number(id))
        if (!b) return
        const held = checkoutRelease(b, Date.now())
        if (choice === 'keep') {
          return void act(
            () => bnb.checkoutBooking(b.id, { settle: 'keep' }),
            doneText(b, ` The house holds ${formatMoney(held)} as credit on their account — they redeem it on their next check-in.`),
          )
        }
        // A refund needs the till open — money leaves through a session.
        if (!open) return bot([{ text: 'The counter till is closed — open it before refunding.', chips: [{ act: 'nav:accounts/counter', label: 'Open the counter' }] }])
        return bot([{
          text: `Refunding ${formatMoney(held)} — which channel hands it back?`,
          chips: checkinMethods.filter((m) => m.value !== 'later').map((m) => ({ act: `cor:${m.value}:${b.id}`, label: m.label })),
        }])
      }
      case 'cor': {
        const [m, id] = (val ?? '').split(':')
        const b = history.find((x) => x.id === Number(id))
        if (!b) return
        return void act(
          () => bnb.checkoutBooking(b.id, { settle: 'refund', method: m as PaymentMethod }),
          doneText(b, ` ${formatMoney(checkoutRelease(b, Date.now()))} refunded via ${m}.`),
        )
      }
      case 'cancel': {
        const b = history.find((x) => x.id === Number(val))
        if (!b) return
        setPay(null)
        bot([{
          text: `Cancel ${b.guest_name}'s ${b.kind_label.toLowerCase()} on ${room.name}?`,
          chips: [{ act: `cancelok:${b.id}`, label: 'Yes, cancel it' }, { act: 'menu', label: 'Keep it' }],
        }])
        return
      }
      case 'cancelok': {
        const b = history.find((x) => x.id === Number(val))
        if (b) return void act(() => bnb.cancelBooking(b.id), `${b.guest_name}'s booking on ${room.name} is cancelled.`)
        return
      }
      case 'pay': {
        const b = history.find((x) => x.id === Number(val))
        if (b) return void startPay(b)
        return
      }
      case 'credit': {
        // The client's house-held credit redeems onto the booking, then the
        // flow re-asks for whatever's still due — a reservation files it as
        // prepayment, an in-house stay grows its held balance.
        const b = history.find((x) => x.id === Number(val))
        if (!b) return
        setPay(null)
        setBusy(true)
        try {
          const r = await bnb.redeemCredit(b.id)
          onChanged()
          const spent = formatMoney(Number(r.applied.amount))
          const next = r.booking
          if (next.status === 'reserved') {
            bot([{ text: `${spent} advance credit applied to ${next.guest_name}'s booking.` }])
            return void startCheckin(next)
          }
          const left = Math.max(0, Number(next.balance))
          if (left > 0) {
            bot([{ text: `${spent} advance credit applied — ${formatMoney(left)} still owing.` }])
            return void startPay(next)
          }
          bot([{ text: `${spent} advance credit applied — the bill's settled.` }, { text: 'Anything else?', actions: true }])
        } catch (err) {
          bot([{ text: `Couldn't redeem it — ${parseApiError(err).message}` }, { text: 'Try again?', actions: true }])
        } finally {
          setBusy(false)
        }
        return
      }
      case 'pm': {
        if (!pay) return
        const m = val as PaymentMethod
        // Pay later on a check-in — straight in, the balance stays due.
        if (pay.checkin && m === 'later') return void saveCheckin(pay.booking, 'later', 0, '')
        // The held balance marker settles the bill — no money moves. The desk
        // confirms the deduction — the bill, auto-filled, or a smaller slice.
        if (m === 'balance') {
          const covered = Math.min(Number(pay.amount) || 0, Math.max(0, Number(pay.booking.held)))
          setPay({ ...pay, method: m, amount: String(covered) })
          return bot([{
            text: `How much comes off the held balance — ${formatMoney(covered)} settles the bill?`,
            chips: [{ act: 'pa:bal', label: `Deduct ${formatMoney(covered)}` }, { act: 'pa:x', label: 'Other amount…' }],
          }])
        }
        setPay({ ...pay, method: m, step: needsRef(m) ? 'ref' : 'amount' })
        if (needsRef(m)) return bot([{ text: `Type the ${m === 'mpesa' ? 'M-Pesa' : 'transaction'} reference.` }])
        return bot([{
          text: 'How much are they paying?',
          chips: [{ act: 'pa:full', label: `Full balance · ${formatMoney(pay.amount)}` }, { act: 'pa:x', label: 'Other amount…' }],
        }])
      }
      case 'pa': {
        if (!pay) return
        if (val === 'x') {
          setPay({ ...pay, step: 'amount' })
          return bot([{ text: pay.method === 'balance' ? 'Type the amount to deduct.' : 'Type the amount received.' }])
        }
        if (val === 'bal') return void settleBalance(pay.booking, Number(pay.amount))
        return void (pay.checkin
          ? saveCheckin(pay.booking, pay.method, Number(pay.amount), pay.ref)
          : savePay(pay.booking, pay.method, Number(pay.amount), pay.ref))
      }
      case 'menu':
        setPay(null)
        return bot([{ text: 'No problem.', actions: true }])
    }
  }

  /** Settle the bill from money the booking already holds — an overpayment or
   *  credit just redeemed. The 'balance' marker moves no money, so the till
   *  can stay shut. */
  async function settleBalance(b: Booking, amount?: number) {
    if (busy) return
    setBusy(true)
    try {
      await bnb.payBooking(b.id, { amount: 0, method: 'balance' })
      setPay(null)
      onChanged()
      // The marker settles what the held balance covers — a typed figure caps
      // the reply at that cover; the ledger's own math does the rest.
      const deducted = amount && amount > 0 ? Math.min(amount, Math.max(0, Number(b.held))) : 0
      bot([{
        text: deducted > 0
          ? `${formatMoney(deducted)} comes off the held balance — ${b.guest_name}'s bill settles from it.`
          : `${b.guest_name}'s bill settled from the held balance.`,
      }, { text: 'Anything else?', actions: true }])
    } catch (err) {
      bot([{ text: `Couldn't — ${parseApiError(err).message}` }])
    } finally {
      setBusy(false)
    }
  }

  async function savePay(b: Booking, method: PaymentMethod | '', amount: number, ref: string) {
    if (busy) return
    if (!method || !(amount > 0)) return bot([{ text: 'That payment is incomplete — pick a method and amount.' }])
    setBusy(true)
    try {
      await bnb.payBooking(b.id, { amount, method, reference: ref.trim() })
      setPay(null)
      onChanged()
      bot([{ text: `${formatMoney(amount)} recorded for ${b.guest_name} (${method}).` }, { text: 'Anything else?', actions: true }])
    } catch (err) {
      bot([{ text: `Couldn't save it — ${parseApiError(err).message}` }])
    } finally {
      setBusy(false)
    }
  }

  /** The check-in's collected payment lands in the same call — 'later' writes
   *  a zero marker, money channels record what was received. */
  async function saveCheckin(b: Booking, method: PaymentMethod | '', amount: number, ref: string) {
    if (busy) return
    if (method !== 'later' && (!method || !(amount > 0))) {
      return bot([{ text: 'That payment is incomplete — pick a method and amount.' }])
    }
    setBusy(true)
    try {
      await bnb.checkinBooking(
        b.id,
        method === 'later' ? { method: 'later' } : { amount, method: method as PaymentMethod, reference: ref.trim() },
      )
      setPay(null)
      onChanged()
      bot([
        {
          text: method === 'later'
            ? `${b.guest_name} checked into ${room.name} — ${formatMoney(Number(b.balance))} still due.`
            : `${b.guest_name} checked into ${room.name} — ${formatMoney(amount)} received (${method}).`,
        },
        { text: 'Anything else?', actions: true },
      ])
    } catch (err) {
      bot([{ text: `Couldn't — ${parseApiError(err).message}` }, { text: 'Try again?', actions: true }])
    } finally {
      setBusy(false)
    }
  }

  const onSend = () => {
    const v = text.trim()
    if (!v) return
    setText('')
    push({ side: 'out', text: v })

    if (pay?.step === 'ref') {
      setPay({ ...pay, ref: v, step: 'amount' })
      return bot([{
        text: 'How much are they paying?',
        chips: [{ act: 'pa:full', label: `Full balance · ${formatMoney(pay.amount)}` }, { act: 'pa:x', label: 'Other amount…' }],
      }])
    }
    if (pay?.step === 'amount') {
      const n = Number(v.replace(/[^\d.]/g, ''))
      if (!(n > 0)) return bot([{ text: pay.method === 'balance' ? 'Type the amount to deduct — numbers only.' : 'Type the amount received — numbers only.' }])
      if (pay.method === 'balance') return void settleBalance(pay.booking, n)
      return void (pay.checkin ? saveCheckin(pay.booking, pay.method, n, pay.ref) : savePay(pay.booking, pay.method, n, pay.ref))
    }
    const q = v.toLowerCase()
    if (/check.?in/.test(q) && live?.status === 'reserved') return startCheckin(live)
    if (/check.?out/.test(q) && live?.status === 'occupied') return startCheckout(live)
    if (/book|reserv|new/.test(q)) return onBook()
    bot([{ text: 'Use the buttons on a booking to check in, check out or take payment — or book this room.', actions: true }])
  }

  const bookingCard = (b: Booking) => {
    const tone =
      b.status === 'occupied' ? 'text-sky-600 bg-sky-500/10' :
      b.status === 'reserved' || b.status === 'credit' ? 'text-amber-600 bg-amber-500/10' :
      b.status === 'cancelled' ? 'text-rose-500 bg-rose-500/10' :
      'text-[#54656f] bg-black/5 dark:text-[#8696a0] dark:bg-white/10'
    return (
      <div className="min-w-[min(15.625rem,100%)]">
        <div className="flex items-center justify-between gap-3">
          <span className={`truncate text-[13.5px] font-bold ${wa.text}`}>{b.guest_name}</span>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${tone}`}>{b.kind_label} · {b.status_label}</span>
        </div>
        <p className={`mt-0.5 text-[12px] ${wa.muted}`}>{b.guest_phone || 'No phone'} · {b.guests} guest{b.guests === 1 ? '' : 's'}</p>
        <p className={`mt-1 text-[12.5px] ${wa.text}`}>{fmtDT(b.start)} → {fmtDT(b.end)}</p>
        <div className={`mt-1.5 flex items-center justify-between border-t pt-1.5 text-[12px] ${wa.divider}`}>
          <span className={wa.muted}>Bill {formatMoney(b.bill)}</span>
          <span className={wa.muted}>Paid {formatMoney(b.paid)}</span>
          {checkoutRelease(b, Date.now()) > 0 && <span className={wa.muted}>Held {formatMoney(checkoutRelease(b, Date.now()))}</span>}
          <span className={`font-semibold ${Number(b.balance) > 0 ? 'text-amber-600' : 'text-[#008069] dark:text-[#00a884]'}`}>{formatMoney(b.balance)}</span>
        </div>
        {(b.status === 'reserved' || b.status === 'occupied') && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {b.status === 'reserved' && room.status === 'active' && (
              <button type="button" disabled={busy} onClick={() => onChip({ id: idRef.current, side: 'in', ts: 0 } as Msg, `checkin:${b.id}`)} className="rounded-full border border-[#008069]/60 dark:border-[#00a884]/50 px-3 py-1 text-[12px] font-medium text-[#008069] dark:text-[#00a884] transition hover:bg-[#00a884] hover:text-white disabled:opacity-50">
                Check in
              </button>
            )}
            {b.status === 'reserved' && (
              <button type="button" disabled={busy} onClick={() => onChip({ id: idRef.current, side: 'in', ts: 0 } as Msg, `cancel:${b.id}`)} className="rounded-full border border-rose-400/50 px-3 py-1 text-[12px] font-medium text-rose-500 transition hover:bg-rose-500 hover:text-white disabled:opacity-50">
                Cancel
              </button>
            )}
            {b.status === 'occupied' && (
              <>
                <button type="button" disabled={busy} onClick={() => onChip({ id: idRef.current, side: 'in', ts: 0 } as Msg, `pay:${b.id}`)} className="rounded-full border border-[#008069]/60 dark:border-[#00a884]/50 px-3 py-1 text-[12px] font-medium text-[#008069] dark:text-[#00a884] transition hover:bg-[#00a884] hover:text-white disabled:opacity-50">
                  Record payment
                </button>
                <button type="button" disabled={busy} onClick={() => onChip({ id: idRef.current, side: 'in', ts: 0 } as Msg, `checkout:${b.id}`)} className="rounded-full border border-sky-500/50 px-3 py-1 text-[12px] font-medium text-sky-600 transition hover:bg-sky-500 hover:text-white disabled:opacity-50 dark:text-sky-300">
                  Check out
                </button>
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={`flex h-full min-h-0 flex-col ${wa.chatBg}`}>
      <header className={`flex items-center gap-2 px-2 py-1.5 sm:gap-3 sm:px-4 ${wa.panelSoft}`}>
        {onBack && (
          <button type="button" onClick={onBack} aria-label="Back" className={`grid size-9 place-items-center rounded-full ${wa.muted}`}>
            <ArrowLeft className="size-5" />
          </button>
        )}
        {room.photo ? (
          <img src={room.photo} alt={room.name} className="size-10 shrink-0 rounded-full object-cover" />
        ) : (
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#00a884]/15 text-[#008069] dark:text-[#00a884]">
            <BedDouble className="size-5" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className={`truncate text-[15px] font-medium ${wa.text}`}>{room.name}</p>
          <p className={`truncate text-[12.5px] ${wa.muted}`}>{presence(room, live, next)}</p>
        </div>
        <button type="button" aria-label="Video call" className={`hidden size-9 place-items-center rounded-full sm:grid ${wa.muted}`}><Video className="size-5" /></button>
        <button type="button" aria-label="Call" className={`hidden size-9 place-items-center rounded-full sm:grid ${wa.muted}`}><Phone className="size-[18px]" /></button>
        <div className="relative">
          <button type="button" aria-label="Menu" onClick={() => setMenuOpen((o) => !o)} className={`grid size-9 place-items-center rounded-full ${wa.muted}`}>
            <MoreVertical className="size-5" />
          </button>
          {menuOpen && (
            <>
              <button type="button" aria-label="Close menu" onClick={() => setMenuOpen(false)} className="fixed inset-0 z-10 cursor-default" />
              <div className={`absolute right-0 top-full z-20 mt-1 w-52 overflow-hidden rounded-xl py-1.5 shadow-xl ring-1 ring-black/5 ${wa.panel}`}>
                <button type="button" onClick={() => { setMenuOpen(false); onBook() }} className={`block w-full px-4 py-2.5 text-left text-sm ${wa.text} ${wa.hoverRow}`}>
                  Book {room.name}
                </button>
                <button type="button" onClick={() => { setMenuOpen(false); nav('/branch-receptionist/room-availability') }} className={`block w-full px-4 py-2.5 text-left text-sm ${wa.text} ${wa.hoverRow}`}>
                  Rooms board
                </button>
                <button type="button" onClick={() => { setMenuOpen(false); toggleTheme() }} className={`block w-full px-4 py-2.5 text-left text-sm ${wa.text} ${wa.hoverRow}`}>
                  {theme === 'dark' ? 'Light mode' : 'Dark mode'}
                </button>
              </div>
            </>
          )}
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <Wallpaper />
        <ChatScroll deps={[msgs.length]}>
          <SysChip>{room.name} · {room.type_label} · sleeps {room.capacity}{room.listed_only ? ` · ${formatMoney(room.price)}/night` : live?.status === 'occupied' ? ` · ${formatMoney(Number(live.nightly))}${live.kind === 'day_rest' ? ' day rest' : '/night'}${live.rate != null ? ' agreed' : ''}` : ''}</SysChip>
          <SysChip>This is the room's booking thread — actions land on the branch ledger.</SysChip>
          {earlier.length > 0 && (
            <div className="flex justify-center px-4 pt-3">
              <button
                type="button"
                onClick={() => setOlder((o) => !o)}
                className="rounded-full border border-[#008069]/60 dark:border-[#00a884]/50 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-[#008069] dark:text-[#00a884] shadow-sm transition hover:bg-[#00a884] hover:text-white dark:bg-transparent dark:hover:bg-[#00a884]"
              >
                {older ? 'Hide earlier bookings' : `+${earlier.length} earlier booking${earlier.length === 1 ? '' : 's'}`}
              </button>
            </div>
          )}
          {older &&
            earlier.map((b) => (
              <Bubble key={`old-${b.id}`} side="in" ts={new Date(b.created_at).getTime()} read wide>
                {bookingCard(b)}
              </Bubble>
            ))}
          {msgs.map((m) => (
            <div key={m.id}>
              <Bubble side={m.side} ts={m.ts} read wide={!!m.booking}>
                {m.booking ? bookingCard(m.booking) : m.text}
              </Bubble>
              {(m.chips || m.actions) && (
                <ChipBar chips={m.chips ?? actionChips()} disabled={busy} onPick={(a) => onChip(m, a)} />
              )}
            </div>
          ))}
        </ChatScroll>
      </div>

      <Composer value={text} onChange={setText} onSend={onSend} disabled={busy} />
    </div>
  )
}
