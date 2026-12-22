import { AnimatePresence, motion } from 'framer-motion'
import { Ban, Check, ChevronDown, Gift, NotepadText, Package, PackagePlus, Pencil, Trash2, Wallet, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button, Flash, Input, Pill, Select, Textarea } from '../components/hr/ui'
import { EmailInput } from '../components/hr/EmailInput'
import { NatIdInput } from '../components/hr/NationalityInput'
import { PhoneInput } from '../components/hr/PhoneInput'
import { parseApiError, type Employee } from '../lib/api'
import {
  bnb, CHECKIN_METHODS, clientKey, enabledMethods, methodNeedsRef, PAYMENT_METHODS, useBranchProfile, validMethod, type Booking, type BookingEdit, type BookingPayment,
  type ExpenseMethod, type ExtraPackage, type GuestIdType, type PaymentEditResult, type PaymentMethod, type PaymentVoidResult, type Room,
} from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import { TillPick, backdated, stampInside, suggestTill, useTillPicks } from './CheckinPay'
import type { WorkspaceTheme } from '../lib/workspaces'

const fmtDT = (iso: string) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
/** `datetime-local` value for a Date, in the browser's timezone. */
const localDT = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)

/** The transaction's edit sheet — the same inputs the desk filled at
 *  check-in: guest details, the stay window and room, the money fields,
 *  extra packages, the referral and each payment with per-payment
 *  correction. Only changed fields go to the server, so a room that's since
 *  gone into maintenance doesn't block an unrelated fix. */
