import { AnimatePresence, motion } from 'framer-motion'
import { Ban, Building2, CircleCheck, Loader2, Mail, Pencil, Phone, Search, Trash2, UserCheck, UserPlus, Users, UserX } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, Empty, ErrorNote, Flash, Loading, PageHeader, Panel, Person, Pill, Select, Stat } from '../components/hr/ui'
import { parseApiError, type Employee, type Role } from '../lib/api'
import { bnb } from '../lib/bnb'
import { formatDate, hr, STATUS_TONE, useApi } from '../lib/hr'
import { isBranchRole, ROLE_LABELS } from '../lib/roles'
import { EmployeeEditor } from './hr/EmployeeEditor'
import { RegisterEmployee } from './hr/People'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

const ROLES = Object.entries(ROLE_LABELS) as [Role, string][]

function useDebounced(value: string, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return v
}

/** Roles the signed-in person is allowed to manage. */
const canManage = (me: Employee, u: Employee) => u.id !== me.id && (u.role !== 'admin' || me.role === 'admin')

/** Admin → Staff accounts: every staff login across the company — edit, suspend or remove them. */
export default function StaffAccountsPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [role, setRole] = useState('')
  const [branch, setBranch] = useState('')
  const query = useDebounced(q)
  const { data, error, loading, reload, setData } = useApi(
    () => hr.employees({ q: query, status, role, branch, sort: 'name' }),
    [query, status, role, branch],
  )
  const branches = useApi(bnb.branches)
  const [busy, setBusy] = useState<number | null>(null)
  const [flash, setFlash] = useState({ text: '', bad: false })
  const [editing, setEditing] = useState<Employee | null>(null)
  const [deleting, setDeleting] = useState<Employee | null>(null)
  const [registering, setRegistering] = useState(false)

  const count = (s: Employee['status']) => data?.filter((u) => u.status === s).length ?? '—'

  function saved(next: Employee) {
    setData((list) => list?.map((x) => (x.id === next.id ? next : x)) ?? null)
    setEditing(null)
    setFlash({ text: `${next.full_name}'s details were saved.`, bad: false })
  }

  function registered(next: Employee) {
    setData((list) => (list ? [next, ...list] : list))
    setRegistering(false)
    setFlash({
      text: `${next.full_name} was registered as ${next.role_label}${next.branch_name ? ` at ${next.branch_name}` : ''} — they can sign in with code ${next.code}.`,
      bad: false,
    })
  }

  async function toggle(u: Employee) {
    setBusy(u.id)
    setFlash({ text: '', bad: false })
    try {
      const next = u.status === 'active' ? await hr.suspend(u.id) : await hr.activate(u.id, undefined, u.branch)
      setData((list) => list?.map((x) => (x.id === u.id ? next : x)) ?? null)
      setFlash({ text: `${next.full_name} is now ${next.status_label.toLowerCase()}.`, bad: false })
      window.location.reload()
    } catch (e) {
      setFlash({ text: parseApiError(e).message, bad: true })
    } finally {
      setBusy(null)
    }
  }

  const th = `px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider ${t.muted}`

  return (
    <div className="space-y-5">
      <PageHeader t={t} icon={item.icon} title={item.label} text={item.description} />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Stat t={t} i={0} icon={Users} label="Staff accounts" value={data?.length ?? '—'} />
        <Stat t={t} i={1} icon={CircleCheck} label="Active" value={data ? count('active') : '—'} />
        <Stat t={t} i={2} icon={UserCheck} label="Pending activation" value={data ? count('pending') : '—'} />
        <Stat t={t} i={3} icon={UserX} label="Suspended" value={data ? count('suspended') : '—'} />
      </div>

      <Panel
        t={t}
        title={data ? `${data.length} ${data.length === 1 ? 'account' : 'accounts'}` : 'Staff accounts'}
        actions={
          <Button t={t} onClick={() => setRegistering(true)}>
            <UserPlus className="size-3.5" /> Register employee
          </Button>
        }
      >
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_11rem_13rem_12rem]">
          <div className="relative">
            <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, code, email or phone"
              className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
            />
          </div>
          <Select t={t} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="pending">Pending activation</option>
            <option value="suspended">Suspended</option>
          </Select>
          <Select t={t} value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
            <option value="">All roles</option>
            {ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
          <Select t={t} value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch">
            <option value="">All branches</option>
            {(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </div>
        <div className="mb-3"><Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} /></div>
        {error ? (
          <ErrorNote t={t} message={error} onRetry={reload} />
        ) : loading && !data ? (
          <Loading t={t} />
        ) : !data?.length ? (
          <Empty t={t} icon={Users} title="No staff found" text="Try a different search or filter." />
        ) : (
          <div className="overflow-x-auto">
            <table className="rtable w-full min-w-[820px] table-fixed border-collapse">
              <thead>
                <tr className={`border-b ${t.sidebarDivider}`}>
                  <th className={th}>Employee</th>
                  <th className={`w-52 ${th}`}>Contact</th>
                  <th className={`w-44 ${th}`}>Branch</th>
                  <th className={`w-24 ${th}`}>Joined</th>
                  <th className={`w-24 ${th}`}>Status</th>
                  <th className={`w-28 ${th} text-right`}>Actions</th>
                </tr>
              </thead>
              <tbody>
                <AnimatePresence initial={false}>
                  {data.map((u, i) => (
                    <motion.tr
                      key={u.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
                      className={`border-b transition-colors last:border-b-0 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] ${t.sidebarDivider}`}
                    >
                      <td className="max-w-0 px-3 py-3 align-middle"><Person t={t} user={u} /></td>
                      <td className={`px-3 py-3 align-middle text-xs ${t.muted}`}>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="inline-flex min-w-0 items-center gap-1.5"><Mail className="size-3.5 shrink-0" /><span className="truncate">{u.email}</span></span>
                          <span className="inline-flex items-center gap-1.5"><Phone className="size-3.5 shrink-0" />{u.phone}</span>
                        </div>
                      </td>
                      <td className={`px-3 py-3 align-middle text-xs ${t.muted}`}>
                        {u.branch_name ? (
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <Building2 className="size-3.5 shrink-0" /><span className="truncate">{u.branch_name}</span>
                          </span>
                        ) : (
                          <span className={`inline-flex items-center gap-1.5 ${isBranchRole(u.role) ? 'text-amber-600 dark:text-amber-300' : ''}`}>
                            <Building2 className="size-3.5 shrink-0" />{isBranchRole(u.role) ? 'Not allocated' : 'Company-wide'}
                          </span>
                        )}
                      </td>
                      <td className={`whitespace-nowrap px-3 py-3 align-middle text-xs ${t.muted}`}>{formatDate(u.created_at)}</td>
                      <td className="px-3 py-3 align-middle"><Pill tone={STATUS_TONE[u.status]}>{u.status_label}</Pill></td>
                      <td className="px-3 py-3 align-middle">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button" aria-label={`Edit ${u.full_name}`} title="Edit"
                            onClick={() => setEditing(u)}
                            className={`grid size-8 place-items-center ${t.radius} ${t.muted} hover:text-sky-500`}
                          >
                            <Pencil className="size-4" />
                          </button>
                          {canManage(me, u) && (
                            <button
                              type="button"
                              aria-label={`${u.status === 'active' ? 'Suspend' : 'Activate'} ${u.full_name}`}
                              title={u.status === 'active' ? 'Suspend' : 'Activate'}
                              disabled={busy === u.id}
                              onClick={() => void toggle(u)}
                              className={`grid size-8 place-items-center ${t.radius} ${t.muted} disabled:opacity-40 ${u.status === 'active' ? 'hover:text-amber-500' : 'hover:text-emerald-500'}`}
                            >
                              {busy === u.id ? <Loader2 className="size-4 animate-spin" /> : u.status === 'active' ? <Ban className="size-4" /> : <CircleCheck className="size-4" />}
                            </button>
                          )}
                          {canManage(me, u) && (
                            <button
                              type="button" aria-label={`Delete ${u.full_name}`} title="Delete"
                              onClick={() => setDeleting(u)}
                              className={`grid size-8 place-items-center ${t.radius} ${t.muted} hover:text-rose-500`}
                            >
                              <Trash2 className="size-4" />
                            </button>
                          )}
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

      <EmployeeEditor t={t} me={me} employee={editing} onClose={() => setEditing(null)} onSaved={saved} />
      <RegisterEmployee t={t} me={me} open={registering} onClose={() => setRegistering(false)} onSaved={registered} />
      <ConfirmDelete
        t={t}
        employee={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(u) => {
          setData((l) => l?.filter((x) => x.id !== u.id) ?? null)
          setDeleting(null)
          setFlash({ text: `${u.full_name}'s account was deleted.`, bad: false })
        }}
      />
    </div>
  )
}

function ConfirmDelete({ t, employee: u, onClose, onDeleted }: { t: WorkspaceTheme; employee: Employee | null; onClose: () => void; onDeleted: (u: Employee) => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function remove() {
    if (!u) return
    setBusy(true)
    setErr('')
    try {
      await hr.deleteEmployee(u.id)
      onDeleted(u)
      window.location.reload()
    } catch (e) {
      setErr(parseApiError(e).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {u && (
        <motion.div
          key={u.id}
          className="fixed inset-0 z-[60] grid place-items-center p-4"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        >
          <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
          <motion.div
            role="alertdialog" aria-modal="true" aria-label={`Delete ${u.full_name}`}
            initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 340, damping: 30 }}
            className={`relative w-full max-w-sm p-5 shadow-2xl ${t.radius} ${t.root}`}
          >
            <span className={`grid size-10 place-items-center ${t.radius} bg-rose-500/10 text-rose-500`}>
              <Trash2 className="size-5" />
            </span>
            <h3 className={`mt-3 text-base ${t.heading}`}>Delete {u.full_name}?</h3>
            <p className={`mt-1 text-xs ${t.muted}`}>
              This permanently removes their staff account and sign-in access. If you may need their record later, suspend them instead.
            </p>
            <div className="mt-3"><Flash message={err} tone="red" /></div>
            <div className="mt-4 flex justify-end gap-2">
              <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
              <Button t={t} variant="danger" busy={busy} onClick={() => void remove()}>Delete account</Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
