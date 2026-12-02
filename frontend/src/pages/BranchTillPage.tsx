import { Building2, Calculator, DoorOpen, RefreshCw, Scale, Search } from 'lucide-react'
import { useState } from 'react'
import { Button, Empty, ErrorNote, Loading, PageHeader, Panel, Pill, Stat } from '../components/hr/ui'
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
            text="Your account isn't assigned to a BnB branch, so there are no till sessions to show."
          />
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3">
            <Stat t={t} i={0} icon={Calculator} label="Sessions" value={data ? sessions.length : '—'} hint="opened at this branch" />
            <Stat
              t={t} i={1} icon={DoorOpen} label="Till now" value={data ? (live ? 'Open' : 'Closed') : '—'}
              hint={live ? `held by ${live.opened_by_name ?? 'a cashier'} since ${fmtDT(live.opened_at)}` : 'no session running'}
            />
            <Stat t={t} i={2} icon={Scale} label="Out of balance" value={data ? outOfBalance : '—'} hint="closed over or short" />
          </div>

          <div className="relative sm:max-w-xs">
            <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search cashier, date or note"
              className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
            />
          </div>

          {error ? (
            <Panel t={t}><ErrorNote t={t} message={error} onRetry={reload} /></Panel>
          ) : loading && !data ? (
            <Panel t={t}><Loading t={t} /></Panel>
          ) : (
            <Panel t={t} title="All sessions" actions={<Pill tone="blue">{list.length}</Pill>}>
              {!list.length ? (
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
        </>
      )}
    </div>
  )
}
