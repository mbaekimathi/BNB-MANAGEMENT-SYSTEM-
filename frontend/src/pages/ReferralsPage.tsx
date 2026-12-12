import { AnimatePresence, motion } from 'framer-motion'
import { Award, BadgeCheck, BedDouble, Building2, CalendarClock, Check, Gift, Hourglass, Pencil, Phone, RefreshCw, Search, StickyNote, UserPlus } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Button, Empty, ErrorNote, Flash, Input, Loading, PageHeader, Panel, Pill, Stat, type Tone } from '../components/hr/ui'
import { PhoneInput } from '../components/hr/PhoneInput'
import { parseApiError, type Employee } from '../lib/api'
import { bnb, clientKeyOf, type Referral, type ReferralMaturity } from '../lib/bnb'
import { formatDate, formatMoney, useApi } from '../lib/hr'
import { clientPath, homePath } from '../lib/roles'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'
import { Dialog, DialogFooter } from './accounts/Dialog'
import { referrerDest } from './accounts/reportTools'
import ReferrerPortal from './accounts/ReferrerPortal'

const MATURITY_TONE: Record<ReferralMaturity, Tone> = { partial: 'amber', matured: 'green', void: 'red' }

const fmtDT = (iso: string) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()

/** Referral pipeline: who sent a new client, whether the reward matured, and voucher redemption. */
export default function ReferralsPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const { data, error, loading, reload, setData } = useApi(() => bnb.referrals({ limit: 500 }))
  /** ?highlight=<referral id> — a deep link (e.g. from the client report) scrolls
   *  to that voucher's row and rings it. */
  const [params] = useSearchParams()
  const highlight = Number(params.get('highlight'))
  /** …/referrals/<key> — a referrer's own page keyed like the clients rollup
   *  (`ph:`/`nm:`), opened by clicking their name on a voucher row. */
  const { '*': rest = '' } = useParams()
  const rkey = rest.split('/').find((s) => /^(ph|nm):/.test(s))
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(0)
  const [flash, setFlash] = useState({ text: '', bad: false })
  // The edit dialog — corrects the referrer and settles the voucher's agreed amount.
  const [edit, setEdit] = useState<Referral | null>(null)
  const [eName, setEName] = useState('')
  const [ePhone, setEPhone] = useState('')
  const [eComm, setEComm] = useState('')
  const [eNote, setENote] = useState('')
  const [eErr, setEErr] = useState('')
  const [eBusy, setEBusy] = useState(false)

  const match = (r: Referral) =>
    !q || `${r.referrer_name} ${r.referrer_phone} ${r.guest_name} ${r.guest_phone} ${r.voucher_code} ${r.note}`.toLowerCase().includes(q.toLowerCase())
  const list = (data ?? []).filter(match)
  const th = `px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider ${t.muted}`

  const matured = (data ?? []).filter((r) => r.maturity === 'matured').length
  const partial = (data ?? []).filter((r) => r.maturity === 'partial').length
  const redeemed = (data ?? []).filter((r) => r.redeemed_at).length

  // A referrer's own page — every voucher they earned and the payouts handed
  // to them.
  if (rkey) {
    return (
      <ReferrerPortal
        t={t} me={me} rkey={rkey} branch={me.branch ?? undefined}
        back={`${homePath(me)}/referrals`} backLabel="Vouchers"
      />
    )
  }

  async function redeem(r: Referral) {
    setBusy(r.id)
    setFlash({ text: '', bad: false })
    try {
      const next = await bnb.redeemReferral(r.id)
      setData((l) => l?.map((x) => (x.id === r.id ? next : x)) ?? null)
      setFlash({ text: `${next.voucher_code} redeemed — hand ${next.referrer_name} their ${formatMoney(next.commission)} gift voucher.`, bad: false })
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
    } finally {
      setBusy(0)
    }
  }

  const openEdit = (r: Referral) => {
    setEdit(r)
    setEName(r.referrer_name)
    setEPhone(r.referrer_phone)
    setEComm(r.commission_override ?? '')
    setENote(r.note)
    setEErr('')
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault()
    if (!edit) return
    if (eComm.trim() && !(Number(eComm) >= 0)) return setEErr('Enter a valid commission amount.')
    setEBusy(true)
    setEErr('')
    try {
      const next = await bnb.updateReferral(edit.id, {
        referrer_name: eName.trim(),
        referrer_phone: ePhone.trim(),
        commission_override: eComm.trim() === '' ? null : Number(eComm),
        note: eNote.trim(),
      })
      setData((l) => l?.map((x) => (x.id === edit.id ? next : x)) ?? null)
      setEdit(null)
      setFlash({ text: `${next.voucher_code} updated — it pays ${formatMoney(next.commission)}.`, bad: false })
    } catch (err) {
      setEErr(parseApiError(err).message)
    } finally {
      setEBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        t={t}
        icon={item.icon}
        title={item.label}
        text={item.description}
        actions={
          <Button t={t} variant="ghost" onClick={reload}>
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
        }
      />

      {!me.branch ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there are no referrals to show. Ask your manager or IT support to allocate you."
          />
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <Stat t={t} i={0} icon={UserPlus} label="Referrals" value={data ? data.length : '—'} />
            <Stat t={t} i={1} icon={BadgeCheck} label="Matured" value={data ? matured : '—'} hint="paid in full — voucher ready" />
            <Stat t={t} i={2} icon={Hourglass} label="Part matured" value={data ? partial : '—'} hint="days still unpaid" />
            <Stat t={t} i={3} icon={Gift} label="Vouchers redeemed" value={data ? redeemed : '—'} />
          </div>

          <div className="relative sm:max-w-xs">
            <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search referrer, client or voucher"
              className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
            />
          </div>

          <Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />

          {error ? (
            <ErrorNote t={t} message={error} onRetry={reload} />
          ) : loading && !data ? (
            <Panel t={t}><Loading t={t} /></Panel>
          ) : (
            <Panel t={t} title="Referrals" actions={<Pill tone="blue">{list.length}</Pill>}>
              {!list.length ? (
                <Empty
                  t={t}
                  icon={Gift}
                  title={data?.length ? 'No referrals match your search' : 'No referrals yet'}
                  text={data?.length ? 'Try a different search.' : 'When a new client names who sent them on Register client, the referral and its gift voucher appear here.'}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[62rem] table-fixed border-collapse">
                    <thead>
                      <tr className={`border-b ${t.sidebarDivider}`}>
                        <th className={`w-[24%] ${th}`}>Referrer</th>
                        <th className={`w-[24%] ${th}`}>New client</th>
                        <th className={`w-[13%] ${th}`}>Maturity</th>
                        <th className={`w-[15%] ${th}`}>Voucher</th>
                        <th className={`w-[14%] ${th}`}>Paid</th>
                        <th className={`${th} text-right`}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      <AnimatePresence initial={false}>
                        {list.map((r, i) => (
                          <ReferralRow key={r.id} t={t} me={me} r={r} i={i} busy={busy === r.id} highlight={r.id === highlight} onRedeem={() => void redeem(r)} onEdit={() => openEdit(r)} />
                        ))}
                      </AnimatePresence>
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          )}
        </>
      )}

      <AnimatePresence>
        {edit && (
          <Dialog
            t={t} icon={Gift} title={`Edit referral · ${edit.voucher_code}`}
            text={`${edit.referrer_name || 'The referrer'} sent ${edit.guest_name}`}
            onClose={() => setEdit(null)} onSubmit={(e) => void saveEdit(e)}
            footer={<DialogFooter t={t} message={eErr} onClose={() => setEdit(null)} busy={eBusy} submitLabel="Save changes" />}
          >
            <div className="space-y-4 px-5 py-5">
              <Input t={t} label="Referrer's name" value={eName} onChange={(e) => setEName(e.target.value.toUpperCase())} placeholder="e.g. JANE MWANGI" autoComplete="off" />
              <PhoneInput t={t} label="Referrer's phone" value={ePhone} onChange={setEPhone} />
              <Input
                t={t} label="Commission per day" type="number" min={0} step="0.01"
                value={eComm} onChange={(e) => setEComm(e.target.value)}
                placeholder={edit.commission_per_day}
              />
              <p className={`text-[11px] leading-snug ${t.muted}`}>
                Blank prices the voucher automatically — the room's per-day commission × billed days.
                {edit.commission_override == null && <> It currently pays <b>{formatMoney(edit.commission_per_day)}</b>/day ({formatMoney(edit.commission)} over {edit.days_total}) that way.</>}
              </p>
              <Input
                t={t} label="Note (optional)"
                value={eNote} onChange={(e) => setENote(e.target.value)}
                placeholder="e.g. voucher agreed at the desk" autoComplete="off" maxLength={200}
              />
            </div>
          </Dialog>
        )}
      </AnimatePresence>
    </div>
  )
}

/** One referral row — referrer, the client they sent, maturity and voucher redemption. */
function ReferralRow({ t, me, r, i, busy, highlight, onRedeem, onEdit }: { t: WorkspaceTheme; me: Employee; r: Referral; i: number; busy: boolean; highlight?: boolean; onRedeem: () => void; onEdit: () => void }) {
  const canRedeem = r.maturity === 'matured' && !r.redeemed_at
  const rowRef = useRef<HTMLTableRowElement>(null)
  useEffect(() => {
    if (highlight) rowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlight])
  return (
    <motion.tr
      ref={rowRef}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
      className={`border-b transition-colors last:border-b-0 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] ${t.sidebarDivider} ${
        highlight ? 'bg-fuchsia-500/[0.08] outline-2 -outline-offset-2 outline-fuchsia-400/60 dark:bg-fuchsia-400/10' : ''
      }`}
    >
      <td className="max-w-0 px-3 py-3 align-top">
        <div className="flex min-w-0 items-center gap-3">
          <span className={`grid size-9 shrink-0 place-items-center text-xs font-bold ${t.radius} ${t.iconBox}`}>
            {initials(r.referrer_name)}
          </span>
          <div className="min-w-0">
            {(() => {
              const to = referrerDest(me, r)
              return to ? (
                <Link to={to} title="Open referrer's page" className="block truncate text-sm font-semibold underline-offset-2 hover:underline">
                  {r.referrer_name}
                </Link>
              ) : (
                <p className="truncate text-sm font-semibold">{r.referrer_name}</p>
              )
            })()}
            <p className={`truncate text-xs ${t.muted}`}><Phone className="mr-1 inline size-3" />{r.referrer_phone}</p>
            {!!r.note?.trim() && (
              <p className={`mt-0.5 truncate text-xs ${t.muted}`} title={r.note}>
                <StickyNote className="mr-1 inline size-3" />{r.note}
              </p>
            )}
          </div>
        </div>
      </td>
      <td className="px-3 py-3 align-top text-xs">
        <Link
          to={`${clientPath(me)}/${encodeURIComponent(clientKeyOf({ name: r.guest_name, phone: r.guest_phone, email: '', id_number: '' }))}`}
          title="Open client portal"
          className="block truncate text-sm font-semibold underline-offset-2 hover:underline"
        >
          {r.guest_name}
        </Link>
        <p className={`mt-0.5 truncate ${t.muted}`}>
          <BedDouble className="mr-1 inline size-3" />{r.room_name ?? 'Room'} · {r.booking_status_label}
        </p>
      </td>
      <td className="px-3 py-3 align-top">
        <Pill tone={MATURITY_TONE[r.maturity]}>{r.maturity_label}</Pill>
      </td>
      <td className="px-3 py-3 align-top text-xs">
        <p className="font-semibold tabular-nums">{r.voucher_code}</p>
        <p className="font-medium">
          {formatMoney(r.commission)}
          <span className={`ml-1 text-[10px] font-normal uppercase tracking-wide ${t.muted}`}>
            {r.commission_override != null ? 'agreed' : 'auto'}
          </span>
        </p>
        <p className={`mt-0.5 ${t.muted}`}>
          {formatMoney(r.matured)} matured · {Number(r.days_matured)} of {r.days_total} days
        </p>
        {r.redeemed_at ? (
          <p className={`mt-0.5 ${t.muted}`}>
            <Check className="mr-1 inline size-3" />Redeemed {formatDate(r.redeemed_at)}
            {r.redeemed_by_name ? ` · ${r.redeemed_by_name}` : ''}
          </p>
        ) : (
          <p className={`mt-0.5 ${t.muted}`}>Not redeemed</p>
        )}
      </td>
      <td className="px-3 py-3 align-top text-xs">
        <p className="font-medium">{formatMoney(r.paid)}</p>
        <p className={`mt-0.5 ${t.muted}`}>of {formatMoney(r.billed)} billed</p>
        <p className={`mt-0.5 ${t.muted}`}><CalendarClock className="mr-1 inline size-3" />{fmtDT(r.created_at)}</p>
      </td>
      <td className="px-3 py-3 align-top">
        <div className="flex items-center justify-end gap-2">
          {r.redeemed_at ? (
            <Pill tone="blue"><Award className="mr-1 inline size-3" />Redeemed</Pill>
          ) : (
            <>
              <Button t={t} variant="ghost" onClick={onEdit}>
                <Pencil className="size-3.5" /> Edit
              </Button>
              <Button t={t} busy={busy} disabled={!canRedeem} onClick={onRedeem}>
                <Gift className="size-3.5" /> Redeem voucher
              </Button>
            </>
          )}
        </div>
        {r.maturity !== 'matured' && !r.redeemed_at && (
          <p className={`mt-1.5 text-right text-[10px] ${t.muted}`}>
            {r.maturity === 'void' ? 'Booking cancelled — no voucher' : 'Redeems once the client pays the room bill in full'}
          </p>
        )}
      </td>
    </motion.tr>
  )
}
