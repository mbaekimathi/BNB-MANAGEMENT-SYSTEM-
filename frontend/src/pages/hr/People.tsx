import { AnimatePresence, motion } from 'framer-motion'
import { Ban, Building2, Camera, Check, CircleAlert, CircleCheck, Eye, EyeOff, Loader2, Mail, Pencil, Phone, Search, ShieldCheck, UserCheck, UserPlus, Users, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button, Empty, ErrorNote, Flash, Input, Loading, Panel, Person, Pill, Row, Select } from '../../components/hr/ui'
import { parseApiError, type Employee, type FieldErrors, type Role } from '../../lib/api'
import { bnb } from '../../lib/bnb'
import { formatDate, hr, useApi, STATUS_TONE } from '../../lib/hr'
import { shrinkPhoto } from '../../lib/image'
import { isBranchRole, ROLE_LABELS } from '../../lib/roles'
import type { WorkspaceTheme } from '../../lib/workspaces'
import { EmployeeEditor } from './EmployeeEditor'
import type { HrPageProps } from './types'

const ROLES = Object.entries(ROLE_LABELS) as [Role, string][]

function useDebounced(value: string, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return v
}

/** Roles the signed-in person is allowed to give out. */
const assignable = (me: Employee) => ROLES.filter(([r]) => r !== 'admin' || me.role === 'admin')
const canEditDetails = (me: Employee, u: Employee) => u.role !== 'admin' || me.role === 'admin'
const canEdit = (me: Employee, u: Employee) => u.id !== me.id && canEditDetails(me, u)

