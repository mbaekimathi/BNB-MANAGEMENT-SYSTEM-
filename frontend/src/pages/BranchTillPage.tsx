import { AnimatePresence } from 'framer-motion'
import { Building2, Calculator, RefreshCw, Search, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Button, Empty, ErrorNote, Flash, Loading, Panel, Pill } from '../components/hr/ui'
import { parseApiError, type Employee } from '../lib/api'
import { bnb, type TillSession } from '../lib/bnb'
import { useApi } from '../lib/hr'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'
import { EditTillDialog, HistoryRow } from './accounts/Counter'
import { Dialog, DialogFooter } from './accounts/Dialog'

const fmtDT = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** The branch's whole till history — every cashier's sessions, each expanding
 *  into the same per-channel report the counter shows. Oversight with a fix
 *  path: the manager can correct a session's entered figures (opening floats,
 *  closing counts, notes) — the computed report re-derives from them. */
export default function BranchTillPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const { data, error, loading, reload } = useApi(() => bnb.tills({ limit: 500 }))
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [editing, setEditing] = useState<TillSession | null>(null)
  const [deleting, setDeleting] = useState<TillSession | null>(null)
  const [flash, setFlash] = useState({ text: '', bad: false })

  const sessions = data ?? []
  const live = sessions.find((s) => s.status === 'open')
  const outOfBalance = sessions.filter((s) => s.status === 'closed' && s.over_short !== null && Number(s.over_short) !== 0).length

  const query = q.trim().toLowerCase()
  const list = query
    ? sessions.filter((s) =>
        [s.opened_by_name, s.closed_by_name, s.note, s.closing_note, fmtDT(s.opened_at), s.closed_at ? fmtDT(s.closed_at) : '']
          .some((v) => v?.toLowerCase().includes(query)),
      )
    : sessions

  const toggle = (id: number) =>
    setOpen((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  return (
    <div className="space-y-4">
      {!me.branch ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there are no till sessions to show."
          />
        </Panel>
      ) : (
        <Panel t={t}>
          <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
                <item.icon className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className={`text-sm ${t.heading}`}>{item.label}</p>
                  {data && <Pill tone={live ? 'green' : 'slate'}>{live ? 'Open' : 'Closed'}</Pill>}
                </div>
                <p className={`mt-0.5 truncate text-[11px] ${t.muted}`}>
                  {data
                    ? `${sessions.length} session${sessions.length === 1 ? '' : 's'} · ${outOfBalance} out of balance${
                        live ? ` · held by ${live.opened_by_name ?? 'a cashier'} since ${fmtDT(live.opened_at)}` : ''
                      }`
                    : item.description}
                </p>
              </div>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <div className="relative">
                <Search className={`pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 ${t.muted}`} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search cashier, date or note"
                  className={`h-9 w-44 bg-transparent pl-8 pr-3 text-xs outline-none focus:ring-2 sm:w-56 ${t.radius} ${t.chip} ${t.ring}`}
                />
              </div>
              <Button t={t} variant="ghost" onClick={reload}>
                <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
              </Button>
              <Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />
            </div>
          </div>

          {error ? (
            <ErrorNote t={t} message={error} onRetry={reload} />
          ) : loading && !data ? (
            <Loading t={t} rows={3} />
          ) : !list.length ? (
            <Empty
              t={t}
              icon={Calculator}
              title={sessions.length ? 'No sessions match your search' : 'No till sessions yet'}
              text={
                sessions.length
                  ? 'Try a different search.'
                  : 'Every till a receptionist opens and closes at this branch is listed here — open one to read its report.'
              }
            />
          ) : (
            <ul className="space-y-2">
              {list.map((s, i) => (
                <HistoryRow key={s.id} t={t} s={s} i={i} open={open.has(s.id)} onToggle={() => toggle(s.id)} showOwner onEdit={setEditing} onDelete={setDeleting} />
              ))}
            </ul>
          )}
        </Panel>
      )}

      <AnimatePresence>
        {editing && (
          <EditTillDialog
            t={t}
            session={editing}
            onClose={() => setEditing(null)}
            onSaved={(msg) => {
              setEditing(null)
              setFlash({ text: msg, bad: false })
              reload()
            }}
          />
        )}
        {deleting && (
          <DeleteTillDialog
            t={t}
            session={deleting}
            onClose={() => setDeleting(null)}
            onDeleted={(msg) => {
              setDeleting(null)
              setFlash({ text: msg, bad: false })
              reload()
            }}
          />
        )}
      </AnimatePresence>
    </div>
  )
}

/** Confirm removing an untouched session — the server still refuses when the
 *  window holds any room sale or transaction. */
function DeleteTillDialog({ t, session, onClose, onDeleted }: { t: WorkspaceTheme; session: TillSession; onClose: () => void; onDeleted: (msg: string) => void }) {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setMessage('')
    try {
      await bnb.deleteTill(session.id)
      onDeleted(`Till session of ${fmtDT(session.opened_at)} deleted.`)
    } catch (err) {
      setMessage(parseApiError(err).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog t={t} title="Delete till session" text={`Opened ${fmtDT(session.opened_at)}${session.opened_by_name ? ` by ${session.opened_by_name}` : ''}`} icon={Trash2} onClose={onClose} onSubmit={submit}
      footer={<DialogFooter t={t} message={message} onClose={onClose} busy={busy} submitLabel="Delete till" />}>
      <p className={`px-5 py-5 text-sm ${t.muted}`}>
        This removes the session and its report from the history. Only a till that saw no room sales and no transactions can be deleted — this can't be undone.
      </p>
    </Dialog>
  )
}