export function EditStay({ t, b, rooms, packages, me, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  rooms: Room[]
  /** The branch's sellable packages — the add-a-package picker. */
  packages: ExtraPackage[]
  /** Who's editing — nulling a payment is a manager-only action. */
  me: Employee
  onClose: () => void
  /** `message` flashes on the page — saved edits pass one, payment corrections stay quiet. */
  onDone: (next: Booking, message?: string) => void
}) {
  const [name, setName] = useState(b.guest_name)
  const [phone, setPhone] = useState(b.guest_phone)
  const [email, setEmail] = useState(b.guest_email)
  const [nationality, setNationality] = useState(b.guest_nationality)
  const [idType, setIdType] = useState<GuestIdType | ''>(b.guest_id_type)
  const [idNumber, setIdNumber] = useState(b.guest_id_number)
  const [guests, setGuests] = useState(String(b.guests))
  const [notes, setNotes] = useState(b.guest_notes)
  const [room, setRoom] = useState(b.room == null ? '' : String(b.room))
  const [start, setStart] = useState(localDT(new Date(b.start)))
  const [end, setEnd] = useState(localDT(new Date(b.end)))
  // The stay's length drives the end — days for a stay, hours for a day rest.
  const dayRest = b.kind === 'day_rest'
  const unitMs = dayRest ? 3_600_000 : 86_400_000
  const [span, setSpan] = useState(() =>
    String(Math.max(1, dayRest
      ? Math.round((new Date(b.end).getTime() - new Date(b.start).getTime()) / 3_600_000)
      : Math.ceil((new Date(b.end).getTime() - new Date(b.start).getTime()) / 86_400_000))))
  const [registered, setRegistered] = useState(localDT(new Date(b.created_at)))
  const [actualEnd, setActualEnd] = useState(b.actual_end ? localDT(new Date(b.actual_end)) : '')
  const [rate, setRate] = useState(b.rate == null ? '' : String(Number(b.rate)))
  const [deposit, setDeposit] = useState(String(Number(b.deposit ?? 0)))
  const [taxRef, setTaxRef] = useState(b.tax_reference)
  // The referral as it was captured at check-in — blank fields mean none was.
  const [refName, setRefName] = useState(b.referral?.referrer_name ?? '')
  const [refPhone, setRefPhone] = useState(b.referral?.referrer_phone ?? '')
  const [refCommission, setRefCommission] = useState(b.referral?.commission_override ?? '')
  const [refNote, setRefNote] = useState(b.referral?.note ?? '')
  // The commission payout — on pays the referrer through their channel; a
  // smaller amount leaves the rest owed (a partial payout). Off pays nothing.
  // It pre-checks itself once any matured commission is payable (see payoutDue).
  const [payoutOn, setPayoutOn] = useState(false)
  const [payoutMethod, setPayoutMethod] = useState<ExpenseMethod>(b.referral?.payout_method ?? 'cash')
  const [payoutAmount, setPayoutAmount] = useState('')
  // Selling another package — mirrors the check-in's package picks.
  const [pkgId, setPkgId] = useState('')
  const [pkgQty, setPkgQty] = useState('1')
  const [pkgGuest, setPkgGuest] = useState('0')
  const [pkgMethod, setPkgMethod] = useState<PaymentMethod | ''>('')
  const [pkgRef, setPkgRef] = useState('')
  const [pkgBusy, setPkgBusy] = useState(0)
  // A payment missed at check-in — a top-up on a live or credit booking.
  // Its time defaults to the arrival: check-in money lands when the guest walks in.
  const [payOpen, setPayOpen] = useState(false)
  const [payAmount, setPayAmount] = useState('')
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash')
  const [payRef, setPayRef] = useState('')
  const [payNote, setPayNote] = useState('')
  const [payAt, setPayAt] = useState('')
  const [payTill, setPayTill] = useState<string | undefined>(undefined)
  /** Spend the client's house-held advance credit on the bill — the vouchers
   *  redeem onto it first, then the held balance settles what's covered. */
  const [useCredit, setUseCredit] = useState(true)
  const [payBusy, setPayBusy] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  /** Which part of the sheet is showing — the stay's details, the guest's
   *  profile, or the packages / referral / payments captured with it. */
  const [tab, setTab] = useState<'stay' | 'profile' | 'extras'>('stay')
  /** The audit stamps fold away until needed — they rarely change. A
   *  recorded check-out opens them, since there's a stamp to review. */
  const [stampsOpen, setStampsOpen] = useState(!!b.actual_end)
  /** The payment open in the correction sheet. */
  const [fixing, setFixing] = useState<BookingPayment | null>(null)
  /** The payment open in the null confirmation — managers only. */
  const [voiding, setVoiding] = useState<BookingPayment | null>(null)
  /** The payment the room card's note line is read from — the latest with a
   *  desk note, else the latest correctable one so a note can be attached
   *  where none was captured at check-in. Nulled rows are skipped — they're
   *  not money anymore. */
  const notePay = useMemo(() => {
    const pays = [...(b.payments ?? [])].reverse().filter((p) => !p.voided_at)
    return pays.find((p) => p.note?.trim()) ?? pays.find((p) => p.method !== 'later' && p.method !== 'voucher' && p.method !== 'balance')
  }, [b.payments])
  /** Nulling a payment is the branch manager's call (and the company roles'). */
  const canVoid = me.role === 'branch_manager' || me.role === 'admin' || me.role === 'it_support'

  /** Money channels the branch accepts — a method switched off in branch
   *  settings drops out of the pickers below and can't be submitted. */
  const profile = useBranchProfile().data
  const payMethods = useMemo(() => enabledMethods(profile, PAYMENT_METHODS), [profile])
  const checkinMethods = useMemo(() => enabledMethods(profile, CHECKIN_METHODS), [profile])

  /** The client's outstanding house-held credit — offered to settle the bill.
   *  Only worth a lookup while the booking can still take a payment. */
  const creditQ = useApi(
    () => (b.status === 'reserved' || b.status === 'occupied' || b.status === 'credit')
      ? bnb.clientCredit(clientKey(b))
      : Promise.resolve(null),
    [b.id, b.status],
  )
  const creditTotal = Number(creditQ.data?.total ?? 0)
  /** Money already held on the booking — an overpayment that settles the
   *  bill first, with the client's credit joining it when opted in. */
  const payHeld = Math.max(0, Number(b.held))
  const spendable = payHeld + (useCredit ? creditTotal : 0)
  /** 'later' and 'balance' are marker rows — no amount, no till, no paid-at. */
  const payMarker = payMethod === 'later' || payMethod === 'balance'
  // The held balance settles the bill without collecting — offered once
  // there's anything held to spend.
  const payChoices = useMemo(
    () => (spendable > 0 ? [...checkinMethods, { value: 'balance' as PaymentMethod, label: `Held balance (${formatMoney(spendable)})` }] : checkinMethods),
    [checkinMethods, spendable],
  )

  // A payment missed at check-in is backdated — the session running at the
  // paid time takes the record by default; the till open now stays pickable
  // for money that genuinely sat in today's drawer.
  const payTillPicks = useTillPicks(payOpen && !payMarker ? payAt : null)
  const payTillNeeded = payOpen && !payMarker && backdated(payTillPicks.open, payAt)
  const payTillSug = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!payTillNeeded) {
      payTillSug.current = undefined
      if (payTill !== undefined) setPayTill(undefined)
      return
    }
    const suggested = suggestTill(payTillPicks.open, payTillPicks.sessions, payAt)
    // Keep the desk's own pick — only re-suggest while the field still holds
    // our last suggestion (or hasn't been touched yet).
    if (payTill === undefined || payTill === payTillSug.current) {
      payTillSug.current = suggested
      if (payTill !== suggested) setPayTill(suggested)
    } else {
      payTillSug.current = suggested
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payTillNeeded, payAt, payTill, payTillPicks.open?.id, payTillPicks.sessions])

  const referral = b.referral
  /** A redeemed voucher is handed over — the referrer's details are locked. */
  const refLocked = !!referral?.redeemed_at
  /** Packages sell on live bookings; payments also settle a checked-out balance. */
  const live = b.status === 'reserved' || b.status === 'occupied'
  const payable = live || b.status === 'credit'
  /** Party positions — 0 is the main guest, n is companions[n-1]. */
  const party = [b.guest_name, ...(b.companions ?? []).map((c) => c.name)]

  /** Edits to an existing referral go through its own endpoint — the
   *  redeemed-voucher lock and the phone checks live there. */
  const refPayload = useMemo(() => {
    if (!referral || refLocked) return null
    const p: { referrer_name?: string; referrer_phone?: string; commission_override?: number | null; note?: string } = {}
    if (refName.trim() !== referral.referrer_name) p.referrer_name = refName.trim()
    if (refPhone.trim() !== referral.referrer_phone) p.referrer_phone = refPhone.trim()
    const co = refCommission.trim() === '' ? null : Number(refCommission)
    if (co !== (referral.commission_override == null ? null : Number(referral.commission_override))) p.commission_override = co
    if (refNote.trim() !== referral.note) p.note = refNote.trim()
    return Object.keys(p).length ? p : null
  }, [referral, refLocked, refName, refPhone, refCommission, refNote])

  /** Only fields the user actually changed — a partial PATCH leaves the rest alone. */
  const payload = useMemo(() => {
    const p: BookingEdit = {}
    if (name.trim() !== b.guest_name) p.guest_name = name.trim()
    if (phone.trim() !== b.guest_phone) p.guest_phone = phone.trim()
    if (email.trim() !== b.guest_email) p.guest_email = email.trim()
    if (nationality.trim() !== b.guest_nationality) p.guest_nationality = nationality.trim()
    if (idType !== b.guest_id_type) p.guest_id_type = idType
    if (idNumber.trim() !== b.guest_id_number) p.guest_id_number = idNumber.trim()
    if (notes.trim() !== b.guest_notes) p.guest_notes = notes.trim()
    if (Number(guests) !== b.guests) p.guests = Number(guests)
    const roomId = room === '' ? null : Number(room)
    if (roomId !== b.room) p.room = roomId
    if (start && new Date(start).getTime() !== new Date(b.start).getTime()) p.start = new Date(start).toISOString()
    if (end && new Date(end).getTime() !== new Date(b.end).getTime()) p.end = new Date(end).toISOString()
    if (registered && new Date(registered).getTime() !== new Date(b.created_at).getTime()) p.created_at = new Date(registered).toISOString()
    const actualEndIso = actualEnd ? new Date(actualEnd).toISOString() : null
    if (actualEndIso !== (b.actual_end ? new Date(b.actual_end).toISOString() : null)) p.actual_end = actualEndIso
    const rateN = rate.trim() === '' ? null : Number(rate)
    if (rateN !== (b.rate == null ? null : Number(b.rate))) p.rate = rateN
    if (Number(deposit) !== Number(b.deposit ?? 0)) p.deposit = Number(deposit)
    if (taxRef.trim() !== b.tax_reference) p.tax_reference = taxRef.trim()
    // A referral missed at check-in rides the same PATCH — the server upserts
    // it. Edits to an existing one go through updateReferral instead.
    if (!referral && (refName.trim() || refPhone.trim())) {
      p.referrer_name = refName.trim()
      p.referrer_phone = refPhone.trim()
      p.referrer_commission = refCommission.trim() === '' ? null : Number(refCommission)
      p.referrer_note = refNote.trim()
    }
    return p
  }, [b, referral, name, phone, email, nationality, idType, idNumber, notes, guests, room, start, end, registered, actualEnd, rate, deposit, taxRef, refName, refPhone, refCommission, refNote])

  const spanN = Math.max(1, parseInt(span, 10) || 1)
  /** The end is derived — editing the start keeps the stay's length, editing
   *  the length slides the end. */
  const onStart = (v: string) => {
    setStart(v)
    if (v) setEnd(localDT(new Date(new Date(v).getTime() + spanN * unitMs)))
  }
  const onSpan = (v: string) => {
    setSpan(v)
    const n = parseInt(v, 10)
    if (start && n > 0) setEnd(localDT(new Date(new Date(start).getTime() + n * unitMs)))
  }

  /** Matured commission still owed to the referrer — payable through their channel. */
  const payout = referral && !referral.redeemed_at && referral.maturity !== 'void'
    ? Math.max(0, Number(referral.matured) - Number(referral.paid_out))
    : 0
  /** Where the voucher's payout stands — nothing handed over yet, part of the
   *  matured commission settled, or all of it already paid to the referrer. */
  const payoutState: 'not_paid' | 'partial' | 'paid' =
    Number(referral?.paid_out ?? 0) <= 0 ? 'not_paid' : payout > 0 ? 'partial' : 'paid'
  /** The channel a payout leaves through — falls back to the first enabled
   *  one when the referral's stored channel has since been switched off. */
  const payoutChan = validMethod(payMethods, payoutMethod) as ExpenseMethod
  /** What the toggle hands over — a blank amount pays the whole outstanding. */
  const payoutNow = payoutOn ? (payoutAmount.trim() === '' ? payout : Number(payoutAmount) || 0) : 0
  const payoutBad = payoutOn && (payoutNow <= 0 || payoutNow > payout)
  /** A payout queued for save — counts toward the form's "has changes" test. */
  const payoutChange = payoutOn && !payoutBad && payoutNow > 0
  /** Commission matured but not yet handed over pre-checks the payout — every
   *  billed day the client covers in full earns its share, so saving hands it
   *  over unless the desk opts out. Fires when the condition turns true, so a
   *  payment recorded inside this sheet that covers another day checks it too
   *  — but once true it leaves the desk's own untick alone. */
  const payoutDue = !!referral && !refLocked && referral.maturity !== 'void' && payout > 0
  useEffect(() => {
    if (payoutDue) setPayoutOn(true)
  }, [payoutDue])

  const endOk = !!start && !!end && new Date(end) > new Date(start)
  const guestsOk = Number(guests) >= 1 && Number(guests) <= 30
  /** A referral needs at least a name or a phone — a nameless one is no capture. */
  const refOk = !referral ? true : !!(refName.trim() || refPhone.trim())
  const ok = name.trim().length > 0 && endOk && guestsOk && refOk && !payoutBad
    && (Object.keys(payload).length > 0 || !!refPayload || payoutChange)

  /** Rooms the guest can move to — active ones plus the room it already holds. */
  const roomPicks = rooms.filter((r) => r.status === 'active' || r.id === b.room)
  const listed = rooms.find((r) => r.id === (room === '' ? b.room : Number(room)))
  /** 'Listed prices only' ignores agreed rates — the field stays read-only. */
  const listedOnly = profile?.listed_prices_only ?? b.listed_only

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!ok || busy) return
    setBusy(true)
    setErr('')
    try {
      let next = b
      if (Object.keys(payload).length) next = await bnb.updateBooking(b.id, payload)
      if (referral && refPayload) {
        const ref = await bnb.updateReferral(referral.id, refPayload)
        next = { ...next, referral: ref }
      }
      if (referral && payoutChange) {
        try {
          const ref = await bnb.payReferral(referral.id, { amount: payoutNow, method: payoutChan })
          next = { ...next, referral: ref }
        } catch (e2) {
          // The edits above already saved — refresh the booking quietly and
          // leave the sheet open on the payout's error.
          onDone(next)
          const p = parseApiError(e2)
          setErr([p.message, ...Object.values(p.fields)].join(' '))
          setBusy(false)
          return
        }
      }
      onDone(next, `${next.guest_name}'s transaction was updated.`)
      onClose()
    } catch (e2) {
      const p = parseApiError(e2)
      setErr([p.message, ...Object.values(p.fields)].join(' '))
      setBusy(false)
    }
  }

  /** Immediate actions — package sales/removals and new payments are their
   *  own money flows, like the payment corrections. They swap the booking in
   *  place and leave the sheet open. */
  const act = async (work: () => Promise<Booking>, busyKey: number | 'pay') => {
    if (busy || payBusy || pkgBusy) return
    setErr('')
    if (busyKey === 'pay') setPayBusy(true)
    else setPkgBusy(busyKey)
    try {
      onDone(await work())
    } catch (e2) {
      const p = parseApiError(e2)
      setErr([p.message, ...Object.values(p.fields)].join(' '))
    } finally {
      setPayBusy(false)
      setPkgBusy(0)
    }
  }

  const sellPackage = () =>
    act(async () => {
      const r = await bnb.addPackage(b.id, {
        package: Number(pkgId), guest: Number(pkgGuest), quantity: Number(pkgQty) || 1,
        method: (validMethod(payMethods, pkgMethod) || undefined) as PaymentMethod | undefined, reference: pkgRef.trim() || undefined,
      })
      setPkgId(''); setPkgQty('1'); setPkgMethod(''); setPkgRef('')
      return r.booking
    }, -1)

  const recordPayment = () =>
    act(async () => {
      const reset = () => {
        setPayOpen(false); setPayAmount(''); setPayRef(''); setPayNote(''); setPayAt(''); setPayTill(undefined)
      }
      if (payMethod === 'balance') {
        // The typed figure is the deduction — the slice of the bill the held
        // balance covers. Credit opted in redeems just that slice; a smaller
        // figure stands on the voucher row alone and leaves the rest owing.
        const dueN = Math.max(0, Number(b.balance))
        const deduct = Math.min(Number(payAmount) || Math.min(dueN, spendable), spendable)
        if (useCredit && creditTotal > 0 && dueN > 0) {
          const r = await bnb.redeemCredit(b.id, { amount: Math.min(deduct, creditTotal) })
          if (deduct < dueN || Number(r.booking.held) <= 0) {
            reset()
            return r.booking
          }
        }
        const r = await bnb.payBooking(b.id, {
          amount: 0, method: 'balance',
          reference: payRef.trim() || undefined,
          note: payNote.trim() || undefined,
        })
        reset()
        return r.booking
      }
      // Credit the desk opted in lands first — its voucher row grows the
      // held balance the marker (or a smaller money leg) settles with.
      if (useCredit && creditTotal > 0) await bnb.redeemCredit(b.id)
      const r = await bnb.payBooking(b.id, {
        amount: payMarker ? 0 : Number(payAmount) || 0,
        method: validMethod(payChoices, payMethod) as PaymentMethod,
        reference: payRef.trim() || undefined,
        note: payNote.trim() || undefined,
        paid_at: !payMarker && payAt ? new Date(payAt).toISOString() : undefined,
        till: payMarker ? undefined : (payTill ? Number(payTill) : undefined),
      })
      reset()
      return r.booking
    }, 'pay')

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.form
        onSubmit={submit}
        role="dialog" aria-modal="true" aria-label={`Edit transaction #${b.id}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Pencil className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Edit transaction</h3>
              <p className={`text-xs ${t.muted}`}>#{b.id} · {b.kind_label} · {b.status_label}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex flex-wrap gap-1.5 border-b border-slate-900/10 px-5 py-3 dark:border-white/10">
          {([['stay', 'Stay & billing'], ['profile', 'Guest profile'], ['extras', 'Packages & payments']] as const).map(([v, label]) => (
            <button key={v} type="button" onClick={() => setTab(v)} className={`px-3 py-1.5 text-xs transition ${t.radius} ${tab === v ? t.navActive : t.chip}`}>
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {tab === 'profile' ? (
          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Guest</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input t={t} label="Full name" required value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
              <PhoneInput t={t} label="Phone" value={phone} onChange={setPhone} />
              <EmailInput t={t} label="Email" value={email} onChange={setEmail} />
              <Input t={t} label="Party size" type="number" min={1} max={30} required value={guests} onChange={(e) => setGuests(e.target.value)} />
            </div>
            <div className="mt-3">
              <NatIdInput
                t={t}
                nationality={nationality} onNationality={setNationality}
                idType={idType} onIdType={setIdType}
                idNumber={idNumber} onIdNumber={setIdNumber}
              />
            </div>
            <div className="mt-3">
              <Textarea
                t={t} label="Notes (optional)"
                value={notes} onChange={(e) => setNotes(e.target.value)}
                placeholder="Desk notes on this transaction" maxLength={500}
              />
            </div>
          </section>
          ) : tab === 'stay' ? (
          <>
          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Stay</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Select t={t} label="Room" value={room} onChange={(e) => setRoom(e.target.value)}>
                {b.kind === 'reservation' && <option value="">Not allocated</option>}
                {roomPicks.map((r) => (
                  <option key={r.id} value={r.id}>{r.name} · {r.type_label}</option>
                ))}
              </Select>
              <Input t={t} label="Starts" type="datetime-local" required value={start} onChange={(e) => onStart(e.target.value)} error={!endOk ? '' : undefined} />
              <Input
                t={t} label={dayRest ? 'Hours' : 'Days'} type="number" min={1} max={dayRest ? 48 : 365} required
                value={span} onChange={(e) => onSpan(e.target.value)}
                error={!endOk ? 'Check-out must be after the start.' : undefined}
              />
            </div>
            {start && end && (
              <p className={`mt-2 text-[11px] ${t.muted}`}>
                {dayRest ? 'Room frees at' : 'Checks out'}{' '}
                <b className="text-slate-700 dark:text-slate-200">
                  {new Date(end).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </b>
              </p>
            )}
            <button
              type="button" onClick={() => setStampsOpen((o) => !o)} aria-expanded={stampsOpen}
              className={`mt-3 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold ${t.radius} ${t.chip} ${t.cardHover}`}
            >
              <ChevronDown className={`size-3.5 transition-transform ${stampsOpen ? 'rotate-180' : ''}`} /> Entry & check-out stamps
            </button>
            {stampsOpen && (
              <>
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input t={t} label="Registered" type="datetime-local" required value={registered} onChange={(e) => setRegistered(e.target.value)} />
                  <Input t={t} label="Checked out" type="datetime-local" value={actualEnd} onChange={(e) => setActualEnd(e.target.value)} />
                </div>
                <p className={`mt-2 text-[11px] ${t.muted}`}>
                  Registered is when the booking was entered — backdate a late entry. A blank Checked out clears a recorded check-out stamp.
                </p>
              </>
            )}
          </section>

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Billing</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Input
                t={t} label="Agreed rate" type="number" min={0} step="0.01"
                value={rate} onChange={(e) => setRate(e.target.value)}
                placeholder={listed ? `Listed ${formatMoney(listed.price)}` : 'Room price'}
                disabled={listedOnly}
              />
              <Input t={t} label="Deposit held" type="number" min={0} step="0.01" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
              <Input t={t} label="Tax reference" value={taxRef} onChange={(e) => setTaxRef(e.target.value)} placeholder="Invoice / KRA ref" autoComplete="off" />
            </div>
            <p className={`mt-2 text-[11px] ${t.muted}`}>
              {listedOnly
                ? "This branch bills listed prices only — the agreed rate is ignored."
                : "A blank rate bills the room's listed price."}{' '}
              Raising the deposit counts as new money — the till must be open.
            </p>
            {notePay && (
              <div className={`mt-2.5 flex items-center gap-x-3 gap-y-1 px-3 py-2 text-xs ${t.radius} ${t.chip}`}>
                <NotepadText className="size-3.5 shrink-0 text-sky-600 dark:text-sky-300" />
                <span className={`shrink-0 ${t.muted}`}>Payment note</span>
                <span className={`min-w-0 flex-1 truncate font-medium ${notePay.note?.trim() ? '' : t.muted}`}>
                  {notePay.note?.trim() || 'None captured'}
                </span>
                {notePay.method !== 'later' && notePay.method !== 'voucher' && (
                  <button
                    type="button" onClick={() => setFixing(notePay)}
                    title={`Correct payment ${notePay.receipt_number}`} aria-label="Correct the payment's note"
                    className={`inline-grid size-7 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                )}
              </div>
            )}
          </section>
          </>
          ) : (
          <>
          <section>
            <legend className={`mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>
              <Package className="size-3.5" /> Extra packages{(b.packages ?? []).length > 0 && <span className="ml-1 normal-case">({b.packages.length})</span>}
            </legend>
            {!(b.packages ?? []).length ? (
              <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>No extra packages were picked at check-in.</p>
            ) : (
              <ul className="space-y-1.5">
                {b.packages.map((x) => (
                  <li key={x.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs ${t.radius} ${t.chip}`}>
                    <span className="font-semibold">{x.name}</span>
                    <span className={t.muted}>{x.payer}</span>
                    <span className="font-semibold tabular-nums">{formatMoney(x.amount)}</span>
                    {b.status !== 'cancelled' && (
                      <button
                        type="button" disabled={pkgBusy === x.id}
                        onClick={() => void act(() => bnb.removePackage(b.id, x.id).then((r) => r.booking), x.id)}
                        title="Take this package off the bill" aria-label={`Remove ${x.name}`}
                        className={`ml-auto inline-grid size-7 place-items-center disabled:opacity-50 ${t.radius} ${t.iconButton}`}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {live && packages.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-end gap-2">
                <div className="w-40">
                  <Select t={t} label="Package" value={pkgId} onChange={(e) => setPkgId(e.target.value)}>
                    <option value="">Pick one…</option>
                    {packages.map((x) => <option key={x.id} value={x.id}>{x.name} · {formatMoney(x.amount)}</option>)}
                  </Select>
                </div>
                <div className="w-20">
                  <Input t={t} label="Qty" type="number" min={1} max={50} value={pkgQty} onChange={(e) => setPkgQty(e.target.value)} />
                </div>
                {party.length > 1 && (
                  <div className="w-40">
                    <Select t={t} label="For" value={pkgGuest} onChange={(e) => setPkgGuest(e.target.value)}>
                      {party.map((p, i) => <option key={i} value={i}>{p || `Guest ${i + 1}`}</option>)}
                    </Select>
                  </div>
                )}
                <div className="w-36">
                  <Select t={t} label="Collect via" value={validMethod(payMethods, pkgMethod)} onChange={(e) => setPkgMethod(e.target.value as PaymentMethod | '')}>
                    <option value="">On the bill</option>
                    {payMethods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </Select>
                </div>
                {pkgMethod && (
                  <div className="w-40">
                    <Input t={t} label="Reference" value={pkgRef} onChange={(e) => setPkgRef(e.target.value)} placeholder="Optional" autoComplete="off" />
                  </div>
                )}
                <Button t={t} variant="ghost" busy={pkgBusy === -1} disabled={!pkgId || !(Number(pkgQty) > 0)} onClick={() => void sellPackage()}>
                  <PackagePlus className="size-3.5" /> Sell
                </Button>
              </div>
            )}
          </section>

          <section>
            <legend className={`mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>
              <Gift className="size-3.5" /> Referral
            </legend>
            {referral && (
              <div className={`mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs ${t.radius} ${t.chip}`}>
                <span className="font-mono font-semibold">{referral.voucher_code}</span>
                <Pill tone={referral.maturity === 'matured' ? 'green' : referral.maturity === 'void' ? 'red' : 'amber'}>{referral.maturity_label}</Pill>
                <span className={t.muted}>voucher {formatMoney(referral.commission)} · matured {formatMoney(referral.matured)} · paid out {formatMoney(referral.paid_out)}</span>
                {referral.maturity !== 'void' && (
                  <Pill tone={payoutState === 'paid' ? 'green' : payoutState === 'partial' ? 'amber' : 'slate'}>
                    {payoutState === 'paid' ? 'Paid' : payoutState === 'partial' ? 'Partially paid' : 'Not paid'}
                  </Pill>
                )}
              </div>
            )}
            {referral && referral.maturity !== 'void' && (
              <div className={`mb-2.5 px-3 py-2.5 ${t.radius} ${t.chip}`}>
                <label className="flex items-center gap-2.5 text-xs font-semibold">
                  <input
                    type="checkbox" checked={payoutOn || payoutState === 'paid'} disabled={payout === 0 || refLocked}
                    onChange={(e) => setPayoutOn(e.target.checked)}
                    className="size-4 shrink-0 accent-sky-600"
                  />
                  Commission paid to {referral.referrer_name || 'the referrer'}
                </label>
                {payoutOn && payout > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-end gap-2">
                    <div className="w-36">
                      <Select t={t} label="Method" value={payoutChan} onChange={(e) => setPayoutMethod(e.target.value as ExpenseMethod)}>
                        {payMethods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                      </Select>
                    </div>
                    <div className="w-36">
                      <Input
                        t={t} label="Pay out now" type="number" min={0} max={payout} step="0.01"
                        value={payoutAmount} onChange={(e) => setPayoutAmount(e.target.value)}
                        placeholder={payout.toFixed(2)}
                        error={payoutBad ? `Up to ${formatMoney(payout)} is payable.` : undefined}
                      />
                    </div>
                  </div>
                )}
                <p className={`mt-2 text-[11px] ${t.muted}`}>
                  {refLocked
                    ? 'The voucher was already redeemed — payouts are locked.'
                    : payout === 0
                      ? Number(referral.paid_out) > 0
                        ? 'The commission was already paid out in full — payouts can’t be reversed.'
                        : Number(referral.commission) <= 0
                          ? 'This voucher carries no commission.'
                          : 'Nothing has matured yet — a day’s commission matures once the client covers that day’s rate in full.'
                      : !payoutOn
                        ? referral.auto_payout
                          ? 'Left unpaid — the commission settles automatically as the client’s money covers each day.'
                          : 'Left unpaid — the commission stays owed on the voucher.'
                        : payoutNow >= payout
                          ? `Pays the full ${formatMoney(payout)} through ${payoutChan} — the till must be open.`
                          : `Pays ${formatMoney(payoutNow)} now — the other ${formatMoney(payout - payoutNow)} stays owed.`}
                </p>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                t={t} label="Referrer's name" value={refName} onChange={(e) => setRefName(e.target.value)}
                placeholder={referral ? '' : 'Who sent them'} autoComplete="off" disabled={refLocked}
                error={referral && !refOk ? 'A referral needs a name or a phone.' : undefined}
              />
              <PhoneInput t={t} label="Referrer's phone" value={refPhone} onChange={setRefPhone} disabled={refLocked} />
              <Input
                t={t} label="Commission per day" type="number" min={0} step="0.01"
                value={refCommission} onChange={(e) => setRefCommission(e.target.value)}
                placeholder={referral ? `Auto · ${formatMoney(referral.commission_per_day)}` : 'Blank prices it off the room'} disabled={refLocked}
              />
              <Input
                t={t} label="Referral note" value={refNote} onChange={(e) => setRefNote(e.target.value)}
                placeholder="Optional" autoComplete="off" maxLength={200} disabled={refLocked}
              />
            </div>
            <p className={`mt-2 text-[11px] ${t.muted}`}>
              {refLocked
                ? 'The voucher was already redeemed — the referrer’s details are locked.'
                : referral
                  ? 'A blank commission pays the room\'s per-day rate for every billed day covered in full.'
                  : 'Fill a name or phone to attach a referral — it saves with the booking.'}
            </p>
          </section>

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>
              Payments{(b.payments ?? []).length > 0 && <span className="ml-1.5 normal-case">({b.payments.length})</span>}
            </legend>
            {!(b.payments ?? []).length ? (
              <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>No payments recorded on this transaction.</p>
            ) : (
              <ul className="space-y-1.5">
                {b.payments.map((p) => (
                  <li key={p.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs ${t.radius} ${t.chip} ${p.voided_at ? 'opacity-60' : ''}`}>
                    <span className="font-mono font-semibold">{p.receipt_number || '—'}</span>
                    <Pill tone={Number(p.amount) < 0 ? 'red' : 'green'}>{p.method_label}</Pill>
                    <span className={`font-semibold tabular-nums ${p.voided_at ? 'line-through' : ''}`}>{formatMoney(p.amount)}</span>
                    <span className={t.muted}>{p.payer} · {fmtDT(p.paid_at ?? p.created_at)}</span>
                    {p.extended_nights > 0 && <Pill tone="blue">+{p.extended_nights} {p.extended_nights === 1 ? 'night' : 'nights'}</Pill>}
                    {p.voided_at ? (
                      <>
                        <Pill tone="red">Nulled</Pill>
                        <span className={`truncate ${t.muted}`}>
                          {p.voided_by_name ? `${p.voided_by_name} · ` : ''}{p.void_reason}
                        </span>
                      </>
                    ) : (p.reference || p.note) && <span className={`truncate ${t.muted}`}>{[p.reference, p.note].filter(Boolean).join(' · ')}</span>}
                    {!p.voided_at && p.method !== 'later' && p.method !== 'voucher' && (
                      <button
                        type="button" onClick={() => setFixing(p)}
                        title="Correct payment" aria-label={`Correct payment ${p.receipt_number}`}
                        className={`ml-auto inline-grid size-7 place-items-center ${t.radius} ${t.iconButton}`}
                      >
                        <Pencil className="size-3.5" />
                      </button>
                    )}
                    {!p.voided_at && p.method !== 'voucher' && canVoid && (
                      <button
                        type="button" onClick={() => setVoiding(p)}
                        title="Null this payment — it stops counting as money" aria-label={`Null payment ${p.receipt_number}`}
                        className={`${p.method === 'later' ? 'ml-auto' : ''} inline-grid size-7 place-items-center text-rose-500 ${t.radius} ${t.iconButton}`}
                      >
                        <Ban className="size-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {payable && (
              payOpen ? (
                <div className="mt-2.5">
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="w-32">
                      <Input t={t} label={payMethod === 'balance' ? 'Deduct' : 'Amount'} type="number" min={0} step="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} disabled={payMethod === 'later'} />
                    </div>
                    <div className="w-36">
                      <Select t={t} label="Method" value={validMethod(payChoices, payMethod)} onChange={(e) => {
                        const m = e.target.value as PaymentMethod
                        setPayMethod(m)
                        // "Held balance" auto-fills the bill it settles — the
                        // desk edits the deduction down from there.
                        if (m === 'balance') setPayAmount(String(Math.min(Math.max(0, Number(b.balance)), spendable)))
                        else if (m === 'later') setPayAmount('')
                      }}>
                        {payChoices.filter((m) => m.value !== 'voucher').map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                      </Select>
                    </div>
                    <div className="w-40">
                      <Input t={t} label="Reference" value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Optional" autoComplete="off" />
                    </div>
                    <div className="w-44">
                      <Input t={t} label="Note" value={payNote} onChange={(e) => setPayNote(e.target.value)} placeholder="Optional" autoComplete="off" maxLength={200} />
                    </div>
                    <div className="w-48">
                      <Input t={t} label="Paid at" type="datetime-local" value={payAt} onChange={(e) => setPayAt(e.target.value)} disabled={payMarker} />
                      <p className={`mt-1 text-[11px] ${t.muted}`}>Matches the arrival — a blank stamps it now.</p>
                    </div>
                    {payTillNeeded && (
                      <div className="w-56">
                        <TillPick
                          t={t} open={payTillPicks.open} sessions={payTillPicks.sessions}
                          value={payTill ?? ''} onChange={setPayTill} required={!payTillPicks.open}
                          dayIso={payAt}
                        />
                      </div>
                    )}
                    <Button t={t} variant="ghost" busy={payBusy} disabled={!(payMethod === 'later' || (payMethod === 'balance' ? Number(payAmount) >= 0 && Number(payAmount) <= spendable : Number(payAmount) > 0))} onClick={() => void recordPayment()}>
                      Record
                    </Button>
                    <Button t={t} variant="ghost" onClick={() => setPayOpen(false)} disabled={payBusy}>Cancel</Button>
                  </div>
                  {creditTotal > 0 && (
                    <label className={`mt-2 flex w-fit cursor-pointer items-center gap-2 px-3 py-2 text-xs ${t.radius} ${t.chip}`}>
                      <input type="checkbox" checked={useCredit} onChange={(e) => setUseCredit(e.target.checked)} className="size-3.5 accent-[#008069]" />
                      <span>
                        Apply {b.guest_name.split(' ')[0]}'s <b className="text-emerald-600 dark:text-emerald-400">{formatMoney(creditTotal)}</b> advance credit —
                        it settles onto this bill as a voucher payment, no money moves.
                      </span>
                    </label>
                  )}
                </div>
              ) : (
                <button
                  type="button" onClick={() => { setPayAt(start); setPayOpen(true) }}
                  className={`mt-2.5 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold ${t.radius} ${t.chip} ${t.cardHover}`}
                >
                  <Wallet className="size-3.5" /> Record a payment missed at check-in
                </button>
              )
            )}
          </section>
          </>
          )}

          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Close</Button>
          <Button t={t} type="submit" busy={busy} disabled={!ok}>
            <Pencil className="size-3.5" /> Save changes
          </Button>
        </footer>
      </motion.form>

      <AnimatePresence>
        {fixing && (
          <EditPayment
            t={t} b={b} p={fixing}
            onClose={() => setFixing(null)}
            onDone={(next) => {
              setFixing(null)
              onDone(next)
            }}
          />
        )}
        {voiding && (
          <VoidPayment
            t={t} b={b} p={voiding}
            onClose={() => setVoiding(null)}
            onDone={(next) => {
              setVoiding(null)
              onDone(next)
            }}
          />
        )}
      </AnimatePresence>
    </motion.div>
  )
}

