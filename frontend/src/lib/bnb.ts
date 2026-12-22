import { api, share, type Role } from './api'
import { useApi, type EmployeeBrief } from './hr'

export type BranchStatus = 'active' | 'suspended'

export interface Branch {
  id: number
  name: string
  phone: string
  email: string
  location: string
  code: string
  status: BranchStatus
  photo: string | null
  created_at: string
}

export interface BranchRegister {
  name: string
  phone: string
  email: string
  location: string
  code: string
  password: string
  confirm_password: string
}

export type BranchEdit = Partial<BranchRegister> & { status?: BranchStatus }

/** The branch's own profile — details plus its payment and guest-messaging
 *  settings — edited by the manager from Branch settings. */
export interface BranchProfile {
  id: number
  name: string
  phone: string
  email: string
  location: string
  code: string
  status: BranchStatus
  status_label: string
  photo: string | null
  // Payments
  mpesa_enabled: boolean
  mpesa_till: string
  mpesa_account: string
  cash_enabled: boolean
  card_enabled: boolean
  withdrawal_enabled: boolean
  /** On: withdrawal collections count as cash in the till and reports; off:
   *  the channel keeps its own report column and statement. */
  withdrawal_as_cash: boolean
  bank_enabled: boolean
  bank_name: string
  bank_account_name: string
  bank_account_number: string
  // Payment API keys
  mpesa_consumer_key: string
  mpesa_consumer_secret: string
  mpesa_passkey: string
  card_api_key: string
  card_api_secret: string
  // Communications
  email_enabled: boolean
  sms_enabled: boolean
  sms_sender_id: string
  whatsapp_enabled: boolean
  whatsapp_number: string
  // Communication API keys
  email_api_key: string
  sms_api_key: string
  sms_api_username: string
  whatsapp_api_key: string
  // Guest message drafts, keyed by trigger
  message_templates: Record<string, MessageDraft>
  // Branch hours — "HH:MM[:SS]" or null
  opens_at: string | null
  closes_at: string | null
  checkin_from: string | null
  checkout_by: string | null
  // Staff shift — expected clock-in/out and affected branch roles
  shift_clock_in: string | null
  shift_clock_out: string | null
  shift_roles: Role[]
  // Billing — on, agreed desk rates are ignored and every night bills the room's card price
  listed_prices_only: boolean
  // Appearance — workspace theme name per staff role
  role_themes: Partial<Record<Role, string>>
  // Google Sheets mirror — the branch's register pushed to its own spreadsheet
  sheet_sync_enabled: boolean
  sheet_url: string
  sheet_webapp_url: string
  sheet_token: string
  sheet_dirty: boolean
  sheet_last_synced_at: string | null
  sheet_last_error: string
  updated_at: string
}

export type MessageChannel = 'email' | 'sms' | 'whatsapp'

export interface MessageDraft {
  enabled: boolean
  channel: MessageChannel
  subject: string
  body: string
}

export type BranchProfileEdit = Partial<Omit<BranchProfile,
  'id' | 'code' | 'status' | 'status_label' | 'updated_at'
  | 'sheet_token' | 'sheet_dirty' | 'sheet_last_synced_at' | 'sheet_last_error'>>

/** Answer of the sheet-sync status / manual push endpoint. */
export interface SheetSyncStatus {
  enabled: boolean
  configured: boolean
  dirty: boolean
  last_synced_at: string | null
  last_error: string
  ok?: boolean
}

/** Answer of a report's manager approval — who signed off, when, and the
 *  branch they manage; the report document stamps it top-right. */
export interface ReportApprovalResult {
  approved_by: string
  approved_at: string
  branch_name: string | null
}

export type RoomStatus = 'active' | 'maintenance' | 'suspended'
export type RoomType = 'single' | 'double' | 'twin' | 'queen' | 'king' | 'deluxe' | 'executive' | 'suite' | 'family' | 'conference_hall'

export interface RoomPhoto {
  id: number
  url: string
  thumb: string
  position: number
}

export interface Room {
  id: number
  branch: number
  branch_name: string | null
  name: string
  room_type: RoomType
  type_label: string
  capacity: number
  price: string
  /** Flat day-rest rate; null falls back to `price`. */
  day_rest_price: string | null
  /** The branch's 'listed prices only' billing switch — on, stays bill at the
   *  card price; off, an agreed desk rate prices the booking's nights and the
   *  card rate stays out of desk boards and reports. */
  listed_only: boolean
  /** Commission this room pays out on a booking; null means none. */
  commission: string | null
  description: string
  status: RoomStatus
  status_label: string
  status_reason: string
  /** Main photo thumbnail URL (first of `photos`), for fast list rendering. */
  photo: string | null
  photos: RoomPhoto[]
  created_at: string
}

export interface RoomRegister {
  /** Company roles (Admin/IT Support) pick the branch — branch staff get their own. */
  branch?: number
  name: string
  room_type: RoomType
  capacity: number
  price: string
  day_rest_price?: string | null
  commission?: string | null
  description: string
}

export type RoomEdit = Partial<RoomRegister> & { status?: RoomStatus; status_reason?: string }

/** Preset reasons offered when suspending a room; the user can also type a custom one. */
export const SUSPEND_REASONS = [
  'Renovation or repairs',
  'Plumbing issue',
  'Electrical fault',
  'Safety concern',
  'Pest control',
  'Deep cleaning',
  'Seasonal closure',
]

export type BookingKind = 'reservation' | 'stay' | 'day_rest'
/** `credit` is a checked-out stay whose balance is still due — the guest left
 *  on credit; a settling payment flips it back to `completed`. */
export type BookingStatus = 'reserved' | 'occupied' | 'completed' | 'credit' | 'cancelled'
export type GuestIdType = 'national_id' | 'passport' | 'driving_licence' | 'other'

export const GUEST_ID_TYPES: { value: GuestIdType; label: string }[] = [
  { value: 'national_id', label: 'National ID' },
  { value: 'passport', label: 'Passport' },
  { value: 'driving_licence', label: 'Driving licence' },
  { value: 'other', label: 'Other document' },
]

/** An extra guest on a booking — `guest_*` on Booking is always the primary guest.
 *  `room` is this guest's own room (null = shares the main room); `start`/`end`
 *  are this guest's own period (null = same as the booking's). */
export interface BookingGuest {
  id: number
  name: string
  phone: string
  email: string
  id_type: GuestIdType | ''
  id_type_label: string | null
  id_number: string
  nationality: string
  notes: string
  room: number | null
  room_name: string | null
  /** The own room's card prices — the fallback its span bills at when it has
   *  no agreed `rate`. */
  room_price: string | null
  room_day_rest_price: string | null
  start: string | null
  end: string | null
  /** This guest's agreed room rate — null bills the room's listed price. */
  rate: string | null
}

/** `later` is not a money channel — a zero-amount marker meaning the guest
 *  pays the balance progressively after check-in. `balance` is a marker too —
 *  the charge was settled from the excess the booking already holds. */
export type PaymentMethod = 'mpesa' | 'cash' | 'visa' | 'bank' | 'withdrawal' | 'other' | 'later' | 'voucher' | 'balance'

export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'mpesa', label: 'M-Pesa' },
  { value: 'cash', label: 'Cash' },
  { value: 'visa', label: 'Visa' },
  { value: 'bank', label: 'Bank transfer' },
  { value: 'withdrawal', label: 'Withdrawal' },
  { value: 'other', label: 'Other' },
]

/** Method picks for a check-in payment row — the money channels plus the
 *  pay-later marker for guests settling progressively. */
export const CHECKIN_METHODS: { value: PaymentMethod; label: string }[] = [
  ...PAYMENT_METHODS,
  { value: 'later', label: 'Pay later' },
]

/** One leg of a split payment — a guest settling through two channels at
 *  once (M-Pesa plus cash, say) records a payment row and receipt per leg. */
export interface PaymentLeg {
  amount: number
  method: PaymentMethod
  reference?: string
}

/** Method picks for collecting on a live booking — the desk takes pay-later
 *  markers instead of bank transfers; a `later` row carries no amount. */
export const COLLECT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'mpesa', label: 'M-Pesa' },
  { value: 'cash', label: 'Cash' },
  { value: 'visa', label: 'Visa' },
  { value: 'withdrawal', label: 'Withdrawal' },
  { value: 'later', label: 'Pay later' },
  { value: 'other', label: 'Other' },
]

/** The branch-settings toggle each money channel answers to — 'other',
 *  'later' and 'voucher' aren't toggled and always stay available. */
const METHOD_FLAG: Partial<Record<PaymentMethod, keyof BranchProfile>> = {
  mpesa: 'mpesa_enabled',
  cash: 'cash_enabled',
  visa: 'card_enabled',
  bank: 'bank_enabled',
  withdrawal: 'withdrawal_enabled',
}

/** Whether a money channel is switched on under Branch settings → Payments.
 *  A null profile — still loading, or a company role reporting across
 *  branches — leaves every channel on. */
export function methodOn(profile: BranchProfile | null | undefined, method: string): boolean {
  const flag = METHOD_FLAG[method as PaymentMethod]
  return flag == null || profile == null || Boolean(profile[flag])
}

/** A method list with the branch's disabled channels dropped — the picks a
 *  payment section or report column offers while a toggle is off. */
export function enabledMethods<M extends { value: string }>(profile: BranchProfile | null | undefined, methods: M[]): M[] {
  return methods.filter((m) => methodOn(profile, m.value))
}

/** Cash moves no paper trail; mobile/bank/withdrawal payments do — their
 *  transaction code is compulsory in the pay popups. 'visa' and 'other' keep
 *  it optional. */
export const methodNeedsRef = (m: PaymentMethod | ''): boolean =>
  m === 'mpesa' || m === 'bank' || m === 'withdrawal'

/** Whether the branch folds withdrawal collections into its cash totals — the
 *  "count withdrawals as cash" switch under Branch settings → Payments. A null
 *  profile (loading, or a company role across branches) keeps them on their
 *  own column so nothing hides inside a channel it might not belong to. */
export const withdrawalAsCash = (profile: BranchProfile | null | undefined): boolean =>
  Boolean(profile?.withdrawal_enabled && profile?.withdrawal_as_cash)

/** The payment methods a `cash` total counts — withdrawal joins when the
 *  branch folds it in, so channel columns and the till agree. */
export const cashChannels = (profile: BranchProfile | null | undefined): PaymentMethod[] =>
  withdrawalAsCash(profile) ? ['cash', 'withdrawal'] : ['cash']

/** Whether the picked method stays available — a disabled channel picked
 *  earlier (or set as a default) can't stay selected; fall back to the first
 *  enabled pick so the dropdown and the request always agree. Pass `''` for
 *  pickers that allow "not picked". */
export function validMethod<M extends { value: string }>(methods: M[], selected: string, fallback = ''): string {
  if (!selected) return fallback
  return methods.some((m) => m.value === selected) ? selected : methods[0]?.value ?? fallback
}

