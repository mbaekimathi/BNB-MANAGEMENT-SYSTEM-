export { localDigits, phoneComplete } from '../../lib/countries'
import type { Booking, Room } from '../../lib/bnb'

export const digits = (v: string) => v.replace(/\D/g, '')
/** The last 9 digits — identifies a local number across +254 and 07 formats alike. */
export const tail9ish = (v: string) => digits(v).slice(-9)

/** `datetime-local` value for a Date, in the browser's timezone. */
export const localDT = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)

export const fmtD = (d: Date | string) => new Date(d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
export const fmtDT = (d: Date | string) => new Date(d).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const endOfDay = (now: number) => {
  const d = new Date(now)
  d.setHours(23, 59, 59, 999)
  return d.getTime()
}

/** A room is vacant when it's active and no occupied or reserved booking holds it. */
export const freeRooms = (rooms: Room[], bookings: Booking[]) => {
  const held = new Set(bookings.filter((b) => b.status === 'occupied' || b.status === 'reserved').map((b) => b.room))
  return rooms.filter((r) => r.status === 'active' && !held.has(r.id))
}

/** Occupied stays ending by close of today, soonest first — the check-out list. */
export const dueCheckOuts = (bookings: Booking[], now: number) =>
  bookings
    .filter((b) => b.status === 'occupied' && new Date(b.end).getTime() <= endOfDay(now))
    .sort((a, b) => a.end.localeCompare(b.end))

/** Everyone currently in house — occupied stays sorted by room name. */
export const inHouse = (bookings: Booking[]) =>
  bookings
    .filter((b) => b.status === 'occupied')
    .sort((a, b) => (a.room_name ?? '').localeCompare(b.room_name ?? '', undefined, { numeric: true }))