export function EmployeeRecords({ t, me }: HrPageProps) {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [role, setRole] = useState('')
  const query = useDebounced(q)
  const { data, error, loading, reload, setData } = useApi(
    () => hr.employees({ q: query, status, role, sort: 'name' }),
    [query, status, role],
  )
  const [busy, setBusy] = useState<number | null>(null)
  const [flash, setFlash] = useState({ text: '', bad: false })
  const [editing, setEditing] = useState<Employee | null>(null)
  const [registering, setRegistering] = useState(false)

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
    try {
      const next = u.status === 'active' ? await hr.suspend(u.id) : await hr.activate(u.id)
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
    <Panel
      t={t}
      title={data ? `${data.length} ${data.length === 1 ? 'employee' : 'employees'}` : 'Employees'}
      actions={
        <Button t={t} onClick={() => setRegistering(true)}>
          <UserPlus className="size-3.5" /> Register employee
        </Button>
      }
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_11rem_11rem]">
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
      </div>
      <div className="mb-3"><Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} /></div>
      {error ? (
        <ErrorNote t={t} message={error} onRetry={reload} />
      ) : loading && !data ? (
        <Loading t={t} />
      ) : !data?.length ? (
        <Empty t={t} icon={Users} title="No employees found" text="Try a different search or filter." />
      ) : (
        <div className="overflow-x-auto">
          <table className="rtable w-full min-w-[760px] table-fixed border-collapse">
            <thead>
              <tr className={`border-b ${t.sidebarDivider}`}>
                <th className={th}>Employee</th>
                <th className={`w-52 ${th}`}>Contact</th>
                <th className={`w-44 ${th}`}>Branch</th>
                <th className={`w-24 ${th}`}>Joined</th>
                <th className={`w-24 ${th}`}>Status</th>
                <th className={`w-24 ${th} text-right`}>Actions</th>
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
                        {canEditDetails(me, u) && (
                          <button
                            type="button" aria-label={`Edit ${u.full_name}`} title="Edit"
                            onClick={() => setEditing(u)}
                            className={`grid size-8 place-items-center ${t.radius} ${t.muted} hover:text-sky-500`}
                          >
                            <Pencil className="size-4" />
                          </button>
                        )}
                        {canEdit(me, u) && (
                          <button
                            type="button"
                            aria-label={`${u.status === 'active' ? 'Suspend' : 'Activate'} ${u.full_name}`}
                            title={u.status === 'active' ? 'Suspend' : 'Activate'}
                            disabled={busy === u.id}
                            onClick={() => toggle(u)}
                            className={`grid size-8 place-items-center ${t.radius} ${t.muted} disabled:opacity-40 ${u.status === 'active' ? 'hover:text-rose-500' : 'hover:text-emerald-500'}`}
                          >
                            {busy === u.id ? <Loader2 className="size-4 animate-spin" /> : u.status === 'active' ? <Ban className="size-4" /> : <CircleCheck className="size-4" />}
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
      <EmployeeEditor t={t} me={me} employee={editing} onClose={() => setEditing(null)} onSaved={saved} />
      <RegisterEmployee t={t} me={me} open={registering} onClose={() => setRegistering(false)} onSaved={registered} />
    </Panel>
  )
}

const blankEmployee = {
  first_name: '', last_name: '', email: '', phone: '', code: '',
  role: 'branch_employee' as Role, password: '', confirm_password: '',
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
type CheckStatus = 'idle' | 'checking' | 'available' | 'taken'

/** Register an employee directly — any role, and a branch for branch roles.
 *  The account starts active so they can sign in right away. Shared by the
 *  HR employee records page and the admin's staff accounts page. */
export function RegisterEmployee({ t, me, open, onClose, onSaved }: { t: WorkspaceTheme; me: Employee; open: boolean; onClose: () => void; onSaved: (u: Employee) => void }) {
  return (
    <AnimatePresence>
      {open && <RegisterEmployeeForm t={t} me={me} onClose={onClose} onSaved={onSaved} />}
    </AnimatePresence>
  )
}

function RegisterEmployeeForm({ t, me, onClose, onSaved }: { t: WorkspaceTheme; me: Employee; onClose: () => void; onSaved: (u: Employee) => void }) {
  const [form, setForm] = useState(blankEmployee)
  const [branch, setBranch] = useState('')
  const branches = useApi(bnb.branches)
  const [photo, setPhoto] = useState<File | null>(null)
  const [showPw, setShowPw] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [codeStatus, setCodeStatus] = useState<CheckStatus>('idle')
  const [emailStatus, setEmailStatus] = useState<CheckStatus>('idle')
  const codeSeq = useRef(0)
  const emailSeq = useRef(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const preview = useMemo(() => (photo ? URL.createObjectURL(photo) : null), [photo])
  const initials = `${form.first_name[0] ?? ''}${form.last_name[0] ?? ''}`.toUpperCase()
  const branchRole = isBranchRole(form.role)

  useEffect(() => {
    if (!preview) return
    return () => URL.revokeObjectURL(preview)
  }, [preview])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Live availability lookups — debounced like the branch code check.
  useEffect(() => {
    const seq = ++codeSeq.current
    const timer = setTimeout(() => {
      if (form.code.length !== 6) return setCodeStatus('idle')
      setCodeStatus('checking')
      hr.checkEmployeeCode(form.code)
        .then((r) => codeSeq.current === seq && setCodeStatus(r.available ? 'available' : 'taken'))
        .catch(() => codeSeq.current === seq && setCodeStatus('idle'))
    }, 300)
    return () => clearTimeout(timer)
  }, [form.code])

  useEffect(() => {
    const seq = ++emailSeq.current
    const timer = setTimeout(() => {
      if (!EMAIL_RE.test(form.email)) return setEmailStatus('idle')
      setEmailStatus('checking')
      hr.checkEmployeeEmail(form.email)
        .then((r) => emailSeq.current === seq && setEmailStatus(r.available ? 'available' : 'taken'))
        .catch(() => emailSeq.current === seq && setEmailStatus('idle'))
    }, 300)
    return () => clearTimeout(timer)
  }, [form.email])

  const set = (k: keyof typeof blankEmployee) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function pickPhoto(f: File | undefined) {
    if (!f) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) return setErrors((e) => ({ ...e, photo: 'Use a JPG, PNG or WebP picture.' }))
    try {
      setPhoto(await shrinkPhoto(f))
      setErrors((e) => ({ ...e, photo: '' }))
    } catch {
      setErrors((e) => ({ ...e, photo: "This picture couldn't be read. Try another one." }))
    }
  }

  function validate(): FieldErrors {
    const errs: FieldErrors = {}
    if (!form.first_name.trim()) errs.first_name = 'Required'
    if (!form.last_name.trim()) errs.last_name = 'Required'
    if (!EMAIL_RE.test(form.email.trim())) errs.email = 'Enter a valid email address.'
    if (!/^\+?[\d\s-]{9,20}$/.test(form.phone.trim())) errs.phone = 'Enter a valid phone number.'
    if (!/^\d{6}$/.test(form.code)) errs.code = 'Choose a 6-digit code — the employee uses it to sign in.'
    if (branchRole && !branch) errs.branch = 'Choose which branch they will work at.'
    if (/^\d{6}$/.test(form.password)) {
      if (form.password === form.code) errs.password = "The 6-digit password can't be the same as the sign-in code."
    } else if (form.password.length < 8) errs.password = 'Use a 6-digit number or at least 8 characters.'
    if (form.confirm_password !== form.password) errs.confirm_password = 'Passwords do not match.'
    return errs
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    const errs = validate()
    if (codeStatus === 'taken') errs.code = 'This code is already used by an employee or a branch.'
    if (emailStatus === 'taken') errs.email = 'Another employee already uses this email.'
    setErrors(errs)
    setMessage('')
    if (Object.keys(errs).length) return
    setSaving(true)
    try {
      onSaved(
        await hr.createEmployee(
          { ...form, email: form.email.trim(), phone: form.phone.trim(), branch: branchRole && branch ? Number(branch) : undefined },
          photo ?? undefined,
        ),
      )
      window.location.reload()
    } catch (err) {
      const { message, fields } = parseApiError(err)
      setErrors(fields)
      setMessage(message)
    } finally {
      setSaving(false)
    }
  }

  const hint = (status: CheckStatus, free: string, used: string) =>
    status === 'idle' ? null : (
      <p
        className={`mt-1 flex items-center gap-1 text-[11px] ${
          status === 'available' ? 'text-emerald-600 dark:text-emerald-400' : status === 'taken' ? 'text-rose-500' : t.muted
        }`}
        role="status"
      >
        {status === 'checking' && <Loader2 className="size-3 animate-spin" />}
        {status === 'available' && <Check className="size-3" />}
        {status === 'taken' && <CircleAlert className="size-3" />}
        {status === 'checking' ? 'Checking…' : status === 'available' ? free : used}
      </p>
    )

  return (
    <motion.div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.form
        onSubmit={save}
        role="dialog"
        aria-modal="true"
        aria-label="Register employee"
        noValidate
        initial={{ scale: 0.94, y: 12 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <UserPlus className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Register employee</h3>
              <p className={`text-xs ${t.muted}`}>Give them a role — and a branch for branch staff — and they can sign in right away.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <section className="flex items-center gap-4">
            <span className={`relative grid size-20 shrink-0 place-items-center overflow-hidden ring-2 ${t.radius} ${t.ring}`}>
              {preview ? (
                <img src={preview} alt="" className="size-full object-cover" />
              ) : (
                <span className="grid size-full place-items-center bg-gradient-to-br from-slate-400 to-slate-600 text-lg font-semibold text-white">{initials || <UserCheck className="size-7" />}</span>
              )}
            </span>
            <div className="flex flex-wrap gap-2">
              <Button t={t} variant="ghost" onClick={() => fileRef.current?.click()}><Camera className="size-3.5" />{preview ? 'Change picture' : 'Add picture (optional)'}</Button>
              {preview && <Button t={t} variant="danger" onClick={() => setPhoto(null)}><Camera className="size-3.5" />Remove</Button>}
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void pickPhoto(e.target.files?.[0]); e.target.value = '' }} />
              {errors.photo && <p className="w-full text-[11px] text-rose-500">{errors.photo}</p>}
            </div>
          </section>

          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Personal details</legend>
            <Input t={t} label="First name" autoComplete="off" value={form.first_name} onChange={set('first_name')} error={errors.first_name} required />
            <Input t={t} label="Last name" autoComplete="off" value={form.last_name} onChange={set('last_name')} error={errors.last_name} required />
            <div>
              <Input t={t} label="Personal email" type="email" autoComplete="off" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value.toLowerCase() }))} error={errors.email} required />
              {!errors.email && hint(emailStatus, 'This email is available.', 'Another employee already uses this email.')}
            </div>
            <Input t={t} label="Phone number" type="tel" autoComplete="off" value={form.phone} onChange={set('phone')} error={errors.phone} required />
          </fieldset>

          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Work access</legend>
            <div>
              <Input
                t={t} label="6-digit sign-in code" inputMode="numeric" maxLength={6} pattern="\d{6}" value={form.code}
                onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.replace(/\D/g, '').slice(0, 6) }))} error={errors.code} required
              />
              {!errors.code && hint(codeStatus, 'This code is available.', 'This code is already used by an employee or a branch.')}
            </div>
            <Select t={t} label="Role" value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as Role }))} error={errors.role}>
              {assignable(me).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
            {branchRole ? (
              <Select t={t} label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)} error={errors.branch} required>
                <option value="">{branches.data?.length ? 'Choose branch…' : 'No branches registered yet'}</option>
                {(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            ) : (
              <p className={`self-end pb-2 text-[11px] ${t.muted}`}>Company roles aren't allocated to a branch.</p>
            )}
          </fieldset>

          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Password</legend>
            <Input t={t} label="Password" type={showPw ? 'text' : 'password'} autoComplete="new-password" value={form.password} onChange={set('password')} error={errors.password} required />
            <Input t={t} label="Confirm password" type={showPw ? 'text' : 'password'} autoComplete="new-password" value={form.confirm_password} onChange={set('confirm_password')} error={errors.confirm_password} required />
            <button type="button" onClick={() => setShowPw((s) => !s)} className={`inline-flex items-center gap-1.5 text-xs sm:col-span-2 ${t.muted}`}>
              {showPw ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}{showPw ? 'Hide passwords' : 'Show passwords'}
            </button>
            <p className={`text-[11px] sm:col-span-2 ${t.muted}`}>A 6-digit number (not the same as the sign-in code) or 8+ characters.</p>
          </fieldset>
        </div>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Flash message={message} tone="red" />
          <div className="flex justify-end gap-2">
            <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
            <Button t={t} type="submit" busy={saving}>Register employee</Button>
          </div>
        </footer>
      </motion.form>
    </motion.div>
  )
}