/** Money received for a booking — `companion` null means the main guest paid. */
export interface BookingPayment {
  id: number
  companion: number | null
  payer: string
  amount: string
  method: PaymentMethod
  method_label: string
  receipt_number: string
  reference: string
  /** A free-text desk note recorded on the payment. */
  note: string
  /** When the money actually moved — null means it was paid as it was recorded.
   *  Reports file the payment under this day (a correction can rewrite it). */
  paid_at: string | null
  /** Collected while the booking was still reserved — a reservation prepayment. */
  prepayment: boolean
  /** The package sale this payment collected — set when the package was sold
   *  and paid for in one action; nulling the payment takes it off the bill. */
  package: number | null
  package_name: string | null
  /** Nights this payment stretched the stay by — nulling it pulls them back
   *  off the checkout. Only an extending payment's first leg carries them. */
  extended_nights: number
  /** Set once the branch manager nulled the payment — it counts as no money. */
  voided_at: string | null
  /** Why the payment was nulled — kept on the row and the audit correction. */
  void_reason: string
  voided_by_name: string | null
  /** The staff member whose code approved taking the money — the till's
   *  operator on a personal account's rows; the named member on a shared
   *  front-desk account's. */
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

export interface BookingPaymentRegister {
  /** Party position: 0 = main guest, n = the nth extra guest. */
  guest: number
  amount: number
  method: PaymentMethod
  reference?: string
  /** A free-text desk note on the payment — optional. */
  note?: string
  /** When the money actually moved — optional, defaults to the record time. */
  paid_at?: string | null
  /** The till session this payment files into — picked when backdating so the
   *  money lands in the day session it belongs to. */
  till?: number
}

/** An extra package picked for a guest on a booking — the catalogue name and
 *  price snapshot onto the row when sold, so later edits don't rewrite bills. */
export interface BookingPackage {
  id: number
  /** The catalogue package id — null once the package is deleted. */
  package: number | null
  /** Who the package is for (main guest or an extra guest's name). */
  payer: string
  name: string
  amount: string
  created_at: string
}

export interface BookingPackageRegister {
  /** Party position: 0 = main guest, n = the nth extra guest. */
  guest: number
  package: number
}

export type ReferralMaturity = 'partial' | 'matured' | 'void'

/** One commission payout — the expense logged on the till when the referrer
 *  was handed money against the voucher. */
export interface ReferralPayout {
  id: number
  amount: string
  method: ExpenseMethod | null
  method_label: string | null
  created_at: string
}

/** A referral links a new client's booking to whoever sent them. The gift voucher
 *  can be redeemed once `maturity` is 'matured' — the voucher's full commission
 *  has matured, which happens when the client pays the whole bill. */
export interface Referral {
  id: number
  booking: number
  guest_name: string
  guest_phone: string
  room_name: string | null
  booking_status: BookingStatus
  booking_status_label: string
  /** The member who registered the referred booking — the staff filter's key. */
  booked_by: number | null
  referrer_name: string
  referrer_phone: string
  /** A free-text desk note recorded on the referral — optional. */
  note: string
  voucher_code: string
  /** The channel commission payouts leave through — picked at check-in, cash by default. */
  payout_method: ExpenseMethod
  /** Client payments auto-settle the matured commission still owed. */
  auto_payout: boolean
  maturity: ReferralMaturity
  maturity_label: string
  paid: string
  /** The booking's room bill — the stay's rooms, without package sales. */
  billed: string
  /** The voucher's full value — the per-day commission × the stay's billed days. */
  commission: string
  /** What one fully paid billed day earns — the agreed per-day rate when one's
   *  set, else the room's per-day commission. */
  commission_per_day: string
  /** Commission earned — the voucher's share of every billed day the client
   *  has paid in full, advance-paid days included. */
  matured: string
  /** Commission already paid out to the referrer (commission expense payouts). */
  paid_out: string
  /** Every payout handed to the referrer — one row per commission expense. */
  payouts: ReferralPayout[]
  /** The stay's billed days — what `commission` prices on. */
  days_total: number
  /** Billed days whose rate the client has covered in full — the days earning. */
  days_matured: string
  /** The agreed per-day commission — null prices it automatically off the room. */
  commission_override: string | null
  redeemed_at: string | null
  redeemed_by: number | null
  redeemed_by_name: string | null
  created_at: string
}

export interface Booking {
  id: number
  branch: number
  branch_name: string | null
  /** null on a reservation booked ahead without a room — allocated at check-in. */
  room: number | null
  room_name: string | null
  guest_name: string
  guest_phone: string
  guest_email: string
  guest_id_type: GuestIdType | ''
  guest_id_type_label: string | null
  guest_id_number: string
  guest_nationality: string
  guests: number
  guest_notes: string
  companions: BookingGuest[]
  payments: BookingPayment[]
  /** Extra packages sold on this booking — billed on top of the rooms. */
  packages: BookingPackage[]
  kind: BookingKind
  kind_label: string
  status: BookingStatus
  status_label: string
  start: string
  end: string
  nights: number
  deposit: string | null
  /** Tax invoice / reference code recorded at the desk — optional. */
  tax_reference: string
  /** The agreed room rate — a stay's nightly rate, a day rest's flat charge.
   *  null means the room bills its listed price. */
  rate: string | null
  /** Estimated charge — every booked room × its billed nights (day rest = flat)
   *  plus any extra packages sold on the booking. */
  bill: string
  /** The 16% VAT share of the bill once it carries a tax reference — invoiced
   *  tax counts as settled, so it shows inside `paid`. */
  tax: string
  /** Money settled — deposit, recorded payments and the VAT share of a
   *  bill carrying a tax reference. */
  paid: string
  /** `bill` − `paid`; negative means overpaid. */
  balance: string
  /** When the guest really left — set at checkout; blank while the stay is live. */
  actual_end: string | null
  /** The booked check-out an early departure repriced away — the span a
   *  re-check-in restores. Blank until the stay checks out early. */
  pre_checkout_end: string | null
  /** The billed account — what the stay owes as written: the booked span
   *  plus packages. Nothing accrues night by night — a stay past checkout
   *  stands on its booked bill until the desk extends it. */
  earned: string
  /** Owed on the bill — `earned` past what's settled. */
  due: string
  /** Advance held — settled past `earned`; an early checkout releases the
   *  slice beyond the repriced bill (`checkoutRelease` projects it). */
  held: string
  /** The stay's effective nightly rate — the agreed `rate`, else the room's
   *  listed price; a day rest's flat charge. */
  nightly: string
  /** The branch's 'listed prices only' billing switch — on, `rate` is ignored
   *  and every billed night prices at the room's card. */
  listed_only: boolean
  /** Nights the held advance buys to reach the next checkout boundary —
   *  0 when the stay can't proceed on its own money. */
  proceed_nights: number
  referral: Referral | null
  /** Credit vouchers this booking issued through room changes — never expire. */
  vouchers: Voucher[]
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

const DAY_MS = 86400000

/** The bill as it would stand if the stay closed at `t` — the nights slept
 *  to that point price at each room's effective rate (companions on their own
 *  spans), capped at the booked span: a stay past checkout doesn't bill the
 *  next day until the desk extends it. Packages bill once sold. The server
 *  prices the same repriced bill at checkout, so this is also the projection
 *  for the advance an early departure releases.
 *  `listed(room, dayRest)` prices a room's card — callers with a room map
 *  pass it, the stay's own `nightly` is the fallback. */
export function earnedAt(
  b: Booking,
  t: Date,
  listed: (room: number | null | undefined, dayRest?: boolean) => number | undefined = () => undefined,
) {
  if (b.status === 'cancelled') return 0
  // The bill never moves after the stay actually closed.
  const ref = Math.min(+t, Date.now(), b.actual_end ? +new Date(b.actual_end) : Infinity)
  const dayRest = b.kind === 'day_rest'
  const live = b.status === 'occupied'
  const span = (start: string, end: string, rate: number, floor: boolean) => {
    const s = +new Date(start)
    if (ref <= s) return 0
    if (dayRest) return rate
    const booked = Math.max(1, Math.ceil((+new Date(end) - s) / DAY_MS))
    const elapsed = Math.max(live && floor ? 1 : 0, Math.ceil((ref - s) / DAY_MS))
    return Math.min(elapsed, booked) * rate
  }
  /** `_rate_or_listed` — the agreed rate stands unless blank or the branch
   *  bills listed prices only; otherwise the room's card, `flat` being the
   *  serialized card when no `listed` lookup is supplied. */
  const rateOf = (ownRate: string | null, roomId: number | null | undefined, flat?: number) =>
    (ownRate != null && !b.listed_only ? Number(ownRate) : (listed(roomId, dayRest) ?? flat ?? 0))
  let earned = 0
  if (b.status !== 'reserved') {
    if (b.room != null) {
      earned += span(b.start, b.end, rateOf(b.rate, b.room, Number(b.nightly)), true)
    }
    for (const c of b.companions ?? []) {
      if (c.room == null) continue
      const card = Number(dayRest ? (c.room_day_rest_price ?? c.room_price) : c.room_price)
      earned += span(c.start ?? b.start, c.end ?? b.end, rateOf(c.rate, c.room, card || Number(b.nightly)), false)
    }
  }
  earned += (b.packages ?? []).filter((p) => +new Date(p.created_at) <= ref).reduce((s, p) => s + Number(p.amount), 0)
  return earned
}


/** Nights still to sleep — the calendar days from today through the checkout
 *  date, the in-progress night counting too (the guest sleeps it in the room
 *  a change lands on). A stay not yet started has its whole span left. The
 *  server prices a room change on the same count. */
export function unusedNights(b: Pick<Booking, 'kind' | 'nights' | 'start' | 'end'>, now: number) {
  if (b.kind === 'day_rest' || now <= +new Date(b.start)) return b.nights
  const midnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
  return Math.min(b.nights, Math.max(0, Math.round((midnight(+new Date(b.end)) - midnight(now)) / DAY_MS)))
}

/** The advance a checkout releases — settled money past the bill as it
 *  stands once the stay closes now: the booked bill, repriced to the nights
 *  slept on an early departure, net of money vouchers already carried off.
 *  The server's `settle_at` computes the same figure — including the VAT
 *  top-up repricing to the shrunk bill — so use it to decide whether the
 *  settle choice (refund / house-held credit / transfer) needs asking before
 *  checking the guest out. */
export function checkoutRelease(b: Booking, now: number) {
  const repricing = b.status === 'occupied' && b.kind !== 'day_rest'
    && +new Date(b.start) < now && now < +new Date(b.end)
  const earned = repricing ? earnedAt(b, new Date(now)) : Number(b.earned)
  const money = Number(b.deposit ?? 0)
    + (b.payments ?? []).filter((p) => p.voided_at == null).reduce((s, p) => s + Number(p.amount), 0)
  const bill = repricing ? earned : Number(b.bill)
  const vat = b.tax_reference ? Math.round((bill * 16) / 116 * 100) / 100 : 0
  const settled = money + Math.min(vat, Math.max(0, earned - money))
  const vouchered = (b.vouchers ?? [])
    .filter((v) => v.kind === 'credit' || v.redeemed_at != null)
    .reduce((s, v) => s + Number(v.amount), 0)
  return Math.max(0, settled - earned - vouchered)
}

/** House-held client credit — an 'advance' voucher is a checkout's kept
 *  advance redeemable on the next stay; a 'credit' voucher is a cancellation
 *  or room-change balance. Never expires. */
export interface Voucher {
  id: number
  code: string
  kind: 'advance' | 'credit'
  kind_label: string
  /** The clients-rollup key the credit sits on — differs from the issuing
   *  booking's client when the advance was transferred at checkout. */
  key: string
  /** Who the credit belongs to — the transfer target on a moved advance. */
  guest_name: string
  amount: string
  redeemed_at: string | null
  /** Who redeemed the credit — null while it's still held. */
  redeemed_by: number | null
  redeemed_by_name: string | null
  /** The stay the credit was spent on — null while it's still held. */
  redeemed_booking: number | null
  created_at: string
}

/** How a room change settles the price difference on the unused nights.
 *  `keep` is the no-refund path on a downgrade — the balance stays on the
 *  booking as credit and no money moves. */
export type RoomChangeOption = 'switch' | 'refund' | 'extend' | 'voucher' | 'keep' | 'topup' | 'shorten' | 'split'

export interface RoomChangeRequest {
  room: number
  option: RoomChangeOption
  /** `split` only — how many of the remaining nights to keep in the new room. */
  nights?: number
  /** The new room's agreed nightly rate — omitted bills its listed price. */
  rate?: number
  /** `topup` only — what to collect now; omitted charges the full shortfall,
   *  less leaves the rest on the bill, more stays as advance credit. */
  amount?: number
  /** The channel a top-up comes in or a refund leaves through. */
  method?: PaymentMethod
  reference?: string
  /** 6-digit staff code approving the activity — required on a shared
   *  front-desk account; on a personal account it files the record under
   *  another member of staff. */
  staff_code?: string
}

/** The server's quote + outcome for a change-room call. */
export interface RoomChangeResult {
  booking: Booking
  applied: {
    option: RoomChangeOption
    nights_left: number
    /** nights_left × the old room's rate — the credit moving rooms. */
    credit: string
    /** nights_left × the new room's rate. */
    cost: string
    /** credit − cost: positive pays the guest back, negative is the shortfall. */
    difference: string
    refund?: string
    topup?: string
    voucher_code?: string
    voucher_amount?: string
    extra_nights?: number
    kept_nights?: number
    /** The odd amount that can't buy a night — stays on the booking as credit. */
    leftover?: string
  }
}

/** Converting a live day rest into a checked-in stay — keep or swap `room`,
 *  `nights` prices the stay as that many days from the booked start, `rate` is
 *  the agreed nightly rate (omitted bills the room's listed price). `amount` +
 *  `method` collect the top-up in the same call; 'later' leaves a marker. */
export interface ConvertStayRequest {
  room?: number
  nights?: number
  rate?: number | null
  amount?: number
  method?: PaymentMethod
  reference?: string
  /** A split top-up — two legs replacing `amount`/`method`/`reference`. */
  payments?: PaymentLeg[]
  /** A free-text desk note on the top-up payment — optional. */
  note?: string
  /** When the money actually moved — optional, defaults to the record time. */
  paid_at?: string | null
  /** The till session the top-up files into — picked when backdating so it lands
   *  in the day session it belongs to, not the one open now. */
  till?: number
  staff_code?: string
}

export interface ConvertStayResult {
  booking: Booking
  applied: {
    nights: number
    /** The nightly rate the stay repriced to. */
    rate: string
    method?: PaymentMethod
    /** Money collected now — the shortfall the guest topped up. */
    topup?: string
    receipt?: string
    /** Both legs when the top-up was split across two channels. */
    payments?: { method: PaymentMethod; amount: string; receipt?: string }[]
    commission_paid?: string
  }
}

/** A top-up on a live stay — `extend_nights` also buys extra nights on the same room. */
/** What happens to money already collected when a booking is cancelled. */
export type CancelSettle = 'keep' | 'refund' | 'voucher'

export interface CancelRequest {
  /** 'refund' hands the paid balance back through `method` (needs an open
   *  till), 'voucher' issues a redeemable credit voucher; 'keep' leaves the
   *  money on record as a refund due. */
  settle?: CancelSettle
  /** The channel a refund leaves through. */
  method?: PaymentMethod
  reference?: string
  staff_code?: string
}

/** What happens to advance held when a guest checks out before their booked
 *  end — 'refund' hands it back through `method` (needs an open till);
 *  'keep' holds it as client credit — an advance voucher on their rollup key
 *  they redeem at a future check-in; 'transfer' recharges it onto another
 *  client's account instead — `transfer` carries their rollup key.
 *  Either way the stay reprices to the nights slept. */
export interface CheckoutRequest {
  settle?: 'keep' | 'refund' | 'transfer'
  method?: PaymentMethod
  reference?: string
  /** `transfer` only — the rollup key of the client the advance moves to. */
  transfer?: string
  staff_code?: string
}

/** Keeping a guest in house past checkout — `credit` stretches the stay to
 *  the next checkout boundary even when the held advance can't cover it;
 *  the nights accrue on the guest's account. */
export interface ProceedRequest {
  credit?: boolean
  staff_code?: string
}

/** A client's outstanding house-held credit, by rollup key. */
export interface ClientCredit {
  /** Sum of the unredeemed vouchers on the key. */
  total: string
  /** Total still owed on stays the client checked out of on credit — the
   *  flag a check-in shows so the desk collects the balance. */
  owed: string
  /** The out-on-credit stays the owed balance sits on, newest first. */
  owing: {
    id: number
    room: string | null
    /** When they actually left. */
    checked_out: string | null
    balance: string
  }[]
  vouchers: {
    id: number
    code: string
    kind: 'advance' | 'credit'
    kind_label: string
    amount: string
    created_at: string
    booking: number
    branch: number
  }[]
}

/** Outcome of spending a client's credit on a booking. */
export interface RedeemCreditResult {
  booking: Booking
  applied: {
    amount: string
    method: 'voucher'
    /** The voucher codes spent. */
    vouchers: string[]
    receipt?: string
  }
}

export interface PayRequest {
  amount?: number
  method?: PaymentMethod
  reference?: string
  /** A split payment — two legs replacing `amount`/`method`/`reference`. */
  payments?: PaymentLeg[]
  /** A free-text desk note on the payment — optional. */
  note?: string
  /** When the money actually moved — optional, defaults to the record time. */
  paid_at?: string | null
  /** The till session the money files into — picked when backdating so it lands
   *  in the day session it belongs to, not the one open now. */
  till?: number
  /** Push checkout out by this many nights — the room must stay free past checkout. */
  extend_nights?: number
  /** A negotiated charge for the extra nights — the bill repriced at the
   *  room's rate, so the difference lands as an adjustment row. */
  extend_charge?: number
  /** Hours overstayed past checkout — bills a "Late check-out" charge of
   *  `late_charge` on the stay, settled by this payment. */
  late_hours?: number
  /** The billed late check-out charge — rides the bill as a charge row. */
  late_charge?: number
  staff_code?: string
}

export interface PayResult {
  booking: Booking
  applied: {
    amount: string
    /** The recorded payment's channel — 'later' marks a zero-amount pay-later row. */
    method?: PaymentMethod
    /** Receipt number issued to the recorded payment. */
    receipt?: string
    /** Both legs when the payment was split across two channels. */
    payments?: { method: PaymentMethod; amount: string; receipt?: string }[]
    extra_nights?: number
    /** The extra nights' total at the room's nightly rate. */
    cost?: string
    /** Hours overstayed billed as a "Late check-out" charge on the bill. */
    late_hours?: number
    /** What the late check-out charge came to. */
    late_charge?: string
  }
}

/** Correcting a recorded payment — amount, channel, reference, note or time
 *  paid. The `reason` is required: it lands on the correction's audit row. */
export interface PaymentEdit {
  /** The payment row being corrected. */
  payment: number
  amount?: number
  method?: PaymentMethod
  reference?: string
  /** The payment's desk note — send an empty string to clear it. */
  note?: string
  /** When the money actually moved — null clears a recorded time. */
  paid_at?: string | null
  /** When the payment was recorded — a wrong stamp is corrected like the rest. */
  created_at?: string
  /** The till session to re-file the payment into — its record stamp moves
   *  into that session's window. */
  till?: number
  /** Why the record is being corrected — kept on the audit row. */
  reason: string
  staff_code?: string
}

export interface PaymentEditResult {
  booking: Booking
  applied: {
    payment: number
    /** {field: [old, new]} — old and new as display strings. */
    changes: Record<string, [string | null, string | null]>
    reason: string
  }
}

/** Nulling a recorded payment — manager only. The `reason` is required: it
 *  lands on the correction's audit row. */
export interface PaymentVoid {
  /** The payment row being nulled. */
  payment: number
  /** Why the payment is being nulled — kept on the audit row. */
  reason: string
  staff_code?: string
}

export interface PaymentVoidResult {
  booking: Booking
  applied: {
    payment: number
    receipt: string
    voided: true
    reason: string
    /** Nights pulled back off the checkout — the payment had extended the stay. */
    nights_deducted?: number
    /** A package sale the payment collected — taken off the bill with it. */
    package_removed?: string
    /** Referral commission the nulled money had paid out, clawed back. */
    commission_reverted?: string
    /** The booking's status after the void — 'credit' when a settlement re-opened. */
    status?: BookingStatus
  }
}

/** A payment correction made inside a report period — the audit row reports
 *  list beside the money so an edited (e.g. backdated) payment doesn't
 *  silently move between report days. The payment fields read as they stand
 *  after the edit; `changes` holds {field: [old, new]} display strings. */
export interface PaymentCorrection {
  id: number
  payment: number
  booking: number
  /** Client rollup key — links the guest cell to their portal. */
  ckey: string
  guest_name: string
  /** Room id — links the room cell to its live page. */
  room: number | null
  room_name: string | null
  branch_name: string
  receipt_number: string
  amount: string
  method: PaymentMethod
  method_label: string
  paid_at: string | null
  /** The payment's record stamp — after the correction. */
  payment_created: string
  /** {field: [old, new]} — old and new as display strings (null allowed). */
  changes: Record<string, [string | null, string | null]>
  reason: string
  corrected_by: number | null
  corrected_by_name: string | null
  /** When the correction was made — the stamp reports bound by the period. */
  created_at: string
}

/** The ledger tables a KRA transaction code can hang off — `record_id` is
 *  the row's own id inside that table (deposit keys the booking itself). */
export type KraTxnKind = 'payment' | 'deposit' | 'expense' | 'stock' | 'drawing'

/** A KRA transaction code attached to a ledger record. */
export interface KraCode {
  id: number
  branch: number
  kind: KraTxnKind
  kind_label: string
  record_id: number
  code: string
  created_by: number | null
  created_by_name: string | null
  updated_by: number | null
  updated_by_name: string | null
  created_at: string
  updated_at: string
}

/** Set or clear the KRA code on a transaction — blank `code` clears it. */
export interface KraCodeWrite {
  kind: KraTxnKind
  record_id: number
  code: string
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

/** Checking in a reservation — `amount`/`method` collect money on arrival in
 *  the same call; 'later' leaves a pay-later marker. Send nothing and the
 *  guest checks in with the whole bill still due. */
export interface CheckinRequest {
  amount?: number
  method?: PaymentMethod
  reference?: string
  /** A split payment — two legs replacing `amount`/`method`/`reference`. */
  payments?: PaymentLeg[]
  /** A free-text desk note on the payment — optional. */
  note?: string
  /** When the money actually moved — optional, defaults to the record time. */
  paid_at?: string | null
  /** The till session the money files into — picked when backdating so it lands
   *  in the day session it belongs to, not the one open now. */
  till?: number
  staff_code?: string
}

export interface CheckinResult {
  booking: Booking
  applied: {
    amount?: string
    method?: PaymentMethod
    /** Receipt number issued to the recorded payment. */
    receipt?: string
    /** Both legs when the payment was split across two channels. */
    payments?: { method: PaymentMethod; amount: string; receipt?: string }[]
    /** Referral commission the payment settled on the spot. */
    commission_paid?: string
  }
}

/** Direct field edits on a booking — the agreed `rate` behind the bill (null
 *  reverts the room to its listed price), `room` to allocate or swap one, the
 *  stay window and the guest's own details. Send only what changed — nested
 *  companions/payments/packages keep their own flows (they replace whole
 *  lists when sent). The `referrer_*` fields upsert the booking's referral —
 *  name or phone has to be sent for it to apply; `referrer_note` and
 *  `referrer_commission` only land alongside one of them. */
export interface BookingEdit {
  room?: number | null
  guest_name?: string
  guest_phone?: string
  guest_email?: string
  guest_id_type?: GuestIdType | ''
  guest_id_number?: string
  guest_nationality?: string
  guest_notes?: string
  guests?: number
  start?: string
  end?: string
  /** When the stay really ended — null clears a recorded check-out stamp. */
  actual_end?: string | null
  /** The registration stamp — backdate a booking entered late at the desk. */
  created_at?: string
  rate?: number | null
  deposit?: number | null
  tax_reference?: string
  /** The referrer's name — paired with `referrer_phone`. */
  referrer_name?: string
  referrer_phone?: string
  /** The agreed per-day commission — null prices it off the room's commission. */
  referrer_commission?: number | null
  /** A desk note on the referral. */
  referrer_note?: string
  staff_code?: string
}

/** Sell an extra package on a live booking — `method` collects the price in the same call. */
export interface AddPackageRequest {
  package: number
  /** Party position: 0 = main guest, n = the nth extra guest. */
  guest?: number
  /** Units sold at once — one bill line at qty × the catalogue price. */
  quantity?: number
  /** Collect the package price now through this channel — needs an open till. */
  method?: PaymentMethod
  reference?: string
  staff_code?: string
}

export interface AddPackageResult {
  booking: Booking
  applied: {
    name: string
    amount: string
    /** Present when the payment was collected on the spot. */
    paid?: string
    /** Receipt number issued to that spot payment. */
    receipt?: string
    /** Referral commission the sale's payment settled on the spot. */
    commission_paid?: string
  }
}

export interface RemovePackageResult {
  booking: Booking
  applied: { name: string }
}

export interface BookingRegister {
  /** null is only valid for kind 'reservation' — allocate the room later. */
  room: number | null
  guest_name: string
  guest_phone?: string
  guest_email?: string
  guest_id_type?: GuestIdType | ''
  guest_id_number?: string
  guest_nationality?: string
  guest_notes?: string
  payments?: BookingPaymentRegister[]
  /** Extra packages picked per guest — same party-position key as payments. */
  packages?: BookingPackageRegister[]
  /** Referral capture — the referrer's name and phone, sent as a pair for new clients. */
  referrer_name?: string
  referrer_phone?: string
  /** The agreed per-day commission — null/omitted prices it off the room's commission. */
  referrer_commission?: number | null
  /** The commission payout at registration — 'paid' settles whatever the client's
   *  payment matured, 'partial' a named amount; 'not_paid' leaves it to pay out
   *  automatically as the client settles the balance. */
  referrer_payout_status?: 'paid' | 'partial' | 'not_paid'
  /** The channel commission payouts leave through — cash by default. */
  referrer_payout_method?: ExpenseMethod
  /** `partial` only — how much of the matured commission pays out now. */
  referrer_payout_amount?: number | null
  /** A desk note on the referral — saved when a referral is captured. */
  referrer_note?: string
  guests: number
  kind: BookingKind
  start: string
  end: string
  deposit?: number | null
  /** Tax invoice / reference code for the bill — optional. */
  tax_reference?: string
  /** The agreed room rate — a stay's nightly rate, a day rest's flat charge.
   *  null/omitted bills the room's listed price. */
  rate?: number | null
  /** Taking a room a reservation still holds — that holding booking's id. It
   *  gives the room up: `displace_to` reallocates it there, null leaves it
   *  roomless with everything else on it untouched. */
  displace?: number
  displace_to?: number | null
  staff_code?: string
}

/** Whether the booking carries any desk notes — the guest's own notes, a note
 *  on one of its payments, or the referral's note. */
export const bookingHasNotes = (b: Booking) =>
  !!b.guest_notes?.trim() || (b.payments ?? []).some((p) => !!p.note?.trim()) || !!b.referral?.note?.trim()

/** Hours a day-rest booking occupies the room, derived from its start and end. */
export const dayRestHours = (b: Booking) =>
  Math.max(1, Math.round((new Date(b.end).getTime() - new Date(b.start).getTime()) / 3_600_000))

/** How long a booking lasts as display text — hours for a day rest, nights otherwise. */
export const stayLength = (b: Booking) =>
  b.kind === 'day_rest'
    ? `${dayRestHours(b)} ${dayRestHours(b) === 1 ? 'hour' : 'hours'}`
    : `${b.nights} ${b.nights === 1 ? 'night' : 'nights'}`

/** Groups a guest's bookings into one client — ID number is the strongest key,
 *  then phone, email, name. The key feeds the client-portal URL and the
 *  client-credit lookup. */
export const clientKeyOf = (g: { name: string; phone: string; email: string; id_number: string }) => {
  const id = g.id_number.trim().toLowerCase()
  if (id) return `id:${id.replace(/\//g, '_')}`
  const ph = g.phone.replace(/\D/g, '')
  if (ph) return `ph:${ph}`
  const em = g.email.trim().toLowerCase()
  if (em) return `em:${em.replace(/\//g, '_')}`
  return `nm:${g.name.trim().toLowerCase().replace(/\//g, '_')}`
}

export const clientKey = (b: Booking) =>
  clientKeyOf({ name: b.guest_name, phone: b.guest_phone, email: b.guest_email, id_number: b.guest_id_number })

export type TicketCategory = 'maintenance' | 'housekeeping' | 'guest_request' | 'complaint' | 'it_system' | 'inventory' | 'other'
export type TicketPriority = 'low' | 'medium' | 'high' | 'urgent'
export type TicketStatus = 'open' | 'assigned' | 'in_progress' | 'on_hold' | 'resolved' | 'closed' | 'reopened'
export type TicketSource = 'reception' | 'phone' | 'guest_portal' | 'housekeeping_app' | 'other'

export const TICKET_CATEGORIES: { value: TicketCategory; label: string }[] = [
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'housekeeping', label: 'Housekeeping' },
  { value: 'guest_request', label: 'Guest request' },
  { value: 'complaint', label: 'Complaint' },
  { value: 'it_system', label: 'IT/System' },
  { value: 'inventory', label: 'Inventory' },
  { value: 'other', label: 'Other' },
]

export const TICKET_PRIORITIES: { value: TicketPriority; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
]

export const TICKET_STATUSES: { value: TicketStatus; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'on_hold', label: 'On hold' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'closed', label: 'Closed' },
  { value: 'reopened', label: 'Reopened' },
]

export const TICKET_SOURCES: { value: TicketSource; label: string }[] = [
  { value: 'reception', label: 'Reception' },
  { value: 'phone', label: 'Phone' },
  { value: 'guest_portal', label: 'Guest portal' },
  { value: 'housekeeping_app', label: 'Housekeeping app' },
  { value: 'other', label: 'Other' },
]

export interface TicketAttachment {
  id: number
  url: string
  name: string
  created_at: string
}

/** A part/material used resolving a ticket — name plus unit price (decimal as string). */
export interface TicketItem {
  id: number
  name: string
  price: string
}

export interface Ticket {
  id: number
  number: string
  branch: number
  branch_name: string | null
  title: string
  description: string
  category: TicketCategory
  category_label: string
  priority: TicketPriority
  priority_label: string
  status: TicketStatus
  status_label: string
  room: number | null
  room_name: string | null
  location: string
  booking: number | null
  guest_name: string | null
  reported_by_name: string | null
  reporter_name: string
  source: TicketSource
  source_label: string
  assigned_to: number | null
  assigned_to_name: string | null
  assignee_name: string
  due: string | null
  supplier_name: string
  supplier_phone: string
  started_on: string | null
  hold_reason: string
  held_on: string | null
  labour_cost: string | null
  payment_ref: string
  reopen_reason: string
  reopened_on: string | null
  resolved_at: string | null
  items: TicketItem[]
  items_total: string
  attachments: TicketAttachment[]
  created_at: string
}

export interface TicketRegister {
  title: string
  description?: string
  category: TicketCategory
  priority: TicketPriority
  status?: TicketStatus
  room?: number | null
  location?: string
  booking?: number | null
  reporter_name?: string
  source: TicketSource
  assigned_to?: number | null
  assignee_name?: string
  due?: string | null
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export type TicketEdit = Partial<TicketRegister> & {
  status?: TicketStatus
  supplier_name?: string
  supplier_phone?: string
  started_on?: string
  hold_reason?: string
  held_on?: string
  labour_cost?: string | number
  payment_ref?: string
  reopen_reason?: string
  reopened_on?: string
  items?: { name: string; price: string | number }[]
}

/** A staff member a ticket can be assigned to. */
export interface StaffChoice {
  id: number
  name: string
  role: string
}

/** Server-side filters for the bookings list — boards ask for a small slice
 *  (live stays, newest N) instead of the whole table. */
export interface BookingQuery {
  /** Only live bookings (reserved + occupied). */
  active?: '1'
  /** Comma-separated statuses — e.g. 'reserved', 'completed,cancelled'. */
  status?: string
  /** 'reservation' | 'stay' | 'day_rest'. */
  kind?: BookingKind
  /** Only bookings whose stay ends on/after this ISO datetime. */
  end_from?: string
  /** Only stays on this room — account drill-down. */
  room?: number
  /** One client's bookings — the rollup key the directory assigns, e.g. 'ph:2547…'. */
  client?: string
  /** Only bookings registered on/after this ISO datetime. */
  created_from?: string
  /** Only bookings registered on/before this ISO datetime. */
  created_to?: string
  /** Bookings "touched" inside the window — overlapping it, or with something
   *  dated inside it (the booking itself, a payment, a shop sale, a voucher). */
  activity_from?: string
  activity_to?: string
  /** Company roles only — scope the list to one branch. */
  branch?: number
  /** 'all' — branch managers and receptionists — reads every branch's
   *  bookings; the guest history portal uses it for a client's chain-wide stay
   *  history, the availability board for chain-wide room states. */
  scope?: 'all'
  /** Newest N rows — the server caps this at 500. */
  limit?: number
}

/** `?from`/`?to` — an inclusive `created_at` window (ISO datetimes). Report
 *  pages pass their period so the server returns only the rows they'd keep. */
export interface RangeQuery {
  from?: string
  to?: string
}

/** Per-room money rollup — the accounts page's ledger rows. */
export interface RoomAccountRow {
  room: number
  bookings: number
  nights: number
  /** nights × room price, across paying bookings. */
  billed: string
  deposits: string
}

/** A client rolled up across their bookings — the directory row. */
export interface ClientRow {
  /** Stable rollup key (id:… / ph:… / em:… / nm:…) — also the portal URL slug. */
  key: string
  name: string
  phone: string
  email: string
  id_type: GuestIdType | ''
  id_number: string
  nationality: string
  notes: string
  bookings: number
  /** Non-cancelled bookings. */
  stays: number
  nights: number
  billed: string
  /** Deposits + payments received, across non-cancelled bookings. */
  paid: string
  /** Cleared rows carry details only — no last visit. */
  last_visit: string | null
  since: string
  in_house: boolean
  /** Any booking still awaiting check-in. */
  has_reservation: boolean
  /** Any non-cancelled day-rest booking — live sessions and past ones. */
  has_day_rest: boolean
  /** Any booking overlapping the requested range, and stays among them. */
  in_range: boolean
  visits: number
  /** Barred from new bookings at this branch. */
  suspended: boolean
  /** Why the hold was placed — empty when not suspended. */
  suspend_reason: string
  /** Any stay checked out with a balance still due. */
  has_credit: boolean
  /** House-held credit on the rollup key — unredeemed vouchers the client can
   *  spend on a future stay. */
  credit: string
  /** Every branch the client has booked — the system directory's Branch column. */
  branches: string[]
  /** Branch name(s) where the client is checked in right now, joined — the
   *  In-house flag says which house when the directory spans branches. */
  in_house_at: string | null
  /** Stay count per branch — scoped to the viewer's own branch when they're
   *  allocated one; unallocated roles see every house's tally. */
  stays_at: { branch: string; stays: number }[]
  /** An admin-approved history wipe ran — the row carries details only. */
  cleared: boolean
  /** When the wipe ran — cleared rows only. */
  cleared_at: string | null
  /** A history-clear request on this client waits on the admin's decision. */
  clear_pending: boolean
}

/** A desk request to wipe a client's history — pending the admin's decision;
 *  on approval the row keeps the guest's details as their whole profile. */
export interface ClientClearRequest {
  id: number
  branch: number
  branch_name: string
  key: string
  name: string
  phone: string
  email: string
  id_type: GuestIdType | ''
  id_number: string
  nationality: string
  notes: string
  reason: string
  status: 'pending' | 'approved' | 'declined' | 'cancelled'
  requested_by: number | null
  requested_by_name: string | null
  decided_by_name: string | null
  decided_at: string | null
  cleared_at: string | null
  /** Branch names the wipe erased bookings at — the admin can wipe several. */
  cleared_branches: string[]
  /** Houses still holding the client's bookings — the admin checks off which
   *  of them an approval should wipe. */
  stay_branches: { id: number; name: string; bookings: number }[]
  created_at: string
}

/** Editable client profile fields — updates fan out to every booking under the
 *  rollup key. `status` suspends or reinstates the client for new bookings. */
export interface ClientProfileEdit {
  guest_name?: string
  guest_phone?: string
  guest_email?: string
  guest_id_type?: GuestIdType | ''
  guest_id_number?: string
  guest_nationality?: string
  guest_notes?: string
  status?: 'active' | 'suspended'
  reason?: string
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export interface ClientProfileResult {
  /** The rollup key after the edit — profile changes can move the client. */
  key: string
  suspended: boolean
  reason: string
}

/** A checkout's held advance offered to another client — pending until they
 *  accept (the giver's checkout runs and the voucher keys on the receiver),
 *  decline (nothing moves), or the desk withdraws it. */
export interface CreditTransfer {
  id: number
  branch: number
  branch_name: string
  /** The stay that checks out on acceptance. */
  booking: number
  room_name: string | null
  from_key: string
  from_name: string
  to_key: string
  to_name: string
  to_phone: string
  /** The advance offered — acceptance moves what's still held, up to this. */
  amount: string
  status: 'pending' | 'accepted' | 'declined' | 'cancelled'
  requested_by: number | null
  requested_by_name: string | null
  decided_by_name: string | null
  decided_at: string | null
  created_at: string
}

export interface TransferAcceptResult {
  request: CreditTransfer
  /** The advance that actually moved — the held remainder, capped at the offer. */
  moved: string
  booking_status: BookingStatus
}

export interface ClientRollup {
  clients: ClientRow[]
  /** Years with bookings — feeds the year filter's options. */
  years: number[]
}

/** A data-reset group — client-scoped groups also work one client at a time;
 *  the rest only make sense on a whole-branch wipe. */
export type ResetGroup =
  | 'stays' | 'payments' | 'vouchers' | 'referrals' | 'transfers' | 'suspensions' | 'clear_requests'
  | 'expenses' | 'stock' | 'till' | 'kiosk' | 'tickets' | 'activities' | 'kra'

export interface ResetGroupCount {
  key: ResetGroup
  label: string
  /** Rows the group currently holds in scope — the preview's "what goes" tally. */
  rows: number
}

export interface ResetPreview {
  branch_name: string
  client: string | null
  groups: ResetGroupCount[]
}

export interface ResetResult extends ResetPreview {}

export type PackageCategory = 'food' | 'travel' | 'tourist' | 'safe_storage' | 'other'
export type PackageStatus = 'active' | 'suspended'

export const PACKAGE_CATEGORIES: { value: PackageCategory; label: string }[] = [
  { value: 'food', label: 'Food' },
  { value: 'travel', label: 'Travel' },
  { value: 'tourist', label: 'Tourist' },
  { value: 'safe_storage', label: 'Safe storage' },
  { value: 'other', label: 'Other' },
]

/** An add-on a branch sells on top of a stay — a spa session, dinner, airport pickup… */
export interface ExtraPackage {
  id: number
  branch: number
  branch_name: string | null
  category: PackageCategory
  category_label: string
  name: string
  description: string
  amount: string
  image: string | null
  status: PackageStatus
  status_label: string
  created_at: string
}

export interface PackageRegister {
  category: PackageCategory
  name: string
  description?: string
  amount: string
}

export type PackageEdit = Partial<PackageRegister> & { status?: PackageStatus }

/** Server-side filters for the tickets list. */
export interface TicketQuery {
  /** Comma-separated statuses. */
  status?: string
  /** Newest N rows — the server caps this at 500. */
  limit?: number
}

export type ExpenseCategory = 'supplies' | 'utilities' | 'maintenance' | 'salaries' | 'transport' | 'marketing' | 'food_beverage' | 'commission' | 'activity' | 'other'

export const EXPENSE_CATEGORIES: { value: ExpenseCategory; label: string }[] = [
  { value: 'supplies', label: 'Supplies' },
  { value: 'utilities', label: 'Utilities' },
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'salaries', label: 'Salaries & wages' },
  { value: 'transport', label: 'Transport' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'food_beverage', label: 'Food & beverage' },
  { value: 'commission', label: 'Referral commission' },
  { value: 'activity', label: 'Room activity' },
  { value: 'other', label: 'Other' },
]

export type PayStatus = 'pending' | 'paid'

export const PAY_STATUSES: { value: PayStatus; label: string }[] = [
  { value: 'paid', label: 'Paid' },
  { value: 'pending', label: 'Pending' },
]

/** A supplier/payee — registered automatically by expense and stock records. */
export interface Supplier {
  id: number
  name: string
  phone: string
}

/** The channel an expense payout left through — recorded on commission payouts. */
export type ExpenseMethod = 'mpesa' | 'cash' | 'visa' | 'bank' | 'other'

/** A branch expense — recorded from Accounts → Register expenses. */
export interface Expense {
  id: number
  branch: number
  branch_name: string | null
  /** The till session it was registered under (null on pre-till records). */
  session: number | null
  category: ExpenseCategory
  category_label: string
  name: string
  amount: string
  /** The channel the payout left through — only commission payouts pick one. */
  method: ExpenseMethod | null
  method_label: string | null
  /** The referral a commission payout settles — null on ordinary expenses. */
  referral: number | null
  /** The voucher behind a commission payout — the referred client, the house
   *  they stayed in and the receipt (voucher) code. Null on ordinary expenses. */
  referral_detail: {
    voucher_code: string
    booking: number
    guest_name: string
    guest_phone: string
    room: number | null
    room_name: string | null
  } | null
  supplier_name: string
  supplier_phone: string
  payment_status: PayStatus
  payment_status_label: string
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

export interface ExpenseRegister {
  category: ExpenseCategory
  name: string
  amount: number
  supplier_name: string
  supplier_phone?: string
  payment_status: PayStatus
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export type ExpenseEdit = Partial<ExpenseRegister>

/** Stock bought from an outside supplier — `unit_price` is the buying price each. */
export interface StockPurchase {
  id: number
  branch: number
  branch_name: string | null
  /** The till session it was registered under (null on pre-till records). */
  session: number | null
  supplier_name: string
  supplier_phone: string
  item: string
  quantity: number
  unit_price: string
  /** quantity × unit_price, as a decimal string. */
  total: string
  payment_status: PayStatus
  payment_status_label: string
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

export interface StockPurchaseRegister {
  supplier_name: string
  supplier_phone?: string
  item: string
  quantity: number
  unit_price: number
  payment_status: PayStatus
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export type StockPurchaseEdit = Partial<StockPurchaseRegister>

/** The channel a till drawing left through. */
export type DrawingMethod = 'cash' | 'mpesa' | 'visa'

export const DRAWING_LABEL: Record<DrawingMethod, string> = { cash: 'Cash', mpesa: 'M-Pesa', visa: 'Visa card' }

/** Money taken out of the till mid-session. */
export interface TillDrawing {
  id: number
  method: DrawingMethod
  amount: string
  reason: string
  given_to: string
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

/** Spend that left through a till session — an expense, a commission payout
 *  or a paid stock buy. `method` is the channel it left through. */
export interface TillSpend {
  id: number
  kind: string
  name: string
  amount: string
  method: PaymentMethod
  method_label: string | null
  supplier_name: string
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

/** One till session — opened with cash, M-Pesa and card floats, closed with
 *  each channel's counted total. `*_in` is that channel's booking payments
 *  received in the window (refunds file as negative payments and never
 *  count through the till); `expected*` = float + in − channel
 *  drawings − channel spending; `over_short*` = counted
 *  − expected. */
export interface TillSession {
  id: number
  branch: number
  branch_name: string | null
  status: 'open' | 'closed'
  /** Id + name of the account the day's session opened under — the desk
   *  login on a shared front desk. */
  opened_by: number | null
  opened_by_name: string | null
  opened_at: string
  opening_float: string
  opening_mpesa: string
  opening_card: string
  note: string
  closed_by_name: string | null
  closed_at: string | null
  closing_count: string | null
  closing_mpesa: string | null
  closing_card: string | null
  closing_note: string
  drawings: TillDrawing[]
  /** Paid expenses, payouts and stock buys that left through the till. */
  spend: TillSpend[]
  /** All drawings combined, then each channel on its own. */
  drawings_total: string
  drawings_cash: string
  drawings_mpesa: string
  drawings_card: string
  /** Paid expenses that left the till — per channel (channel-less expenses
   *  and payouts drew from the cash drawer) plus the till total; `stock_out`
   *  is paid stock purchases, always drawn from the cash drawer. */
  expenses_total: string
  expenses_cash: string
  expenses_mpesa: string
  expenses_card: string
  stock_out: string
  /** Payments received during the session per channel, and how many there were. */
  cash_in: string
  cash_in_count: number
  mpesa_in: string
  mpesa_in_count: number
  card_in: string
  card_in_count: number
  /** Advance money collected inside the session — prepayment-flagged payments
   *  plus legacy deposits recorded in the window. A memo: it already sits
   *  inside the channel totals. */
  advance_in: string
  /** Client balances the session checked out still owing — guests who left
   *  unpaid in the window (a settled debt drops back off). */
  credit_due: string
  /** Credit balances settled inside the session — payments recorded after a
   *  stay's checkout (a completed stay takes no payments). A memo: the money
   *  already sits inside the channel totals, like `advance_in`. The per-
   *  channel fields split it by the method that collected it — the rest
   *  (voucher/balance legs) only shows in the lump. */
  credit_paid: string
  credit_paid_cash: string
  credit_paid_mpesa: string
  credit_paid_card: string
  /** Kiosk sales taken inside the session — real money, but held at the
   *  kiosk: it never passes through the till channels. */
  kiosk_in: string
  /** What each channel should hold: opening + payments in − channel drawings
   *  − channel spending. */
  expected: string
  expected_mpesa: string
  expected_card: string
  /** Counted − expected per channel (null while open or uncounted). */
  over_short: string | null
  over_short_mpesa: string | null
  over_short_card: string | null
  /** The session saw no room sales or transactions in its window — the
   *  manager may delete it. Hidden otherwise. */
  deletable: boolean
}

/** The live session's light status — what the desk gate polls (`null` = no
 *  open day). Skips the report numbers the full session carries. */
export interface TillStatus {
  id: number
  opened_by: number | null
  opened_by_name: string | null
  opened_at: string
  closed_at: string | null
}

/** A staff-pick member plus their share of the report window — `records`
 *  counts the report rows attributing to them and `contribution` the money
 *  they handled there (payments either direction, deposits, paid spend,
 *  till drawings and kiosk money). Printed reports turn the pair into the
 *  participant line under the title. */
export interface TillStaffMember extends EmployeeBrief {
  records: number
  contribution: string
}

export interface TillOpen {
  opening_float: number
  opening_mpesa?: number
  opening_card?: number
  note?: string
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export interface TillClose {
  closing_count: number
  closing_mpesa?: number | null
  closing_card?: number | null
  closing_note?: string
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

/** A session's typed-in fields — everything the report doesn't compute.
 *  Any receptionist can fix the opening set while the day is open; the branch
 *  manager may also correct the closing counts on a closed session. */
export interface TillEdit {
  opening_float?: number
  opening_mpesa?: number
  opening_card?: number
  note?: string
  closing_count?: number | null
  closing_mpesa?: number | null
  closing_card?: number | null
  closing_note?: string
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export interface TillDrawingRegister {
  method: DrawingMethod
  amount: number
  reason?: string
  given_to?: string
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export interface RoomPhotoEdit {
  /** New files to append, in order. */
  newPhotos?: File[]
  /** Existing photo ids to delete. */
  removeIds?: number[]
  /** "e:<photo id>" or "n:<new photo index>" — which picture becomes the main one. */
  mainToken?: string
}

export const ROOM_TYPES: { value: RoomType; label: string }[] = [
  { value: 'single', label: 'Single' },
  { value: 'double', label: 'Double' },
  { value: 'twin', label: 'Twin' },
  { value: 'queen', label: 'Queen' },
  { value: 'king', label: 'King' },
  { value: 'deluxe', label: 'Deluxe' },
  { value: 'executive', label: 'Executive' },
  { value: 'suite', label: 'Suite' },
  { value: 'family', label: 'Family' },
  { value: 'conference_hall', label: 'Conference Hall' },
]

export type ActivityCategory = 'cleaning' | 'maintenance' | 'renovation' | 'pest_control' | 'inspection' | 'setup' | 'other'

export const ACTIVITY_CATEGORIES: { value: ActivityCategory; label: string }[] = [
  { value: 'cleaning', label: 'Cleaning' },
  { value: 'maintenance', label: 'Maintenance & repairs' },
  { value: 'renovation', label: 'Renovation' },
  { value: 'pest_control', label: 'Pest control' },
  { value: 'inspection', label: 'Inspection' },
  { value: 'setup', label: 'Room setup' },
  { value: 'other', label: 'Other' },
]

/** Work logged on rooms — a cleaning, repair or setup job with the rooms it
 *  touched and its total price. Registered by the branch manager. */
export interface RoomActivity {
  id: number
  branch: number
  branch_name: string | null
  category: ActivityCategory
  category_label: string
  name: string
  description: string
  /** The rooms this activity affected. */
  rooms: number[]
  room_names: string[]
  /** Total price of the activity. */
  amount: string
  /** 'paid' doubles the activity as a branch expense; 'pending' is a plain record. */
  payment_status: PayStatus
  payment_status_label: string
  created_by_name: string | null
  created_at: string
}

export interface ActivityRegister {
  /** Company roles (Admin/IT Support) pick the branch — branch staff get their own. */
  branch?: number
  category: ActivityCategory
  name: string
  description?: string
  rooms: number[]
  amount: string
  /** 'paid' logs a 'Room activity' expense too; 'pending' (default) stays a plain record. */
  payment_status?: PayStatus
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export type ActivityEdit = Partial<ActivityRegister>

export type KioskCategory = 'drinks' | 'snacks' | 'food' | 'toiletries' | 'other'

export const KIOSK_CATEGORIES: { value: KioskCategory; label: string }[] = [
  { value: 'drinks', label: 'Drinks' },
  { value: 'snacks', label: 'Snacks' },
  { value: 'food', label: 'Food' },
  { value: 'toiletries', label: 'Toiletries' },
  { value: 'other', label: 'Other' },
]

/** An item the branch kiosk sells — `quantity` is the live stock level, only
 *  changed through stock movements (never edited directly). */
export interface KioskItem {
  id: number
  branch: number
  branch_name: string | null
  category: KioskCategory
  category_label: string
  name: string
  price: string
  image: string | null
  quantity: number
  created_by_name: string | null
  created_at: string
}

export interface KioskItemRegister {
  category: KioskCategory
  name: string
  price: string
}

export type KioskItemEdit = Partial<KioskItemRegister>

export type KioskMoveKind = 'in' | 'out'
export type KioskMoveReason = 'restock' | 'return' | 'sale' | 'damage' | 'correction' | 'other'

/** Manual stock-in reasons — sales stock out through the receipt flow instead. */
export const KIOSK_IN_REASONS: { value: KioskMoveReason; label: string }[] = [
  { value: 'restock', label: 'Restock' },
  { value: 'return', label: 'Return' },
  { value: 'correction', label: 'Correction' },
  { value: 'other', label: 'Other' },
]

/** Stock-out reasons — 'sale' sells through the receipts endpoint so a receipt is issued. */
export const KIOSK_OUT_REASONS: { value: KioskMoveReason; label: string }[] = [
  { value: 'sale', label: 'Sale' },
  { value: 'damage', label: 'Damage / loss' },
  { value: 'correction', label: 'Correction' },
  { value: 'other', label: 'Other' },
]

/** One row of the kiosk stock ledger — `receipt` links sale outs to their receipt. */
export interface KioskMovement {
  id: number
  item: number
  item_name: string
  kind: KioskMoveKind
  kind_label: string
  reason: KioskMoveReason
  reason_label: string
  quantity: number
  /** Unit price when recorded — the sale price on sales, the buying price on restocks. */
  unit_price: string | null
  /** Line total when recorded — sale and restock rows only. */
  amount: string | null
  receipt: number | null
  receipt_number: string | null
  purchase: number | null
  purchase_number: string | null
  balance_after: number
  note: string
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

export interface KioskMoveRegister {
  item: number
  kind: KioskMoveKind
  reason: KioskMoveReason
  quantity: number
  note?: string
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
}

export type KioskMethod = 'mpesa' | 'cash' | 'visa' | 'other'

export const KIOSK_METHODS: { value: KioskMethod; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'mpesa', label: 'M-Pesa' },
  { value: 'visa', label: 'Visa' },
  { value: 'other', label: 'Other' },
]

/** A kiosk sale — `lines` are the stock-out movements it wrote, one per item. */
export interface KioskReceipt {
  id: number
  number: string
  branch: number
  branch_name: string | null
  method: KioskMethod
  method_label: string
  total: string
  note: string
  lines: KioskMovement[]
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

export interface KioskSaleRegister {
  method: KioskMethod
  note?: string
  /** The serving staff member's 6-digit code — approves the sale and files it under their name. */
  staff_code?: string
  sale_lines: { item: number; quantity: number }[]
}

export type KioskPayStatus = 'paid' | 'partial' | 'unpaid'

export const KIOSK_PAY_STATUSES: { value: KioskPayStatus; label: string }[] = [
  { value: 'paid', label: 'Paid in full' },
  { value: 'partial', label: 'Part paid' },
  { value: 'unpaid', label: 'Not paid' },
]

/** A kiosk stock-in delivery — `lines` are the restock movements it wrote, one per item. */
export interface KioskPurchase {
  id: number
  number: string
  branch: number
  branch_name: string | null
  supplier_name: string
  supplier_phone: string
  payment_status: KioskPayStatus
  payment_status_label: string
  amount_paid: string
  total: string
  /** What the branch still owes the supplier (total − paid). */
  balance: string
  note: string
  lines: KioskMovement[]
  created_by: number | null
  created_by_name: string | null
  created_at: string
}

export interface KioskPurchaseRegister {
  supplier_name: string
  supplier_phone?: string
  payment_status: KioskPayStatus
  /** Only sent for part-paid deliveries — must sit between zero and the total. */
  amount_paid?: string
  note?: string
  /** 6-digit staff code approving the activity — required on a shared front-desk account. */
  staff_code?: string
  stock_lines: { item: number; quantity: number; unit_price: string }[]
}

/** Fired on window after a till mutation lands — the desk gate listens and
 *  re-checks `currentTill` right away instead of waiting on its 30s poll. */
export const TILL_CHANGED = 'haven:till-changed'

const signalTill = <T>(p: Promise<T>) =>
  p.then((d) => {
    window.dispatchEvent(new Event(TILL_CHANGED))
    return d
  })

export const bnb = {
  branches: share(() => api.get<Branch[]>('/bnb/branches/').then((r) => r.data), 120_000),
  registerBranch: (data: BranchRegister, photo: File | null) => {
    const form = new FormData()
    Object.entries(data).forEach(([k, v]) => form.append(k, v))
    if (photo) form.append('photo', photo)
    return api.post<Branch>('/bnb/branches/', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
  },
  /** `photo`: a File replaces the picture, `null` removes it, `undefined` keeps it. */
  updateBranch: (id: number, data: BranchEdit, photo?: File | null) => {
    if (photo instanceof File) {
      const form = new FormData()
      Object.entries(data).forEach(([k, v]) => v !== undefined && form.append(k, String(v)))
      form.append('photo', photo)
      return api.patch<Branch>(`/bnb/branches/${id}/`, form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
    }
    return api.patch<Branch>(`/bnb/branches/${id}/`, photo === null ? { ...data, photo: null } : data).then((r) => r.data)
  },
  deleteBranch: (id: number) => api.delete(`/bnb/branches/${id}/`),
  checkBranchCode: (code: string) =>
    api.get<{ code: string; available: boolean }>('/bnb/branches/code-check/', { params: { code } }).then((r) => r.data),

  /** The caller's own branch profile — details, payments and guest messaging.
   *  Admin/IT Support pass `branch` to read another branch's settings. */
  myBranch: share((params: { branch?: number } = {}) => api.get<BranchProfile>('/bnb/my-branch/', { params }).then((r) => r.data), 120_000),
  /** `photo`: a File replaces the picture, `null` removes it, `undefined` keeps it. */
  updateMyBranch: (data: BranchProfileEdit, photo?: File | null) => {
    if (photo instanceof File) {
      const form = new FormData()
      Object.entries(data).forEach(([k, v]) => v !== undefined && form.append(k, String(v)))
      form.append('photo', photo)
      return api.patch<BranchProfile>('/bnb/my-branch/', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
    }
    return api.patch<BranchProfile>('/bnb/my-branch/', photo === null ? { ...data, photo: null } : data).then((r) => r.data)
  },
  /** Push the branch's register to its Google Sheet now — the "Sync now" button. */
  syncMyBranchSheet: (branch?: number) =>
    api.post<SheetSyncStatus>('/bnb/my-branch/sheet-sync/', {}, { params: branch ? { branch } : {} }).then((r) => r.data),
  /** Manager approval for a report's paper trail — the branch manager's
   *  6-digit code; `branch` names the branch for company roles. Verified
   *  live — never parked in the offline outbox. */
  approveReport: (code: string, branch?: number) =>
    api.post<ReportApprovalResult>('/bnb/report-approval/', { code }, { params: branch ? { branch } : {}, __noQueue: true }).then((r) => r.data),

  /** `branch` scopes the list — company roles only; `scope: 'all'` reads every
   *  branch — managers and receptionists (the availability board). */
  rooms: share((params: { branch?: number; scope?: 'all' } = {}) => api.get<Room[]>('/bnb/rooms/', { params }).then((r) => r.data), 30_000),
  /** `photos` upload in order — the first file becomes the room's main image. */
  registerRoom: (data: RoomRegister, photos: File[]) => {
    const form = new FormData()
    Object.entries(data).forEach(([k, v]) => v !== undefined && v !== null && form.append(k, String(v)))
    photos.forEach((p) => form.append('new_photos', p))
    return api.post<Room>('/bnb/rooms/', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
  },
  updateRoom: (id: number, data: RoomEdit, photos: RoomPhotoEdit = {}) => {
    const extras: Record<string, string> = {}
    if (photos.removeIds?.length) extras.remove_photos = photos.removeIds.join(',')
    if (photos.mainToken) extras.main_photo = photos.mainToken
    if (photos.newPhotos?.length) {
      const form = new FormData()
      Object.entries({ ...data, ...extras }).forEach(([k, v]) => v !== undefined && form.append(k, String(v)))
      photos.newPhotos.forEach((p) => form.append('new_photos', p))
      return api.patch<Room>(`/bnb/rooms/${id}/`, form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
    }
    return api.patch<Room>(`/bnb/rooms/${id}/`, { ...data, ...extras }).then((r) => r.data)
  },
  deleteRoom: (id: number) => api.delete(`/bnb/rooms/${id}/`),

  /** `branch` scopes the list — company roles only. */
  roomActivities: share((params: { branch?: number } = {}) =>
    api.get<RoomActivity[]>('/bnb/room-activities/', { params }).then((r) => r.data), 15_000),
  registerActivity: (data: ActivityRegister) => api.post<RoomActivity>('/bnb/room-activities/', data).then((r) => r.data),
  updateActivity: (id: number, data: ActivityEdit) => api.patch<RoomActivity>(`/bnb/room-activities/${id}/`, data).then((r) => r.data),
  deleteActivity: (id: number) => api.delete(`/bnb/room-activities/${id}/`),

  /** `branch` scopes the list — company roles only. */
  packages: share((params: { branch?: number } = {}) => api.get<ExtraPackage[]>('/bnb/packages/', { params }).then((r) => r.data), 120_000),
  /** `image` is the package picture — optional. */
  registerPackage: (data: PackageRegister, image: File | null) => {
    const form = new FormData()
    Object.entries(data).forEach(([k, v]) => v !== undefined && form.append(k, String(v)))
    if (image) form.append('image', image)
    return api.post<ExtraPackage>('/bnb/packages/', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
  },
  /** `image`: a File replaces the picture, `null` removes it, `undefined` keeps it. */
  updatePackage: (id: number, data: PackageEdit, image?: File | null) => {
    if (image instanceof File) {
      const form = new FormData()
      Object.entries(data).forEach(([k, v]) => v !== undefined && form.append(k, String(v)))
      form.append('image', image)
      return api.patch<ExtraPackage>(`/bnb/packages/${id}/`, form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
    }
    return api.patch<ExtraPackage>(`/bnb/packages/${id}/`, image === null ? { ...data, image: null } : data).then((r) => r.data)
  },
  deletePackage: (id: number) => api.delete(`/bnb/packages/${id}/`),

  bookings: share((params: BookingQuery = {}) => api.get<Booking[]>('/bnb/bookings/', { params }).then((r) => r.data), 10_000),
  roomAccounts: share(() => api.get<RoomAccountRow[]>('/bnb/bookings/accounts/').then((r) => r.data), 15_000),
  clientRollup: share((params: { from?: string; to?: string; scope?: 'all'; branch?: number } = {}) =>
    api.get<ClientRollup>('/bnb/bookings/clients/', { params }).then((r) => r.data), 15_000),
  /** Payment corrections stamped inside `from`/`to` — reports list them beside
   *  the money so an edit doesn't move a payment between days unseen. */
  paymentCorrections: share((params: { branch?: number; from?: string; to?: string } = {}) =>
    api.get<PaymentCorrection[]>('/bnb/bookings/corrections/', { params }).then((r) => r.data), 15_000),
  /** KRA transaction codes on ledger records — merged client-side over the
   *  period's transactions (kind + record_id point at each ledger table). */
  kraCodes: share((params: { branch?: number; kind?: KraTxnKind } = {}) =>
    api.get<KraCode[]>('/bnb/kra-codes/', { params }).then((r) => r.data), 15_000),
  /** Attach or clear a transaction's KRA code — blank `code` clears it. */
  setKraCode: (data: KraCodeWrite) =>
    api.post<KraCode | ''>('/bnb/kra-codes/', data).then((r) => r.data || null),
  /** Edit a client's profile — fans out to their bookings — or suspend/reinstate them. */
  updateClient: (key: string, data: ClientProfileEdit) =>
    api.patch<ClientProfileResult>(`/bnb/clients/${encodeURIComponent(key)}/`, data).then((r) => r.data),
  /** Ask for a client's history to be wiped — their details stay; the branch
   *  manager (or the admin) approves. */
  clearClient: (key: string, reason: string) =>
    api.post<ClientClearRequest>(`/bnb/clients/${encodeURIComponent(key)}/clear/`, { reason }).then((r) => r.data),
  /** Withdraw a pending history-clear request — filed by mistake or no longer
   *  needed; the request stays on record as cancelled. */
  cancelClientClear: (key: string) =>
    api.delete<ClientClearRequest>(`/bnb/clients/${encodeURIComponent(key)}/clear/`).then((r) => r.data),
  /** Clear requests — company roles see every branch's; branch staff their own. */
  clientClearRequests: share((params: { status?: string } = {}) =>
    api.get<ClientClearRequest[]>('/bnb/client-clear-requests/', { params }).then((r) => r.data), 15_000),
  /** The manager's (or admin's) decision on a clear request — approving runs the wipe. */
  /** `branches` — admin only: the branch names the approval should wipe;
   *  omitted means the request's own branch. */
  decideClearRequest: (id: number, decision: 'approve' | 'decline', branches?: string[]) =>
    api.post<{ request: ClientClearRequest; deleted: number }>(
      `/bnb/client-clear-requests/${id}/${decision}/`,
      branches ? { branches } : {},
    ).then((r) => r.data),
  /** Advance-credit offers — `to`/`from` filter by client rollup key. */
  creditTransfers: share((params: { status?: string; to?: string; from?: string } = {}) =>
    api.get<CreditTransfer[]>('/bnb/credit-transfers/', { params }).then((r) => r.data), 15_000),
  /** The receiver takes the advance — the giver's deferred checkout runs. */
  acceptTransfer: (id: number) =>
    api.post<TransferAcceptResult>(`/bnb/credit-transfers/${id}/accept/`).then((r) => r.data),
  /** The receiver refuses — the giver keeps their stay and their money. */
  declineTransfer: (id: number) =>
    api.post<CreditTransfer>(`/bnb/credit-transfers/${id}/decline/`).then((r) => r.data),
  /** The desk pulls back a waiting offer. */
  cancelTransfer: (id: number) =>
    api.post<CreditTransfer>(`/bnb/credit-transfers/${id}/cancel/`).then((r) => r.data),
  /** Data reset — the admin's wipe tool. GET returns every group valid in the
   *  scope with its live row count; POST deletes the checked groups once
   *  `confirm` carries the branch name ('ALL' for the whole chain). */
  dataResetPreview: (params: { branch: number | 'all'; client?: string }) =>
    api.get<ResetPreview>('/bnb/data-reset/', { params }).then((r) => r.data),
  /** A confirmed wipe never queues for offline replay — it must run now or fail. */
  dataReset: (data: { branch: number | 'all'; groups: ResetGroup[]; client?: string; confirm: string }) =>
    api.post<ResetResult>('/bnb/data-reset/', data, { __noQueue: true }).then((r) => r.data),
  registerBooking: (data: BookingRegister) => api.post<Booking>('/bnb/bookings/', data).then((r) => r.data),
  /** Edit a booking's own fields — the agreed `rate` rebuilds its bill. */
  updateBooking: (id: number, data: BookingEdit) =>
    api.patch<Booking>(`/bnb/bookings/${id}/`, data).then((r) => r.data),
  /** Check a reservation's guest in — `amount`/`method` collect money on
   *  arrival in the same call, 'later' leaves a pay-later marker. */
  checkinBooking: (id: number, data?: CheckinRequest) =>
    api.post<CheckinResult>(`/bnb/bookings/${id}/checkin/`, data ?? {}).then((r) => r.data),
  /** Check a guest out — `settle` decides what happens to advance held:
   *  'refund' hands it back through `method`, the default 'keep' holds it as
   *  client credit — an advance voucher they redeem on their next stay.
   *  Either way the stay reprices to the nights slept. */
  checkoutBooking: (id: number, data?: CheckoutRequest) =>
    api.post<Booking>(`/bnb/bookings/${id}/checkout/`, data ?? {}).then((r) => r.data),
  /** Undo a mistaken checkout — the stay reopens on its original span. Only
   *  the room's last client can return: once the room is reallocated the
   *  server refuses, and the desk sees the button locked before that. */
  recheckinBooking: (id: number, data?: { staff_code?: string }) =>
    api.post<Booking>(`/bnb/bookings/${id}/recheckin/`, data ?? {}).then((r) => r.data),
  /** A client's outstanding house-held credit — by rollup key, so a check-in
   *  can look it up before the client's booking exists. */
  clientCredit: (key: string) =>
    api.get<ClientCredit>('/bnb/bookings/client-credit/', { params: { key } }).then((r) => r.data),
  /** Spend the client's outstanding credit on a booking — every unredeemed
   *  voucher on their rollup key settles onto the bill. `amount` caps how
   *  much of the credit spends — a part-settle leaves the rest held. */
  redeemCredit: (id: number, data?: { staff_code?: string; amount?: number }) =>
    api.post<RedeemCreditResult>(`/bnb/bookings/${id}/redeem-credit/`, data ?? {}).then((r) => r.data),
  /** The guest stayed on past checkout — the advance held pays for it;
   *  pushes `end` out to the next checkout boundary it can cover. `credit`
   *  keeps a guest whose advance can't reach it in house on account. */
  proceedBooking: (id: number, data?: ProceedRequest) =>
    api.post<Booking>(`/bnb/bookings/${id}/proceed/`, data ?? {}).then((r) => r.data),
  cancelBooking: (id: number, data?: CancelRequest) =>
    api.post<Booking>(`/bnb/bookings/${id}/cancel/`, data).then((r) => r.data),
  /** Move a live stay to another room — `option` settles the price difference on the unused nights. */
  changeRoom: (id: number, data: RoomChangeRequest) =>
    api.post<RoomChangeResult>(`/bnb/bookings/${id}/change-room/`, data).then((r) => r.data),
  /** Convert a live day rest into a checked-in stay — reprice to `nights` at
   *  the agreed `rate` on the kept or swapped room; the top-up collects at once. */
  convertStay: (id: number, data: ConvertStayRequest) =>
    api.post<ConvertStayResult>(`/bnb/bookings/${id}/convert/`, data).then((r) => r.data),
  /** Top up a live stay — `extend_nights` also buys extra nights on the same room. */
  payBooking: (id: number, data: PayRequest) =>
    api.post<PayResult>(`/bnb/bookings/${id}/pay/`, data).then((r) => r.data),
  /** Correct a recorded payment — `reason` is required and lands on the audit row. */
  editPayment: (id: number, data: PaymentEdit) =>
    api.post<PaymentEditResult>(`/bnb/bookings/${id}/edit-payment/`, data).then((r) => r.data),
  /** Null a recorded payment — manager only. The row stops counting as money:
   *  nights it extended pull back off the checkout, and a settled balance
   *  re-opens (the stay goes back out on credit). */
  voidPayment: (id: number, data: PaymentVoid) =>
    api.post<PaymentVoidResult>(`/bnb/bookings/${id}/void-payment/`, data).then((r) => r.data),
  /** Sell an extra package on a live stay — `method` collects the price on the spot. */
  addPackage: (id: number, data: AddPackageRequest) =>
    api.post<AddPackageResult>(`/bnb/bookings/${id}/add-package/`, data).then((r) => r.data),
  /** Take a sold package off a booking — the snapshot row drops off the bill. */
  removePackage: (id: number, packageId: number, staffCode?: string) =>
    api.post<RemovePackageResult>(`/bnb/bookings/${id}/remove-package/`, { package: packageId, staff_code: staffCode }).then((r) => r.data),

  referrals: share((params: RangeQuery & { limit?: number; branch?: number; redeemed_from?: string; redeemed_to?: string } = {}) =>
    api.get<Referral[]>('/bnb/referrals/', { params }).then((r) => r.data), 15_000),
  /** Correct the referrer's details or settle the voucher's agreed amount —
   *  `commission_override` null returns it to automatic room pricing. */
  updateReferral: (id: number, data: { referrer_name?: string; referrer_phone?: string; commission_override?: number | null; note?: string }) =>
    api.patch<Referral>(`/bnb/referrals/${id}/`, data).then((r) => r.data),
  /** Hand over the gift voucher — the referral must have matured (client paid). */
  redeemReferral: (id: number) => api.post<Referral>(`/bnb/referrals/${id}/redeem/`).then((r) => r.data),
  /** Pay the referrer their matured commission — recorded as a
   *  commission expense on the open till, through the chosen method. */
  payReferral: (id: number, data: { amount: number; method: ExpenseMethod }) =>
    api.post<Referral>(`/bnb/referrals/${id}/pay/`, data).then((r) => r.data),

  tickets: share((params: TicketQuery = {}) => api.get<Ticket[]>('/bnb/tickets/', { params }).then((r) => r.data), 15_000),
  ticketStaff: share(() => api.get<StaffChoice[]>('/bnb/tickets/staff/').then((r) => r.data), 120_000),
  /** `files` are photos, videos or documents to attach (max 10, 10 MB each). */
  registerTicket: (data: TicketRegister, files: File[]) => {
    const form = new FormData()
    Object.entries(data).forEach(([k, v]) => v !== undefined && v !== null && v !== '' && form.append(k, String(v)))
    files.forEach((f) => form.append('new_files', f))
    return api.post<Ticket>('/bnb/tickets/', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
  },
  /** `files.newFiles` upload in order; `files.removeIds` deletes existing attachments. */
  updateTicket: (id: number, data: TicketEdit, files: { newFiles?: File[]; removeIds?: number[] } = {}) => {
    const extras: Record<string, string> = {}
    if (files.removeIds?.length) extras.remove_files = files.removeIds.join(',')
    if (files.newFiles?.length) {
      const form = new FormData()
      Object.entries({ ...data, ...extras }).forEach(([k, v]) =>
        v !== undefined && v !== null && form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v)),
      )
      files.newFiles.forEach((f) => form.append('new_files', f))
      return api.patch<Ticket>(`/bnb/tickets/${id}/`, form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
    }
    return api.patch<Ticket>(`/bnb/tickets/${id}/`, { ...data, ...extras }).then((r) => r.data)
  },
  deleteTicket: (id: number) => api.delete(`/bnb/tickets/${id}/`),

  /** Suppliers/payees for autocomplete — registered by expense and stock records. */
  suppliers: share(() => api.get<Supplier[]>('/bnb/suppliers/').then((r) => r.data), 120_000),

  /** `branch` scopes the list — company roles only. */
  expenses: share((params: RangeQuery & { branch?: number; limit?: number } = {}) => api.get<Expense[]>('/bnb/expenses/', { params }).then((r) => r.data), 15_000),
  registerExpense: (data: ExpenseRegister) => api.post<Expense>('/bnb/expenses/', data).then((r) => r.data),
  updateExpense: (id: number, data: ExpenseEdit) => api.patch<Expense>(`/bnb/expenses/${id}/`, data).then((r) => r.data),
  deleteExpense: (id: number) => api.delete(`/bnb/expenses/${id}/`),

  /** `branch` scopes the list — company roles only. */
  purchases: share((params: RangeQuery & { branch?: number; limit?: number } = {}) => api.get<StockPurchase[]>('/bnb/stock-purchases/', { params }).then((r) => r.data), 15_000),
  registerPurchase: (data: StockPurchaseRegister) => api.post<StockPurchase>('/bnb/stock-purchases/', data).then((r) => r.data),
  updatePurchase: (id: number, data: StockPurchaseEdit) => api.patch<StockPurchase>(`/bnb/stock-purchases/${id}/`, data).then((r) => r.data),
  deletePurchase: (id: number) => api.delete(`/bnb/stock-purchases/${id}/`),

  /** `open: '1'` returns just the live session — the popups that only check
   *  the till gate skip the whole session history this way. */
  tills: share((params: RangeQuery & { open?: '1'; limit?: number; branch?: number } = {}) =>
    api.get<TillSession[]>('/bnb/tills/', { params }).then((r) => r.data), 15_000),
  /** Start the branch's day session with a starting float. */
  openTill: (data: TillOpen) => signalTill(api.post<TillSession>('/bnb/tills/open/', data).then((r) => r.data)),
  /** End the day with each channel's counted total — only once the closing
   *  time set in branch settings is reached (the manager may end it early). */
  closeTill: (id: number, data: TillClose) => signalTill(api.post<TillSession>(`/bnb/tills/${id}/close/`, data).then((r) => r.data)),
  /** Correct a session's input figures — opening balances/note for any
   *  receptionist while the day is open, closing counts too for the branch
   *  manager on a closed session. */
  editTill: (id: number, data: TillEdit) => signalTill(api.patch<TillSession>(`/bnb/tills/${id}/`, data).then((r) => r.data)),
  /** Delete a session that saw no room sales or transactions — manager only. */
  deleteTill: (id: number) => signalTill(api.delete(`/bnb/tills/${id}/`)),
  /** The branch's open day session as a light status (null = closed) — polled by the desk gate. */
  currentTill: share(() => api.get<TillStatus | null>('/bnb/tills/current/').then((r) => r.data)),
  /** The members a report's staff filter can pick — every record files under
   *  the member whose staff code approved it, so shared desks don't appear.
   *  `session` narrows the list to who actually filed inside that session;
   *  `from`/`to` bound it to a report window instead ('All sessions'). */
  tillStaff: share((params: { branch?: number; session?: number; from?: string; to?: string } = {}) =>
    api.get<TillStaffMember[]>('/bnb/tills/staff/', { params }).then((r) => r.data), 60_000),
  /** Register cash drawn from an open till. */
  registerDrawing: (id: number, data: TillDrawingRegister) =>
    api.post<TillDrawing>(`/bnb/tills/${id}/drawings/`, data).then((r) => r.data),
  /** Register a batch of drawings — one entry per channel, saved atomically. */
  registerDrawings: (id: number, data: TillDrawingRegister[]) =>
    api.post<TillDrawing[]>(`/bnb/tills/${id}/drawings/`, data).then((r) => r.data),

  kioskItems: share(() => api.get<KioskItem[]>('/bnb/kiosk-items/').then((r) => r.data), 15_000),
  /** `image` is the item picture — optional. */
  registerKioskItem: (data: KioskItemRegister, image: File | null) => {
    const form = new FormData()
    Object.entries(data).forEach(([k, v]) => form.append(k, String(v)))
    if (image) form.append('image', image)
    return api.post<KioskItem>('/bnb/kiosk-items/', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
  },
  /** `image`: a File replaces the picture, `null` removes it, `undefined` keeps it. */
  updateKioskItem: (id: number, data: KioskItemEdit, image?: File | null) => {
    if (image instanceof File) {
      const form = new FormData()
      Object.entries(data).forEach(([k, v]) => v !== undefined && form.append(k, String(v)))
      form.append('image', image)
      return api.patch<KioskItem>(`/bnb/kiosk-items/${id}/`, form, { headers: { 'Content-Type': 'multipart/form-data' } }).then((r) => r.data)
    }
    return api.patch<KioskItem>(`/bnb/kiosk-items/${id}/`, image === null ? { ...data, image: null } : data).then((r) => r.data)
  },
  deleteKioskItem: (id: number) => api.delete(`/bnb/kiosk-items/${id}/`),

  /** The kiosk stock ledger — `item`, `kind` and `reason` filter server-side. */
  kioskMovements: share((params: RangeQuery & { item?: number; kind?: KioskMoveKind; reason?: string; limit?: number } = {}) =>
    api.get<KioskMovement[]>('/bnb/kiosk-movements/', { params }).then((r) => r.data), 15_000),
  /** A manual stock adjustment — a restock or a non-sale stock out. */
  moveKioskStock: (data: KioskMoveRegister) => api.post<KioskMovement>('/bnb/kiosk-movements/', data).then((r) => r.data),

  kioskReceipts: share((params: RangeQuery & { branch?: number } = {}) => api.get<KioskReceipt[]>('/bnb/kiosk-receipts/', { params }).then((r) => r.data), 15_000),
  /** Record a kiosk sale — issues a receipt and stocks the lines out atomically. */
  sellKiosk: (data: KioskSaleRegister) => api.post<KioskReceipt>('/bnb/kiosk-receipts/', data).then((r) => r.data),

  kioskPurchases: share((params: RangeQuery & { branch?: number } = {}) => api.get<KioskPurchase[]>('/bnb/kiosk-purchases/', { params }).then((r) => r.data), 15_000),
  /** Record a supplier stock-in — writes restock ledger lines, lifts stock levels
   *  and remembers the supplier for autocomplete, all atomically. */
  buyKioskStock: (data: KioskPurchaseRegister) => api.post<KioskPurchase>('/bnb/kiosk-purchases/', data).then((r) => r.data),
}

/** The caller's branch profile, or null for company roles without a branch
 *  context (or when the read fails) — a null profile leaves every payment
 *  channel visible. Pass `branch` when a company report is scoped to one. */
export function useBranchProfile(branch?: number) {
  return useApi(() => bnb.myBranch(branch ? { branch } : {}).catch(() => null), [branch])
}

export const BNB_PAGE_SLUGS = ['']
