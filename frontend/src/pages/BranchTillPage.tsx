import { Building2, Calculator, RefreshCw, Search } from 'lucide-react'
import { useState } from 'react'
import { Button, Empty, ErrorNote, Loading, Panel, Pill } from '../components/hr/ui'
import type { Employee } from '../lib/api'
import { bnb } from '../lib/bnb'
import { useApi } from '../lib/hr'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'
import { HistoryRow } from './accounts/Counter'

const fmtDT = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** The branch's whole till history — every cashier's sessions, each expanding
 *  into the same per-channel report the counter shows. Read-only oversight:
 *  the receptionist holding the till opens and closes it themselves. */
export default function BranchTillPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const { data, error, loading, reload } = useApi(() => bnb.tills({ limit: 500 }))
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Set<number>>(new Set())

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
                <HistoryRow key={s.id} t={t} s={s} i={i} open={open.has(s.id)} onToggle={() => toggle(s.id)} showOwner />
              ))}
            </ul>
          )}
        </Panel>
      )}
    </div>
  )
}
