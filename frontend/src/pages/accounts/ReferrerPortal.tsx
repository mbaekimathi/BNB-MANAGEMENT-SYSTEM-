import { ArrowLeft, Award, BadgeCheck, Gift, Hourglass, Phone, TrendingUp, Wallet } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Empty, ErrorNote, Loading, Pill, Stat, StatGroup } from '../../components/hr/ui'
import type { Employee } from '../../lib/api'
import { bnb, clientKeyOf, type Referral } from '../../lib/bnb'
import { formatMoney, useApi } from '../../lib/hr'
import type { WorkspaceTheme } from '../../lib/workspaces'
import {
  CellLink, GRID, ListTable, MATURITY_TONE, SheetFrame, SheetHead, TD, TH, TXT,
  clientDest, fmtDT, referralDest, referrerKey, sum,
} from './reportTools'

/** Commission still owed to the referrer — matured minus what's been paid out. */
const outstanding = (r: Referral) => Math.max(0, Number(r.matured) - Number(r.paid_out))

/** The referrer's own page — every voucher they earned and every payout the
 *  desk handed them, whichever period it was created in. */
export default function ReferrerPortal({ t, me, rkey, back, backLabel = 'Back', branch }: {
  t: WorkspaceTheme
  me: Employee
  /** The referrer key from the URL — ph:<phone tail> or nm:<name>. */
  rkey: string
  back: string
  backLabel?: string
  branch?: number
}) {
  // The referrer's history isn't bound by the report's range — all their vouchers.
  const referrals = useApi(() => bnb.referrals({ limit: 500, branch }), [branch])
  const rows = (referrals.data ?? [])
    .filter((r) => referrerKey(r) === rkey)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  const who = rows[0]
  const payouts = rows
    .flatMap((r) => (r.payouts ?? []).map((p) => ({ ...p, voucher_code: r.voucher_code, referral: r.id })))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))

  const stats = {
    commission: sum(rows.map((r) => Number(r.commission))),
    matured: sum(rows.map((r) => Number(r.matured))),
    paidOut: sum(rows.map((r) => Number(r.paid_out))),
    balance: sum(rows.map((r) => outstanding(r))),
    redeemed: rows.filter((r) => r.redeemed_at).length,
  }

  const ready = Boolean(referrals.data)

  return (
    <div className="space-y-4">
      <Link to={back} className={`inline-flex items-center gap-1.5 text-xs font-medium ${t.muted} underline-offset-2 hover:underline`}>
        <ArrowLeft className="size-3.5" /> {backLabel}
      </Link>

      {referrals.error ? (
        <ErrorNote t={t} message={referrals.error} onRetry={referrals.reload} />
      ) : !ready ? (
        <Loading t={t} />
      ) : !who ? (
        <Empty
          t={t} icon={Gift}
          title="No vouchers for this referrer"
          text="This referrer has no vouchers on record — when a new client names them, the voucher appears here."
        />
      ) : (
        <>
          <StatGroup t={t} cols="lg:grid-cols-3 xl:grid-cols-6">
            <Stat t={t} i={0} icon={Gift} label="Vouchers earned" value={rows.length} />
            <Stat t={t} i={1} icon={TrendingUp} label="Commission value" value={formatMoney(stats.commission)} hint="full voucher value" />
            <Stat t={t} i={2} icon={Award} label="Matured" value={formatMoney(stats.matured)} hint="earned on paid days" />
            <Stat t={t} i={3} icon={Wallet} label="Paid out" value={formatMoney(stats.paidOut)} hint="handed to referrer" />
            <Stat t={t} i={4} icon={Hourglass} label="Balance due" value={formatMoney(stats.balance)} hint="matured, still owed" />
            <Stat t={t} i={5} icon={BadgeCheck} label="Gifts redeemed" value={stats.redeemed} />
          </StatGroup>

          <SheetFrame t={t}>
            <SheetHead
              icon={Gift}
              title={who.referrer_name}
              sub={
                <span className="inline-flex items-center gap-1">
                  <Phone className="size-3" />{who.referrer_phone || 'No phone'} · referrer
                </span>
              }
            />

            {/* Every commission payout the desk logged against this referrer. */}
            <div className={`border-b ${GRID} px-4 py-3 sm:px-5`}>
              <p className={`mb-2 text-[11px] font-bold uppercase tracking-wider ${t.muted}`}>Payout transactions</p>
              {!payouts.length ? (
                <p className={`text-xs ${t.muted}`}>No payouts yet — matured commission is handed over from the Commissions page.</p>
              ) : (
                <ListTable>
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                        <th className={`${TH} ${t.muted}`}>When</th>
                        <th className={`${TH} ${TXT.fuchsia}`}>Voucher</th>
                        <th className={`${TH} ${t.muted}`}>Channel</th>
                        <th className={`${TH} text-right ${TXT.emerald}`}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payouts.map((p) => (
                        <tr key={p.id} className="odd:bg-slate-50/70 dark:odd:bg-white/[0.02]">
                          <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(p.created_at)}</td>
                          <td className={`${TD} font-mono font-semibold ${TXT.fuchsia}`}>
                            <CellLink to={referralDest(me, p.referral)} title="Open voucher">{p.voucher_code}</CellLink>
                          </td>
                          <td className={`${TD} ${t.muted}`}>{p.method_label ?? p.method ?? '—'}</td>
                          <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>{formatMoney(p.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-200 text-xs font-bold text-slate-900 dark:bg-slate-900 dark:text-white">
                        <td className={`border-r ${GRID} px-2 py-2.5`} colSpan={3}>Total paid out — {payouts.length} {payouts.length === 1 ? 'payout' : 'payouts'}</td>
                        <td className={`px-2 py-2.5 text-right ${TXT.emerald}`}>{formatMoney(stats.paidOut)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </ListTable>
              )}
            </div>

            {/* Every voucher the referrer earned, newest first. */}
            <div className="px-4 py-3 sm:px-5">
              <p className={`mb-2 text-[11px] font-bold uppercase tracking-wider ${t.muted}`}>Vouchers — clients they referred</p>
              <ListTable>
                <table className="w-full min-w-[56rem] border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-slate-100/90 dark:bg-white/[0.06]">
                      <th className={`${TH} ${TXT.fuchsia}`}>Voucher</th>
                      <th className={`${TH} ${t.muted}`}>Referred client</th>
                      <th className={`${TH} ${t.muted}`}>Room</th>
                      <th className={`${TH} ${t.muted}`}>Created</th>
                      <th className={`${TH} text-right ${TXT.fuchsia}`}>Commission</th>
                      <th className={`${TH} text-right ${TXT.fuchsia}`}>Matured</th>
                      <th className={`${TH} text-right ${TXT.emerald}`}>Paid</th>
                      <th className={`${TH} text-right ${TXT.amber}`}>Balance</th>
                      <th className={`${TH} ${t.muted}`}>Maturity</th>
                      <th className={`${TH} ${t.muted}`}>Redeemed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="odd:bg-slate-50/70 hover:bg-fuchsia-500/[0.04] dark:odd:bg-white/[0.02] dark:hover:bg-white/[0.04]">
                        <td className={`${TD} font-mono font-semibold ${TXT.fuchsia}`}>
                          <CellLink to={referralDest(me, r.id)} title="Open voucher">{r.voucher_code}</CellLink>
                          <span className={`block font-sans text-[10px] font-normal ${t.muted}`}>Booking #{r.booking}</span>
                        </td>
                        <td className={TD}>
                          <CellLink
                            to={clientDest(me, clientKeyOf({ name: r.guest_name, phone: r.guest_phone, email: '', id_number: '' }))}
                            title="Open client portal"
                            className="block font-medium"
                          >
                            {r.guest_name}
                          </CellLink>
                          <span className={t.muted}>{r.guest_phone ? `${r.guest_phone} · ` : ''}{r.booking_status_label}</span>
                        </td>
                        <td className={`${TD} font-medium`}>{r.room_name ?? '—'}</td>
                        <td className={`${TD} whitespace-nowrap ${t.muted}`}>{fmtDT(r.created_at)}</td>
                        <td className={`${TD} text-right font-semibold ${TXT.fuchsia}`}>{formatMoney(r.commission)}</td>
                        <td className={`${TD} text-right font-semibold ${TXT.fuchsia}`}>
                          {formatMoney(r.matured)}
                          <span className={`block text-[10px] font-normal ${t.muted}`}>{Number(r.days_matured)} of {r.days_total} days</span>
                        </td>
                        <td className={`${TD} text-right font-semibold ${TXT.emerald}`}>{formatMoney(r.paid_out)}</td>
                        <td className={`${TD} text-right font-semibold ${TXT.amber}`}>{formatMoney(outstanding(r))}</td>
                        <td className={TD}><Pill tone={MATURITY_TONE[r.maturity] ?? 'slate'}>{r.maturity_label}</Pill></td>
                        <td className={`${TD} whitespace-nowrap`}>
                          {r.redeemed_at ? (
                            <>
                              <span className={`block font-medium ${TXT.emerald}`}>{fmtDT(r.redeemed_at)}</span>
                              <span className={t.muted}>{r.redeemed_by_name ?? ''}</span>
                            </>
                          ) : <span className="text-slate-300 dark:text-slate-600">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ListTable>
            </div>
          </SheetFrame>
        </>
      )}
    </div>
  )
}
