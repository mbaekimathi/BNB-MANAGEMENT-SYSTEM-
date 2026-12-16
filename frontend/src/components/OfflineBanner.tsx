import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, ChevronDown, CloudOff, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { discardEntry, listOutbox, retryEntry, type OutboxEntry } from '../lib/offline/queue'
import { useOfflineStatus } from '../lib/offline/status'
import type { Workspace } from '../lib/workspaces'

/**
 * The offline layer's face — a slim banner over the page content:
 *  - offline          → "you're viewing saved data; new records queue"
 *  - syncing/pending  → progress while the outbox drains
 *  - failed entries   → a review list with retry / discard per record
 *
 * `t` is the workspace theme; pages without one (auth screens) don't mount it.
 * `className` positions the card when it isn't in normal flow (the chat desk
 * mounts it in a flex column rather than page content).
 */
export function OfflineBanner({ t, className }: { t: Workspace['theme']; className?: string }) {
  const { online, pending, failed, syncing } = useOfflineStatus()
  const [review, setReview] = useState(false)
  const [entries, setEntries] = useState<OutboxEntry[]>([])

  /** The review list pulls the outbox only while open — it's a manual tool. */
  useEffect(() => {
    if (!review) return
    void listOutbox().then(setEntries)
  }, [review, pending, failed])

  /** Nothing to report — online, empty queue, nothing failed. */
  if (online && !pending && !failed && !syncing) return null

  const tone = !online ? 'bg-amber-500' : failed ? 'bg-rose-500' : 'bg-sky-500'
  const message = !online
    ? "You're offline — pages show saved data, and new records queue to send automatically when you reconnect."
    : syncing
      ? 'Connection restored — sending queued changes…'
      : pending
        ? `${pending} queued change${pending === 1 ? '' : 's'} waiting to send…`
        : `${failed} change${failed === 1 ? '' : 's'} couldn't sync`

  return (
    <div className={`overflow-hidden ${t.radius} ${t.card} shadow-lg shadow-black/5 ${className ?? 'mb-5'}`}>
      <div className="flex items-center gap-3 px-4 py-3">
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${tone} ${syncing || pending ? 'animate-pulse' : ''}`} />
        {!online ? <CloudOff className="size-4 shrink-0 text-amber-500" /> : failed ? <AlertTriangle className="size-4 shrink-0 text-rose-500" /> : <RefreshCw className={`size-4 shrink-0 text-sky-500 ${syncing ? 'animate-spin' : ''}`} />}
        <p className={`min-w-0 flex-1 text-xs sm:text-sm ${t.muted}`}>
          <span className={`font-semibold ${t.heading}`}>{!online ? 'Offline' : failed ? 'Sync issue' : 'Syncing'}</span>
          {' — '}
          {message}
        </p>
        {failed > 0 && (
          <button
            type="button"
            onClick={() => setReview((r) => !r)}
            className={`inline-flex shrink-0 items-center gap-1 px-3 py-1.5 text-xs font-semibold ${t.radius} ${t.navIdle}`}
          >
            Review <ChevronDown className={`size-3.5 transition-transform ${review ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {review && failed > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <ul className={`divide-y px-4 pb-3 ${t.sidebarDivider}`}>
              {entries
                .filter((e) => e.failed)
                .map((e) => (
                  <li key={e.id} className="flex items-center gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className={`truncate text-sm font-medium ${t.heading}`}>{e.label}</p>
                      <p className={`truncate text-xs ${t.muted}`}>
                        {new Date(e.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        {' · '}
                        {e.method.toUpperCase()} {e.url}
                        {e.error ? ` · ${e.error}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void retryEntry(e.id!)}
                      title="Retry sending"
                      className={`grid size-8 shrink-0 place-items-center rounded-lg ${t.iconButton}`}
                    >
                      <RotateCcw className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void discardEntry(e.id!)}
                      title="Discard — don't send this change"
                      className={`grid size-8 shrink-0 place-items-center rounded-lg text-rose-500 transition hover:bg-rose-500/10`}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </li>
                ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
