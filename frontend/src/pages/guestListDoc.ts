import type { Employee } from '../lib/api'
import type { Booking } from '../lib/bnb'
import { formatMoney } from '../lib/hr'
import { companyOf, escHtml, mono, participantsOf, shareText, stamp } from './accounts/reportDoc'

/** What the payment column reads for a booking on a printed guest list. */
const payText = (b: Booking) => {
  const balance = Math.max(0, Number(b.balance))
  if (balance <= 0) return 'Paid'
  return Number(b.paid) > 0 || Number(b.deposit) > 0
    ? `Partial · balance ${formatMoney(balance)}`
    : `Not paid · ${formatMoney(balance)}`
}

/** Print a plain numbered table of guests — name, phone, room, the stay
 *  window and the payment position — behind the branch letterhead. Each
 *  board names its own window column ('Stay', 'Session', 'Checkout due')
 *  and renders it through `windowText`, so one helper serves every list. */
export async function printGuestList(doc: {
  title: string
  me?: Employee
  bookings: Booking[]
  windowHead: string
  windowText: (b: Booking) => string
}) {
  const c = await companyOf(doc.me)
  const generated = stamp()
  const prepared = doc.me ? `by ${doc.me.full_name} · ${doc.me.role_label}` : ''
  /** The list's participants — the members behind the listed bookings' money
   *  (registration deposits plus every live payment leg), each with their
   *  share, printed bold under the title like every other report. */
  const crew = participantsOf(
    doc.bookings.flatMap((b) => [
      [b.created_by_name, Number(b.deposit ?? 0)] as const,
      ...(b.payments ?? []).filter((p) => !p.voided_at).map((p) => [p.created_by_name, Number(p.amount)] as const),
    ]),
  )

  const rows = doc.bookings.map((b, i) => `
    <tr>
      <td class="gl-num">${i + 1}</td>
      <td>
        <p class="gl-name">${escHtml(b.guest_name)}</p>
        ${(b.companions?.length ?? 0) > 0 ? `<p class="gl-sub">with ${escHtml(b.companions.map((x) => x.name).join(', '))}</p>` : ''}
      </td>
      <td>${escHtml(b.guest_phone || '—')}</td>
      <td>
        ${escHtml(b.room_name ?? 'Not allocated')}
        <p class="gl-sub">${b.guests} ${b.guests === 1 ? 'guest' : 'guests'}</p>
      </td>
      <td>${escHtml(doc.windowText(b))}</td>
      <td class="${Math.max(0, Number(b.balance)) > 0 ? 'gl-due' : ''}">${escHtml(payText(b))}</td>
    </tr>`).join('')

  let host = document.getElementById('report-print')
  if (!host) {
    host = document.createElement('div')
    host.id = 'report-print'
    document.body.appendChild(host)
  }
  host.innerHTML = `
    <header class="rp-head">
      <div class="rp-brand">
        ${c.photo
          ? `<img class="rp-logo" src="${escHtml(c.photo)}" alt="" />`
          : `<span class="rp-logo rp-mono">${escHtml(mono(c.name) || 'HS')}</span>`}
        <div>
          <p class="rp-company">${escHtml(c.name)}</p>
          ${c.contact ? `<p class="rp-contact">${escHtml(c.contact)}</p>` : ''}
        </div>
      </div>
      <div class="rp-meta">
        <p class="rp-title">${escHtml(doc.title)}</p>
        ${crew.length ? `<p class="rp-crew">Participants — ${crew.map((p) => `<b>${escHtml(p.name)} ${shareText(p.pct)}</b>`).join(' · ')}</p>` : ''}
        <p class="rp-sub">${doc.bookings.length} ${doc.bookings.length === 1 ? 'client' : 'clients'} · live list</p>
        <p class="rp-sub">Generated ${escHtml(generated)}${prepared ? ` · ${escHtml(prepared)}` : ''}</p>
      </div>
    </header>
    <div class="rp-rule"></div>
    <table class="gl-table">
      <thead>
        <tr>
          <th>#</th><th>Guest</th><th>Phone</th><th>Room</th><th>${escHtml(doc.windowHead)}</th><th>Payment</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <footer class="rp-foot">
      <span>${escHtml(c.name)}${c.code ? ` · Branch ${escHtml(c.code)}` : ''}</span>
      <span>Haven Stays · Generated ${escHtml(generated)}</span>
    </footer>`

  const htmlEl = document.documentElement
  const dark = htmlEl.classList.contains('dark')
  const restore = () => {
    if (dark) htmlEl.classList.add('dark')
    window.removeEventListener('afterprint', restore)
  }
  window.addEventListener('afterprint', restore)
  if (dark) htmlEl.classList.remove('dark')
  window.print()
}
