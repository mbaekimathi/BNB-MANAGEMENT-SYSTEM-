import { AnimatePresence, motion } from 'framer-motion'
import { CalendarCheck, LogIn, LogOut } from 'lucide-react'
import { useState } from 'react'
import { Button, ErrorNote, Flash, Loading, Panel, Pill } from '../components/hr/ui'
import { parseApiError } from '../lib/api'
import { formatTime, hr, useApi, type ClockAction } from '../lib/hr'
import { useNow } from '../lib/time'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

const at = (date: string, time: string) => new Date(`${date}T${time}`)

/** "8:04:37" — hours:minutes:seconds, always padded. */
function elapsed(totalSeconds: number) {
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

export default function CheckInPage({ item, t }: { item: NavItem; t: WorkspaceTheme }) {
  // `skew` shifts the client clock onto server time so the timer survives clock skew.
  const { data, error, loading, reload, setData } = useApi(async () => {
    const d = await hr.myAttendance()
    return { record: d.record, skew: new Date(d.server_now).getTime() - Date.now() }
  })
  const now = useNow(1000)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState({ text: '', bad: false })

  const skew = data?.skew ?? 0
  const record = data?.record ?? null
  const onShift = !!record?.clock_in && !record.clock_out
  const done = !!record?.clock_out

  const start = record?.clock_in ? at(record.date, record.clock_in) : null
  const end = record?.clock_out ? at(record.date, record.clock_out) : null
  const worked = start ? ((end?.getTime() ?? now.getTime() + skew) - start.getTime()) / 1000 : 0

  async function act(action: ClockAction) {
    setBusy(true)
    setFlash({ text: '', bad: false })
    try {
      const rec = await hr.clock(action)
      setData((d) => (d ? { ...d, record: rec } : d))
      setFlash({
        text: action === 'check-in' ? 'Clocked in — have a great shift.' : 'Clocked out — see you next time.',
        bad: false,
      })
      window.location.reload()
    } catch (err) {
      setFlash({ text: parseApiError(err).message, bad: true })
      reload()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel t={t} className="relative overflow-hidden">
      <div className={`pointer-events-none absolute -left-20 -bottom-28 size-72 rounded-full blur-2xl ${t.glowB}`} />
      {error ? (
        <ErrorNote t={t} message={error} onRetry={reload} />
      ) : loading && !data ? (
        <Loading t={t} rows={1} />
      ) : (
        <div className="relative flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
                <item.icon className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className={`text-sm ${t.heading}`}>{item.label}</p>
                  <Pill tone={onShift ? 'green' : done ? 'blue' : 'slate'}>
                    {onShift ? 'On shift' : done ? 'Shift done' : 'Off shift'}
                  </Pill>
                </div>
                <p className={`mt-0.5 flex items-center gap-1 text-[11px] ${t.muted}`}>
                  <CalendarCheck className="size-3 shrink-0" />
                  {onShift
                    ? `Working since ${formatTime(record!.clock_in)}`
                    : done
                      ? `Today's shift: ${formatTime(record!.clock_in)} – ${formatTime(record!.clock_out)}`
                      : 'Clock in to start tracking your working time.'}
                </p>
              </div>
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2 sm:gap-x-5">
              <div className="flex items-center gap-3 sm:gap-4">
                <div>
                  <p className={`text-[10px] ${t.muted}`}>Clocked in</p>
                  <p className={`text-sm tabular-nums ${t.heading}`}>{formatTime(record?.clock_in ?? null)}</p>
                </div>
                <div>
                  <p className={`text-[10px] ${t.muted}`}>Clocked out</p>
                  <p className={`text-sm tabular-nums ${t.heading}`}>{formatTime(record?.clock_out ?? null)}</p>
                </div>
              </div>
              <p className={`font-mono text-2xl font-semibold tabular-nums tracking-tight sm:text-3xl ${t.heading}`}>
                {elapsed(worked)}
              </p>
              <AnimatePresence mode="wait" initial={false}>
                {!done && (
                  <motion.div
                    key={onShift ? 'check-out' : 'check-in'}
                    initial={{ opacity: 0, y: 8, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -8, scale: 0.96 }}
                    transition={{ duration: 0.18 }}
                  >
                    {onShift ? (
                      <Button t={t} variant="danger" busy={busy} onClick={() => act('check-out')}>
                        <LogOut className="size-4" /> Employee clock out
                      </Button>
                    ) : (
                      <Button t={t} busy={busy} onClick={() => act('check-in')}>
                        <LogIn className="size-4" /> Employee clock in
                      </Button>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
          <Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} />
        </div>
      )}
    </Panel>
  )
}