export function PendingActivation({ t, me }: HrPageProps) {
  const { data, error, loading, reload, setData } = useApi(() => hr.employees({ status: 'pending' }))
  const branches = useApi(bnb.branches)
  const [roles, setRoles] = useState<Record<number, Role>>({})
  const [branchSel, setBranchSel] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState<number | null>(null)
  const [flash, setFlash] = useState({ text: '', bad: false })

  async function decide(u: Employee, approve: boolean) {
    const role = roles[u.id] ?? u.role
    const branchId = branchSel[u.id] ? Number(branchSel[u.id]) : null
    if (approve && isBranchRole(role) && !branchId) {
      setFlash({ text: `Pick which branch ${u.full_name} will work at.`, bad: true })
      return
    }
    setBusy(u.id)
    try {
      const next = approve ? await hr.activate(u.id, role, branchId) : await hr.suspend(u.id)
      setData((list) => list?.filter((x) => x.id !== u.id) ?? null)
      setFlash({
        text: approve
          ? `${next.full_name} is active as ${next.role_label}${next.branch_name ? ` at ${next.branch_name}` : ''}. They can sign in now.`
          : `${next.full_name}'s sign-up was declined.`,
        bad: false,
      })
      window.location.reload()
    } catch (e) {
      setFlash({ text: parseApiError(e).message, bad: true })
    } finally {
      setBusy(null)
    }
  }

  return (
    <Panel t={t} title={data ? `${data.length} waiting for approval` : 'Waiting for approval'}>
      <div className="mb-3"><Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} /></div>
      {error ? (
        <ErrorNote t={t} message={error} onRetry={reload} />
      ) : loading && !data ? (
        <Loading t={t} />
      ) : !data?.length ? (
        <Empty t={t} icon={UserCheck} title="No one is waiting" text="New sign-ups will appear here until you approve them." />
      ) : (
        <ul className="space-y-2">
          <AnimatePresence initial={false}>
            {data.map((u, i) => (
              <Row key={u.id} t={t} i={i}>
                <div className="min-w-0 flex-1"><Person t={t} user={u} sub={`${u.code} · signed up ${formatDate(u.created_at)}`} /></div>
                <div className={`flex min-w-0 flex-col gap-0.5 text-xs sm:w-52 ${t.muted}`}>
                  <span className="truncate">{u.email}</span>
                  <span>{u.phone}</span>
                </div>
                <div className="flex flex-col gap-2 sm:w-52">
                  <Select t={t} aria-label="Role to give" value={roles[u.id] ?? u.role} onChange={(e) => setRoles((r) => ({ ...r, [u.id]: e.target.value as Role }))}>
                    {assignable(me).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </Select>
                  {isBranchRole(roles[u.id] ?? u.role) && (
                    <Select
                      t={t}
                      aria-label="Branch to allocate"
                      value={branchSel[u.id] ?? ''}
                      onChange={(e) => setBranchSel((s) => ({ ...s, [u.id]: e.target.value }))}
                    >
                      <option value="">{branches.data?.length ? 'Choose branch…' : 'No branches registered yet'}</option>
                      {(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </Select>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button t={t} busy={busy === u.id} onClick={() => decide(u, true)}>Approve</Button>
                  <Button t={t} variant="danger" disabled={busy === u.id} onClick={() => decide(u, false)}>Decline</Button>
                </div>
              </Row>
            ))}
          </AnimatePresence>
        </ul>
      )}
    </Panel>
  )
}

export function RoleAssignment({ t, me }: HrPageProps) {
  const [filter, setFilter] = useState<Role | ''>('')
  const [q, setQ] = useState('')
  const { data, error, loading, reload, setData } = useApi(() => hr.employees({ sort: 'name' }))
  const [busy, setBusy] = useState<number | null>(null)
  const [flash, setFlash] = useState({ text: '', bad: false })

  const counts = useMemo(() => {
    const c: Partial<Record<Role, number>> = {}
    data?.forEach((u) => (c[u.role] = (c[u.role] ?? 0) + 1))
    return c
  }, [data])
  const list = (data ?? []).filter(
    (u) => (!filter || u.role === filter) && (!q || `${u.full_name} ${u.code}`.toLowerCase().includes(q.toLowerCase())),
  )

  async function change(u: Employee, role: Role) {
    setBusy(u.id)
    try {
      const next = await hr.updateEmployee(u.id, { role })
      setData((l) => l?.map((x) => (x.id === u.id ? next : x)) ?? null)
      setFlash({ text: `${next.full_name} is now ${next.role_label}.`, bad: false })
      window.location.reload()
    } catch (e) {
      setFlash({ text: parseApiError(e).message, bad: true })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setFilter('')} className={`px-3 py-1.5 text-xs transition ${t.radius} ${filter === '' ? t.navActive : t.chip}`}>
          Everyone · {data?.length ?? 0}
        </button>
        {ROLES.map(([v, l]) => (
          <button key={v} type="button" onClick={() => setFilter(v)} className={`px-3 py-1.5 text-xs transition ${t.radius} ${filter === v ? t.navActive : t.chip}`}>
            {l} · {counts[v] ?? 0}
          </button>
        ))}
      </div>
      <Panel t={t} title="Change a role" actions={<div className="w-full sm:w-64"><Input t={t} placeholder="Find by name or code" value={q} onChange={(e) => setQ(e.target.value)} /></div>}>
        <div className="mb-3"><Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} /></div>
        {error ? (
          <ErrorNote t={t} message={error} onRetry={reload} />
        ) : loading && !data ? (
          <Loading t={t} />
        ) : !list.length ? (
          <Empty t={t} icon={ShieldCheck} title="No one has this role yet" />
        ) : (
          <ul className="space-y-2">
            {list.map((u, i) => (
              <Row key={u.id} t={t} i={i}>
                <div className="min-w-0 flex-1"><Person t={t} user={u} sub={u.code} /></div>
                <Pill tone={STATUS_TONE[u.status]}>{u.status_label}</Pill>
                <div className="sm:w-60">
                  {canEdit(me, u) ? (
                    <Select t={t} aria-label={`Role for ${u.full_name}`} value={u.role} disabled={busy === u.id} onChange={(e) => change(u, e.target.value as Role)}>
                      {assignable(me).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </Select>
                  ) : (
                    <p className={`text-xs ${t.muted}`}>{u.role_label} · {u.id === me.id ? "that's you" : 'Admin only'}</p>
                  )}
                </div>
              </Row>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}