export function EditPayment({ t, b, p, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  p: BookingPayment
  onClose: () => void
  onDone: (next: Booking, applied: PaymentEditResult['applied']) => void
}) {
  const [amount, setAmount] = useState(String(Number(p.amount)))
  const [method, setMethod] = useState<PaymentMethod>(p.method)
  /** Correction targets — the branch's enabled channels plus the payment's
   *  own method, which stays editable even after it's been switched off. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => {
    const ms = enabledMethods(profile, PAYMENT_METHODS)
    return ms.some((m) => m.value === p.method) ? ms : [{ value: p.method, label: p.method_label }, ...ms]
  }, [profile, p.method, p.method_label])
  const [ref, setRef] = useState(p.reference)
  const [note, setNote] = useState(p.note)
  const [paidAt, setPaidAt] = useState(localDT(new Date(p.paid_at ?? p.created_at)))
  /** The record stamp is display-only here, so it keeps its full precision —
   *  a stamp clamped to a session's open tick must still land inside the
   *  window (a datetime-local truncation could drop it just before it). */
  const [recordedAt, setRecordedAt] = useState(p.created_at)
  /** Re-filing the payment into another receptionist's till — a pick moves the
   *  recorded stamp into that session's window (the read-only Recorded at
   *  line shows exactly what gets sent — only Time paid is edited by hand). */
  const [moveTill, setMoveTill] = useState('')
  const tillPicks = useTillPicks(paidAt)
  /** Sessions running on the paid-at day — the only till windows a backdated
   *  payment can honestly file into. A session the desk already picked stays
   *  listed even if Time paid is then edited to another day. */
  const tillOptions = useMemo(() => {
    const all = [...(tillPicks.open ? [tillPicks.open] : []), ...tillPicks.sessions]
    const day = paidAt ? new Date(paidAt) : null
    if (!day || !Number.isFinite(day.getTime())) return all
    const d0 = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
    const d1 = d0 + 86_400_000
    const inDay = all.filter(
      (s) => new Date(s.opened_at).getTime() < d1
        && (s.closed_at ? new Date(s.closed_at).getTime() > d0 : true),
    )
    const picked = all.find((s) => String(s.id) === moveTill)
    return picked && !inDay.includes(picked) ? [...inDay, picked] : inDay
  }, [tillPicks.open, tillPicks.sessions, paidAt, moveTill])
  /** File the payment's stamp into session `v` — when the stamp already sits
   *  inside that window there's nothing to move; '' restores the original. */
  const applyTill = (v: string) => {
    setMoveTill(v)
    if (!v) return setRecordedAt(p.created_at)
    const s = tillOptions.find((x) => String(x.id) === v)
    if (!s) return
    const created = new Date(p.created_at).getTime()
    const end = s.closed_at ? new Date(s.closed_at).getTime() : Date.now()
    setRecordedAt(
      created >= new Date(s.opened_at).getTime() && created < end
        ? p.created_at
        : stampInside(s, paidAt ? new Date(paidAt) : new Date()).toISOString(),
    )
  }
  // The session running at the paid time is the natural filing — an untouched
  // pick follows Time paid's edits (clearing when no session covers it); a
  // hand-picked till stays put.
  const tillTouched = useRef(false)
  useEffect(() => {
    if (tillTouched.current) return
    const sug = suggestTill(tillPicks.open, tillPicks.sessions, paidAt)
    if (sug !== moveTill) applyTill(sug)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tillPicks.open?.id, tillPicks.sessions, paidAt, moveTill])
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const needsRef = methodNeedsRef(method)
  const amountChanged = Number(amount) !== Number(p.amount)
  const methodChanged = method !== p.method
  const refChanged = ref.trim() !== p.reference
  const noteChanged = note.trim() !== p.note
  /** `paidAt` is a datetime-local string — compare it against the stored stamp
   *  cut to the same minute precision, or the seconds the input can't hold
   *  would read as a change on every save. */
  const paidAtChanged = !!paidAt && paidAt !== localDT(new Date(p.paid_at ?? p.created_at))
  /** `recordedAt` carries the stored stamp's full precision, so a plain
   *  equality holds — an unchanged stamp must NOT be sent, or the backend's
   *  paid-at-driven re-file would never run and the money would stay in the
   *  old session's report. */
  const recordedAtChanged = !!recordedAt && recordedAt !== p.created_at
  const changed = amountChanged || methodChanged || refChanged || noteChanged || paidAtChanged || recordedAtChanged
  const ok = Number(amount) > 0 && (!needsRef || !!ref.trim()) && !!reason.trim() && changed

  async function confirm() {
    if (!ok) return
    setBusy(true)
    setErr('')
    try {
      const r = await bnb.editPayment(b.id, {
        payment: p.id,
        amount: amountChanged ? Number(amount) : undefined,
        method: methodChanged ? method : undefined,
        reference: refChanged ? ref.trim() : undefined,
        note: noteChanged ? note.trim() : undefined,
        paid_at: paidAtChanged ? new Date(paidAt).toISOString() : undefined,
        created_at: recordedAtChanged ? recordedAt : undefined,
        reason: reason.trim(),
      })
      onDone(r.booking, r.applied)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Correct payment ${p.receipt_number}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Pencil className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Correct payment</h3>
              <p className={`text-xs ${t.muted}`}>{p.payer} · {p.receipt_number} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <div className={`grid grid-cols-1 gap-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <p className="flex justify-between"><span className={t.muted}>Recorded</span><b>{formatMoney(p.amount)} · {p.method_label}</b></p>
            <p className="flex justify-between"><span className={t.muted}>Paid at</span><span>{fmtDT(p.paid_at ?? p.created_at)}</span></p>
            {p.reference && <p className="flex justify-between"><span className={t.muted}>Reference</span><span>{p.reference}</span></p>}
            {p.note && <p className="flex justify-between"><span className={t.muted}>Note</span><span>{p.note}</span></p>}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select t={t} label="Method" value={method} required onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              {methods.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
            <Input
              t={t} label="Amount" type="number" min={0} step="0.01" required
              value={amount} onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <Input
            t={t} label={needsRef ? 'Reference' : 'Reference (optional)'} required={needsRef}
            value={ref} onChange={(e) => setRef(e.target.value.toUpperCase())}
            placeholder="Transaction / M-Pesa code" autoComplete="off"
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              t={t} label="Time paid" type="datetime-local"
              value={paidAt} onChange={(e) => setPaidAt(e.target.value)}
            />
            <div className="flex min-w-0 flex-col gap-1">
              <span className={`text-[11px] font-medium ${t.muted}`}>Recorded at</span>
              <span className={`flex h-10 min-w-0 items-center truncate px-3 text-sm ${t.radius} ${t.chip} ${t.muted}`}>
                {fmtDT(recordedAt)}
              </span>
            </div>
          </div>
          {tillOptions.length > 0 && (
            <Select
              t={t} label="File into a till (optional)" value={moveTill}
              onChange={(e) => { tillTouched.current = true; applyTill(e.target.value) }}
            >
              <option value="">Leave the recorded stamp where it is</option>
              {tillOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.closed_at ? '' : 'Current day session · '}{s.opened_by_name ?? 'Day session'} · {fmtDT(s.opened_at)}{s.closed_at ? ` – ${fmtDT(s.closed_at)}` : ' – now'}
                </option>
              ))}
            </Select>
          )}
          <Input
            t={t} label="Note (optional)"
            value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. paid through a relative" autoComplete="off" maxLength={200}
          />
          <Textarea
            t={t} label="Reason for the correction" required
            value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="Why is this payment being corrected?"
          />

          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} busy={busy} disabled={!ok} onClick={() => void confirm()}>
            <Check className="size-4" /> Save correction
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** Null a payment — the branch manager's undo for money that should never
 *  have been taken. The row stops counting as money everywhere: nights it
 *  stretched the stay by pull back off the checkout, and a checked-out
 *  balance it had settled re-opens (the stay goes back out on credit). The
 *  reason is required — the void writes a correction row so the money ledger
 *  never changes without a note. */
export function VoidPayment({ t, b, p, onClose, onDone }: {
  t: WorkspaceTheme
  b: Booking
  p: BookingPayment
  onClose: () => void
  onDone: (next: Booking, applied: PaymentVoidResult['applied']) => void
}) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const ok = !!reason.trim()

  async function confirm() {
    if (!ok) return
    setBusy(true)
    setErr('')
    try {
      const r = await bnb.voidPayment(b.id, { payment: p.id, reason: reason.trim() })
      onDone(r.booking, r.applied)
    } catch (e) {
      setErr(parseApiError(e).message)
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Null payment ${p.receipt_number}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Ban className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Null payment</h3>
              <p className={`text-xs ${t.muted}`}>{p.payer} · {p.receipt_number} · booking #{b.id}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <div className={`grid grid-cols-1 gap-1 px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            <p className="flex justify-between"><span className={t.muted}>Recorded</span><b>{formatMoney(p.amount)} · {p.method_label}</b></p>
            <p className="flex justify-between"><span className={t.muted}>Paid at</span><span>{fmtDT(p.paid_at ?? p.created_at)}</span></p>
            {p.reference && <p className="flex justify-between"><span className={t.muted}>Reference</span><span>{p.reference}</span></p>}
            {p.note && <p className="flex justify-between"><span className={t.muted}>Note</span><span>{p.note}</span></p>}
          </div>

          <p className={`px-3 py-2.5 text-xs ${t.radius} ${t.chip}`}>
            Nulling takes the payment off the books — it stops counting as
            money and the client stands as they did before it landed.
            {p.extended_nights > 0 &&
              ` The ${p.extended_nights} ${p.extended_nights === 1 ? 'night' : 'nights'} it extended the stay by pull${p.extended_nights === 1 ? 's' : ''} back off the checkout.`}
            {p.package_name && ` The ${p.package_name} sale it collected comes off the bill.`}
            {b.referral && ' Commission the money had matured claws back off the referral’s payouts.'}
            {b.status === 'completed' &&
              ' If this settled the checked-out balance, the stay goes back out on credit.'}
            {' '}The receipt stays on record marked nulled.
          </p>

          <Textarea
            t={t} label="Reason for nulling" required
            value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="Why is this payment being nulled?"
          />

          <Flash message={err} tone="red" />
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Button t={t} variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button t={t} busy={busy} disabled={!ok} onClick={() => void confirm()}>
            <Ban className="size-4" /> Null payment
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}
