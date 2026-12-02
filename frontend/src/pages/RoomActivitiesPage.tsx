import { AnimatePresence, motion } from 'framer-motion'
import { BedDouble, Building2, Pencil, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Button, Empty, ErrorNote, Flash, Input, Loading, PageHeader, Panel, Pill, Select, Stat, Textarea } from '../components/hr/ui'
import { parseApiError, type Employee, type FieldErrors } from '../lib/api'
import { ACTIVITY_CATEGORIES, bnb, type ActivityCategory, type ActivityEdit, type Branch, type PayStatus, type Room, type RoomActivity } from '../lib/bnb'
import { formatDate, formatMoney, useApi } from '../lib/hr'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

const blank = { category: 'other' as ActivityCategory, name: '', description: '', amount: '', payment_status: 'pending' as PayStatus, branch: '' }

export default function RoomActivitiesPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const { data, error, loading, reload, setData } = useApi(bnb.roomActivities)
  const [q, setQ] = useState('')
  const [branchFilter, setBranchFilter] = useState('')
  const [editing, setEditing] = useState<RoomActivity | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [deleting, setDeleting] = useState<RoomActivity | null>(null)
  const [flash, setFlash] = useState({ text: '', bad: false })

  /** Company roles (Admin/IT Support) manage activities across every branch and
   *  pick a branch per activity — branch staff are locked to their own. */
  const company = !me.branch && (me.role === 'admin' || me.role === 'it_support')
  const branches = useApi(company ? bnb.branches : () => Promise.resolve([] as Branch[]), [company])

  const activities = useMemo(
    () =>
      (data ?? []).filter(
        (a) =>
          (!branchFilter || a.branch === Number(branchFilter)) &&
          (!q || `${a.name} ${a.category_label} ${a.room_names.join(' ')}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [data, q, branchFilter],
  )
  const filteredBranch = branchFilter ? (branches.data ?? []).find((b) => b.id === Number(branchFilter)) : undefined
  const roomsCovered = useMemo(() => new Set((data ?? []).flatMap((a) => a.rooms)).size, [data])
  const spend = useMemo(() => (data ?? []).filter((a) => a.payment_status === 'paid').reduce((n, a) => n + Number(a.amount), 0), [data])
  const th = `px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider ${t.muted}`

  return (
    <div className="space-y-5">
      <PageHeader
        t={t}
        icon={item.icon}
        title={item.label}
        text={item.description}
        actions={
          me.branch || company ? (
            <Button t={t} onClick={() => { setEditing(null); setFormOpen(true) }}>
              <Plus className="size-3.5" /> Register activity
            </Button>
          ) : undefined
        }
      />

      {!me.branch && !company ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there are no room activities to manage. Ask your manager or IT support to allocate you from HR → Branch allocation."
          />
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
            <Stat t={t} i={0} icon={Sparkles} label="Activities" value={data?.length ?? '—'} />
            <Stat t={t} i={1} icon={BedDouble} label="Rooms covered" value={data ? roomsCovered : '—'} />
            <Stat t={t} i={2} icon={Sparkles} label="Paid spend" value={data ? formatMoney(spend) : '—'} />
          </div>

          <Panel t={t} title={company ? (filteredBranch ? `Activities at ${filteredBranch.name}` : 'Activities across all branches') : `Activities at ${me.branch_name ?? 'your branch'}`}>
            <div className={`mb-4 grid gap-3 ${company ? 'sm:grid-cols-[1fr_14rem]' : 'sm:max-w-xs'}`}>
              <div className="relative">
                <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search by name, category or room"
                  className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
                />
              </div>
              {company && (
                <Select t={t} value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} aria-label="Branch">
                  <option value="">All branches</option>
                  {(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              )}
            </div>
            <div className="mb-3"><Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} /></div>
            {error ? (
              <ErrorNote t={t} message={error} onRetry={reload} />
            ) : loading && !data ? (
              <Loading t={t} />
            ) : !activities.length ? (
              <Empty
                t={t}
                icon={Sparkles}
                title={data?.length ? 'No activities match your search' : 'No activities registered yet'}
                text={data?.length ? 'Try a different search.' : 'Use the Register activity button to log your first room activity.'}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="rtable w-full min-w-[52rem] table-fixed border-collapse">
                  <thead>
                    <tr className={`border-b ${t.sidebarDivider}`}>
                      <th className={th}>Activity</th>
                      <th className={`w-40 ${th}`}>Category</th>
                      {company && <th className={`w-36 ${th}`}>Branch</th>}
                      <th className={`w-56 ${th}`}>Rooms affected</th>
                      <th className={`w-28 ${th}`}>Total price</th>
                      <th className={`w-24 ${th}`}>Payment</th>
                      <th className={`w-32 ${th}`}>Logged</th>
                      <th className={`w-24 ${th} text-right`}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    <AnimatePresence initial={false}>
                      {activities.map((a, i) => (
                        <motion.tr
                          key={a.id}
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0 }}
                          transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
                          className={`border-b align-top ${t.sidebarDivider}`}
                        >
                          <td className="px-3 py-3">
                            <p className="truncate text-sm font-semibold">{a.name}</p>
                            {a.description && <p className={`mt-0.5 line-clamp-2 text-xs ${t.muted}`}>{a.description}</p>}
                          </td>
                          <td className="px-3 py-3">
                            <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${t.chip}`}>{a.category_label}</span>
                          </td>
                          {company && <td className={`px-3 py-3 text-xs ${t.muted}`}>{a.branch_name}</td>}
                          <td className="px-3 py-3">
                            <div className="flex flex-wrap gap-1">
                              {a.room_names.map((name) => (
                                <span key={name} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${t.chip}`}>
                                  <BedDouble className="size-3" /> {name}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-sm font-semibold tabular-nums">{formatMoney(a.amount)}</td>
                          <td className="px-3 py-3">
                            <Pill tone={a.payment_status === 'paid' ? 'green' : 'slate'}>{a.payment_status_label}</Pill>
                          </td>
                          <td className={`px-3 py-3 text-xs ${t.muted}`}>
                            {formatDate(a.created_at)}
                            {a.created_by_name && <p className="mt-0.5 truncate">{a.created_by_name}</p>}
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex justify-end gap-1">
                              <button
                                type="button" aria-label={`Edit ${a.name}`} title="Edit"
                                onClick={() => { setEditing(a); setFormOpen(true) }}
                                className={`grid size-8 place-items-center ${t.radius} ${t.muted} hover:text-sky-500`}
                              >
                                <Pencil className="size-4" />
                              </button>
                              <button
                                type="button" aria-label={`Delete ${a.name}`} title="Delete"
                                onClick={() => setDeleting(a)}
                                className={`grid size-8 place-items-center ${t.radius} ${t.muted} hover:text-rose-500`}
                              >
                                <Trash2 className="size-4" />
                              </button>
                            </div>
                          </td>
                        </motion.tr>
                      ))}
                    </AnimatePresence>
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}

      <ActivityForm
        t={t}
        company={company}
        branches={branches.data ?? []}
        open={formOpen}
        editing={editing}
        onClose={() => { setFormOpen(false); setEditing(null) }}
        onSaved={(a) => {
          setData((l) => (editing ? (l?.map((x) => (x.id === a.id ? a : x)) ?? null) : [a, ...(l ?? [])]))
          setFormOpen(false)
          setEditing(null)
          setFlash({ text: editing ? `${a.name} was updated.` : `${a.name} was registered.`, bad: false })
        }}
      />
      <ConfirmDelete t={t} activity={deleting} onClose={() => setDeleting(null)} onDeleted={(id) => setData((l) => l?.filter((x) => x.id !== id) ?? null)} />
    </div>
  )
}

function ActivityForm({ t, open, editing, company, branches, onClose, onSaved }: {
  t: WorkspaceTheme
  open: boolean
  editing: RoomActivity | null
  company: boolean
  branches: Branch[]
  onClose: () => void
  onSaved: (a: RoomActivity) => void
}) {
  return (
    <AnimatePresence>
      {open && <ActivityFormDialog key={editing?.id ?? 'new'} t={t} editing={editing} company={company} branches={branches} onClose={onClose} onSaved={onSaved} />}
    </AnimatePresence>
  )
}

function ActivityFormDialog({ t, editing, company, branches, onClose, onSaved }: { t: WorkspaceTheme; editing: RoomActivity | null; company: boolean; branches: Branch[]; onClose: () => void; onSaved: (a: RoomActivity) => void }) {
  const [form, setForm] = useState(() =>
    editing
      ? { category: editing.category, name: editing.name, description: editing.description, amount: editing.amount, payment_status: editing.payment_status, branch: String(editing.branch) }
      : { ...blank },
  )
  const [picked, setPicked] = useState<Set<number>>(() => new Set(editing?.rooms ?? []))
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)

  /** The rooms the activity can touch — the picked branch's for company roles,
   *  the caller's own branch's otherwise. */
  const roomsApi = useApi(
    () => (company ? (form.branch ? bnb.rooms({ branch: Number(form.branch) }) : Promise.resolve([] as Room[])) : bnb.rooms()),
    [company, form.branch],
  )
  const rooms = roomsApi.data ?? []

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))

  function toggleRoom(id: number) {
    setPicked((p) => {
      const next = new Set(p)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setErrors((e) => ({ ...e, rooms: '' }))
  }

  const allPicked = rooms.length > 0 && rooms.every((r) => picked.has(r.id))

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!picked.size) return setErrors({ rooms: 'Tick at least one room.' })
    setSaving(true)
    setErrors({})
    setMessage('')
    try {
      if (editing) {
        const changes: ActivityEdit = {}
        if (form.category !== editing.category) changes.category = form.category
        if (form.name !== editing.name) changes.name = form.name
        if (form.description !== editing.description) changes.description = form.description
        if (Number(form.amount) !== Number(editing.amount)) changes.amount = form.amount
        if (form.payment_status !== editing.payment_status) changes.payment_status = form.payment_status
        const sig = (ids: number[]) => [...ids].sort((a, b) => a - b).join(',')
        if (sig([...picked]) !== sig(editing.rooms)) changes.rooms = [...picked]
        if (company && form.branch && Number(form.branch) !== editing.branch) changes.branch = Number(form.branch)
        if (!Object.keys(changes).length) return onClose()
        onSaved(await bnb.updateActivity(editing.id, changes))
      } else {
        onSaved(await bnb.registerActivity({
          category: form.category,
          name: form.name,
          description: form.description,
          rooms: [...picked],
          amount: form.amount,
          payment_status: form.payment_status,
          ...(company ? { branch: Number(form.branch) || undefined } : {}),
        }))
      }
      window.location.reload()
    } catch (err) {
      const { message, fields } = parseApiError(err)
      setErrors(fields)
      setMessage(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.form
        onSubmit={save}
        role="dialog"
        aria-modal="true"
        aria-label={editing ? 'Edit activity' : 'Register activity'}
        initial={{ scale: 0.94, y: 12 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Sparkles className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>{editing ? `Edit ${editing.name}` : 'Register activity'}</h3>
              <p className={`text-xs ${t.muted}`}>{editing ? 'Update the activity details, rooms or price.' : 'Log work done on rooms — cleaning, repairs, setups — and its total price.'}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Activity details</legend>
            {company && (
              <Select
                t={t} label="Branch" value={form.branch} required
                onChange={(e) => { setForm((f) => ({ ...f, branch: e.target.value })); setPicked(new Set()) }}
                error={errors.branch}
              >
                <option value="">Choose a branch…</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            )}
            <Select t={t} label="Activity category" value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as ActivityCategory }))} error={errors.category}>
              {ACTIVITY_CATEGORIES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </Select>
            <Input t={t} label="Activity name" placeholder="e.g. Deep clean after checkout" value={form.name} onChange={set('name')} error={errors.name} required maxLength={120} />
            <Input t={t} label="Total price (KES)" type="number" inputMode="decimal" min={0} step="0.01" placeholder="e.g. 3500" value={form.amount} onChange={set('amount')} error={errors.amount} required />
            <div>
              <Select t={t} label="Payment status" value={form.payment_status} onChange={(e) => setForm((f) => ({ ...f, payment_status: e.target.value as PayStatus }))} error={errors.payment_status}>
                <option value="pending">Not paid</option>
                <option value="paid">Paid</option>
              </Select>
              <p className={`mt-1 text-[11px] ${t.muted}`}>
                {form.payment_status === 'paid'
                  ? 'A paid activity is also logged as a branch expense (Room activity category).'
                  : 'Not paid — stays a plain activity record, off the Expense page.'}
              </p>
            </div>
            <div className="sm:col-span-2">
              <Textarea
                t={t} label="Description (optional)" rows={3} placeholder="What was done, who did it, anything worth remembering…"
                value={form.description} onChange={set('description')} error={errors.description}
              />
            </div>
          </fieldset>

          <fieldset>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Rooms affected</legend>
            {company && !form.branch ? (
              <p className={`text-xs ${t.muted}`}>Pick a branch first — its rooms appear here to tick.</p>
            ) : roomsApi.loading && !rooms.length ? (
              <Loading t={t} rows={2} />
            ) : roomsApi.error ? (
              <ErrorNote t={t} message={roomsApi.error} onRetry={roomsApi.reload} />
            ) : !rooms.length ? (
              <p className={`text-xs ${t.muted}`}>No rooms registered at this branch yet.</p>
            ) : (
              <>
                <label className={`mb-2 flex cursor-pointer items-center gap-2 text-xs font-semibold ${t.muted}`}>
                  <input
                    type="checkbox"
                    checked={allPicked}
                    onChange={() => setPicked(allPicked ? new Set() : new Set(rooms.map((r) => r.id)))}
                    aria-label="Select all rooms"
                    className="size-4 cursor-pointer accent-fuchsia-500"
                  />
                  {picked.size ? `${picked.size} of ${rooms.length} rooms ticked` : 'Tick the rooms this activity affected'}
                </label>
                <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3">
                  {rooms.map((r) => (
                    <label
                      key={r.id}
                      className={`flex cursor-pointer items-center gap-2 px-2.5 py-2 text-xs transition ${t.radius} ${t.chip} ${picked.has(r.id) ? 'font-semibold' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={picked.has(r.id)}
                        onChange={() => toggleRoom(r.id)}
                        className="size-4 shrink-0 cursor-pointer accent-fuchsia-500"
                      />
                      <span className="min-w-0 truncate">
                        {r.name}
                        <span className={`block text-[10px] font-normal ${t.muted}`}>{r.type_label}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
            {errors.rooms && <p className="mt-1.5 text-[11px] text-rose-500">{errors.rooms}</p>}
          </fieldset>
        </div>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Flash message={message} tone="red" />
          <div className="flex justify-end gap-2">
            <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
            <Button t={t} type="submit" busy={saving}>{editing ? 'Save changes' : 'Register activity'}</Button>
          </div>
        </footer>
      </motion.form>
    </motion.div>
  )
}

function ConfirmDelete({ t, activity, onClose, onDeleted }: { t: WorkspaceTheme; activity: RoomActivity | null; onClose: () => void; onDeleted: (id: number) => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function remove() {
    if (!activity) return
    setBusy(true)
    setErr('')
    try {
      await bnb.deleteActivity(activity.id)
      onDeleted(activity.id)
      onClose()
      window.location.reload()
    } catch (e) {
      setErr(parseApiError(e).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {activity && (
        <motion.div
          key={activity.id}
          className="fixed inset-0 z-[60] grid place-items-center p-4"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        >
          <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
          <motion.div
            role="alertdialog" aria-modal="true" aria-label={`Delete ${activity.name}`}
            initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 340, damping: 30 }}
            className={`relative w-full max-w-sm p-5 shadow-2xl ${t.radius} ${t.root}`}
          >
            <span className={`grid size-10 place-items-center ${t.radius} bg-rose-500/10 text-rose-500`}>
              <Trash2 className="size-5" />
            </span>
            <h3 className={`mt-3 text-base ${t.heading}`}>Delete {activity.name}?</h3>
            <p className={`mt-1 text-xs ${t.muted}`}>
              This permanently removes the activity record. The rooms it touched are not affected.
            </p>
            <div className="mt-3"><Flash message={err} tone="red" /></div>
            <div className="mt-4 flex justify-end gap-2">
              <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
              <Button t={t} variant="danger" busy={busy} onClick={() => void remove()}>Delete activity</Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
