import { Building2, CircleAlert, DatabaseZap, FileBarChart, Search, UserRound, Users } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button, Empty, ErrorNote, Flash, Input, Loading, PageHeader, Panel, Pill, Select } from '../components/hr/ui'
import { parseApiError, type Employee } from '../lib/api'
import { bnb, type ResetGroup, type ResetResult } from '../lib/bnb'
import { useApi } from '../lib/hr'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

/** Client-scoped groups — pickable on a whole-branch wipe or one client's. */
const CLIENT_GROUPS: { key: ResetGroup; title: string; blurb: string }[] = [
  { key: 'stays', title: 'Stays & bookings', blurb: 'The whole stay — companions, package sales, payments, its referral, vouchers and transfers go with it.' },
  { key: 'payments', title: 'Booking payments', blurb: 'Money received and the correction log — the stays themselves stay on record.' },
  { key: 'vouchers', title: 'Vouchers & held credit', blurb: 'Advances and credit vouchers the house holds for clients.' },
  { key: 'referrals', title: 'Referrals & gift vouchers', blurb: 'Referral records and their gift vouchers — commission payouts already expensed keep their money record.' },
  { key: 'transfers', title: 'Credit transfers', blurb: 'Pending and decided advance offers between clients.' },
  { key: 'suspensions', title: 'Suspensions', blurb: 'Bars stopping clients from new bookings.' },
  { key: 'clear_requests', title: 'Clear requests', blurb: 'Pending asks and the wiped-client snapshots left behind.' },
]

/** Branch operation ledgers — whole-branch wipes only. */
const OPS_GROUPS: { key: ResetGroup; title: string; blurb: string }[] = [
  { key: 'expenses', title: 'Expenses', blurb: 'Every money-out record — spending and commission payouts.' },
  { key: 'stock', title: 'Stock purchases', blurb: 'Supplier deliveries and their payment status.' },
  { key: 'till', title: 'Till sessions & drawings', blurb: 'Every opened/closed counter session and mid-session drawing.' },
  { key: 'kiosk', title: 'Kiosk records', blurb: 'Items, sale receipts, purchases and the stock ledger.' },
  { key: 'tickets', title: 'Tickets', blurb: 'Issue tickets with their line items and attachments.' },
  { key: 'activities', title: 'Room activities', blurb: 'Cleaning, repairs and setups — expenses logged under one go with it.' },
  { key: 'kra', title: 'KRA transaction codes', blurb: 'The coding layer recorded over the ledger.' },
]

const ALL_GROUPS = [...CLIENT_GROUPS, ...OPS_GROUPS].map((g) => g.key)

function GroupRow({
  t,
  g,
  rows,
  checked,
  onToggle,
}: {
  t: WorkspaceTheme
  g: { key: ResetGroup; title: string; blurb: string }
  rows: number | undefined
  checked: boolean
  onToggle: () => void
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-3 p-3 transition ${t.radius} ${t.card} ${
        checked ? 'ring-2 ring-rose-500/60' : 'hover:brightness-95 dark:hover:brightness-125'
      }`}
    >
      <input type="checkbox" checked={checked} onChange={onToggle} className="mt-1 size-4 shrink-0 accent-rose-500" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-3">
          <span className={`text-sm font-medium ${t.heading}`}>{g.title}</span>
          <Pill tone={rows ? 'red' : 'slate'}>{rows ?? '…'} rows</Pill>
        </span>
        <span className={`mt-0.5 block text-xs ${t.muted}`}>{g.blurb}</span>
      </span>
    </label>
  )
}

/** Admin → Data reset: wipe branch data — every client, one client, or the
 *  operation ledgers — with a live row-count preview and a typed confirm. */
export default function DataResetPage({ item, t }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const branches = useApi(bnb.branches)
  const [branch, setBranch] = useState('') // '' | 'all' | branch id
  const [mode, setMode] = useState<'branch' | 'client'>('branch')
  const [clientKey, setClientKey] = useState('')
  const [clientQuery, setClientQuery] = useState('')
  const [picked, setPicked] = useState<Set<ResetGroup>>(new Set())
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState({ text: '', bad: false })
  const [done, setDone] = useState<ResetResult | null>(null)

  const scopeClient = mode === 'client' ? clientKey : ''
  /** The checkbox rows + live counts — the server's answer doubles as the
   *  preview, so what the admin checks is what the wipe reports. */
  const preview = useApi(
    () =>
      branch
        ? bnb.dataResetPreview({
            branch: branch === 'all' ? 'all' : Number(branch),
            client: scopeClient || undefined,
          })
        : Promise.resolve(null),
    [branch, scopeClient],
  )
  /** One-client mode lists the branch's clients to pick from. */
  const clients = useApi(
    () =>
      mode === 'client' && branch
        ? bnb.clientRollup(branch === 'all' ? {} : { branch: Number(branch) })
        : Promise.resolve(null),
    [mode, branch],
  )

  const counts = useMemo(() => new Map((preview.data?.groups ?? []).map((g) => [g.key, g.rows])), [preview.data])
  const filteredClients = useMemo(() => {
    const q = clientQuery.trim().toLowerCase()
    const list = clients.data?.clients ?? []
    if (!q) return list
    return list.filter((c) => [c.name, c.phone, c.email, c.id_number].some((v) => v?.toLowerCase().includes(q)))
  }, [clients.data, clientQuery])

  const expectConfirm =
    branch === 'all' ? 'ALL' : (branches.data ?? []).find((b) => String(b.id) === branch)?.name ?? ''
  const confirmOk = !!expectConfirm && confirm.trim().toUpperCase() === expectConfirm.toUpperCase()
  const totalRows = [...picked].reduce((n, k) => n + (counts.get(k) ?? 0), 0)

  /** Changing the scope re-prices the wipe — drop the picks and the confirm. */
  const rescope = () => {
    setPicked(new Set())
    setConfirm('')
    setDone(null)
    setFlash({ text: '', bad: false })
  }

  const toggle = (key: ResetGroup) =>
    setPicked((s) => {
      const next = new Set(s)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const preset = (keys: ResetGroup[]) => setPicked(new Set(keys))

  async function run() {
    setBusy(true)
    setFlash({ text: '', bad: false })
    setDone(null)
    try {
      const res = await bnb.dataReset({
        branch: branch === 'all' ? 'all' : Number(branch),
        groups: [...picked],
        client: scopeClient || undefined,
        confirm,
      })
      setDone(res)
      setPicked(new Set())
      setConfirm('')
      preview.reload()
      clients.reload()
      setFlash({
        text: `Reset done at ${res.branch_name} — ${res.groups.reduce((n, g) => n + g.rows, 0)} rows removed.`,
        bad: false,
      })
    } catch (e) {
      setFlash({ text: parseApiError(e).message, bad: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader t={t} icon={item.icon} title={item.label} text={item.description} />
      <div>
        <Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />
      </div>

      <Panel t={t} title="1 · Pick the scope">
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            t={t}
            label="Branch"
            value={branch}
            onChange={(e) => {
              setBranch(e.target.value)
              setClientKey('')
              setClientQuery('')
              rescope()
            }}
          >
            <option value="">Pick a branch…</option>
            {(branches.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
            <option value="all">All branches</option>
          </Select>

          <div className="flex min-w-0 flex-col gap-1">
            <span className={`text-[11px] font-medium ${t.muted}`}>Reset</span>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ['branch', 'Whole branch', 'Every client and ledger in scope', Building2],
                  ['client', 'One client', 'Only this guest’s records', UserRound],
                ] as const
              ).map(([m, label, blurb, Icon]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m)
                    setClientKey('')
                    setClientQuery('')
                    rescope()
                  }}
                  className={`flex items-start gap-2.5 p-3 text-left transition ${t.radius} ${t.card} ${
                    mode === m ? 'ring-2 ring-rose-500/60' : 'hover:brightness-95 dark:hover:brightness-125'
                  }`}
                >
                  <Icon className={`mt-0.5 size-4 shrink-0 ${mode === m ? 'text-rose-500' : t.muted}`} />
                  <span className="min-w-0">
                    <span className={`block text-xs font-semibold ${t.heading}`}>{label}</span>
                    <span className={`block text-[11px] ${t.muted}`}>{blurb}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {mode === 'client' && branch && (
          <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr]">
            <Input
              t={t}
              label="Find the client"
              placeholder="Name, phone, email or ID…"
              value={clientQuery}
              onChange={(e) => setClientQuery(e.target.value)}
            />
            <Select
              t={t}
              label="Client"
              value={clientKey}
              onChange={(e) => {
                setClientKey(e.target.value)
                rescope()
              }}
            >
              <option value="">
                {clients.loading ? 'Loading clients…' : 'Pick a client…'}
              </option>
              {filteredClients.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name || 'Unnamed'} {c.phone ? `· ${c.phone}` : ''} · {c.stays} {c.stays === 1 ? 'stay' : 'stays'}
                </option>
              ))}
            </Select>
            {clients.error && <ErrorNote t={t} message={clients.error} onRetry={clients.reload} />}
            {mode === 'client' && clients.resolved && !filteredClients.length && (
              <p className={`text-xs ${t.muted}`}>No client matches{clientQuery ? ` “${clientQuery}”` : ''}.</p>
            )}
          </div>
        )}
      </Panel>

      {branch && (mode === 'branch' || clientKey) && (
        <Panel
          t={t}
          title="2 · What to wipe"
          actions={
            <div className="flex flex-wrap gap-2">
              <Button t={t} variant="ghost" onClick={() => preset(CLIENT_GROUPS.map((g) => g.key))}>
                <Users className="size-3.5" /> Clients data
              </Button>
              {mode === 'branch' && (
                <Button
                  t={t}
                  variant="ghost"
                  onClick={() => preset(['payments', 'expenses', 'stock', 'till', 'kiosk', 'kra'])}
                >
                  <DatabaseZap className="size-3.5" /> Transactions
                </Button>
              )}
              <Button
                t={t}
                variant="ghost"
                onClick={() => preset(mode === 'client' ? CLIENT_GROUPS.map((g) => g.key) : ALL_GROUPS)}
              >
                <FileBarChart className="size-3.5" /> Everything
              </Button>
            </div>
          }
        >
          {preview.error ? (
            <ErrorNote t={t} message={preview.error} onRetry={preview.reload} />
          ) : preview.loading && !preview.data ? (
            <Loading t={t} />
          ) : (
            <div className="space-y-5">
              <div>
                <p className={`mb-2 text-[11px] font-semibold uppercase tracking-wide ${t.muted}`}>
                  Clients data{mode === 'client' ? ' — this client only' : ''}
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {CLIENT_GROUPS.map((g) => (
                    <GroupRow key={g.key} t={t} g={g} rows={counts.get(g.key)} checked={picked.has(g.key)} onToggle={() => toggle(g.key)} />
                  ))}
                </div>
              </div>
              {mode === 'branch' && (
                <div>
                  <p className={`mb-2 text-[11px] font-semibold uppercase tracking-wide ${t.muted}`}>
                    Transactions & operations
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {OPS_GROUPS.map((g) => (
                      <GroupRow key={g.key} t={t} g={g} rows={counts.get(g.key)} checked={picked.has(g.key)} onToggle={() => toggle(g.key)} />
                    ))}
                  </div>
                </div>
              )}
              <p className={`flex items-start gap-2 text-xs ${t.muted}`}>
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                Reports are computed from these records — wiping a group empties the reports built on
                it. “Everything” wipes all of the above, the full reset the old scripts ran.
              </p>
            </div>
          )}
        </Panel>
      )}

      {branch && (mode === 'branch' || clientKey) && (
        <Panel t={t} title="3 · Confirm & reset">
          <div className="space-y-4">
            <div className={`flex items-start gap-2.5 rounded-lg p-3 text-xs ring-1 ring-inset ring-rose-500/30 bg-rose-500/5 text-rose-600 dark:text-rose-300`}>
              <CircleAlert className="mt-0.5 size-4 shrink-0" />
              <span>
                This permanently deletes{' '}
                <strong>{picked.size ? `${totalRows} rows across ${picked.size} group${picked.size > 1 ? 's' : ''}` : 'the checked groups'}</strong>{' '}
                at <strong>{expectConfirm === 'ALL' ? 'every branch' : expectConfirm}</strong>
                {scopeClient ? ' for the picked client' : ''}. Branches, rooms, staff, package
                catalogues, suppliers and settings are never touched — and there is no undo.
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <Input
                t={t}
                label={expectConfirm ? `Type ${expectConfirm} to confirm` : 'Confirmation'}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder={expectConfirm}
                error={confirm && !confirmOk ? `Doesn’t match ${expectConfirm}` : undefined}
              />
              <Button t={t} variant="danger" busy={busy} disabled={!picked.size || !confirmOk} onClick={run}>
                Reset {picked.size} group{picked.size === 1 ? '' : 's'}
              </Button>
            </div>
            {done && (
              <div className={`rounded-lg p-3 text-xs ring-1 ring-inset ring-emerald-500/30 bg-emerald-500/5`}>
                <p className="mb-1 font-semibold text-emerald-600 dark:text-emerald-400">
                  Removed at {done.branch_name}
                </p>
                <ul className={`space-y-0.5 ${t.muted}`}>
                  {done.groups.map((g) => (
                    <li key={g.key}>
                      {g.label.split(' — ')[0]} — <strong>{g.rows}</strong> rows
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Panel>
      )}

      {!branch && (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Search}
            title="Pick a branch to start"
            text="Choose the branch whose data to reset — or “All branches” for a chain-wide wipe — then check the data groups to remove."
          />
        </Panel>
      )}
    </div>
  )
}
