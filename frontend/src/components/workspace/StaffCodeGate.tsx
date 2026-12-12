import { AnimatePresence, motion } from 'framer-motion'
import { ShieldCheck, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { setStaffCodeAsker } from '../../lib/api'
import type { WorkspaceTheme } from '../../lib/workspaces'
import { Button, PinField } from '../hr/ui'

/** The shared front-desk approval prompt. Desk writes from a `reception_of`
 *  account bounce on `staff_code`; the API layer calls the registered asker,
 *  this dialog collects a receptionist's 6-digit code and the write retries
 *  with it — the record then files under the approver instead of the shared
 *  sign-in. Personal accounts never see it: their writes pass without a
 *  code. */
export function StaffCodeGate({ t }: { t: WorkspaceTheme }) {
  const [req, setReq] = useState<{ message: string; resolve: (code: string | null) => void } | null>(null)

  useEffect(() => {
    setStaffCodeAsker(
      (message?: string) => new Promise<string | null>((resolve) => setReq({ message: message ?? '', resolve })),
    )
    return () => setStaffCodeAsker(null)
  }, [])

  return (
    <AnimatePresence>
      {req && (
        <StaffCodePrompt
          t={t}
          message={req.message}
          onApprove={(code) => {
            req.resolve(code)
            setReq(null)
          }}
          onCancel={() => {
            req.resolve(null)
            setReq(null)
          }}
        />
      )}
    </AnimatePresence>
  )
}

function StaffCodePrompt({ t, message, onApprove, onCancel }: {
  t: WorkspaceTheme
  message: string
  onApprove: (code: string) => void
  onCancel: () => void
}) {
  const [code, setCode] = useState('')
  const ready = /^\d{6}$/.test(code)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  function submit(e: FormEvent) {
    e.preventDefault()
    if (ready) onApprove(code)
  }

  return createPortal(
    <motion.div
      className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onCancel} className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm" />
      <motion.form
        onSubmit={submit}
        role="dialog" aria-modal="true" aria-label="Approve this action"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-sm flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <ShieldCheck className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Approve this action</h3>
              <p className={`text-xs ${t.muted}`}>Shared front desk — a receptionist approves it under their name.</p>
            </div>
          </div>
          <button type="button" onClick={onCancel} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="px-5 py-6">
          <PinField t={t} value={code} onChange={setCode} onComplete={onApprove} />
          {message && <p className="mt-3 text-center text-[11px] text-rose-500">{message}</p>}
        </div>

        <footer className="border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <div className="flex justify-end gap-2">
            <Button t={t} variant="ghost" onClick={onCancel}>Cancel</Button>
            <Button t={t} type="submit" disabled={!ready}>
              <ShieldCheck className="size-3.5" /> Approve
            </Button>
          </div>
        </footer>
      </motion.form>
    </motion.div>,
    document.body,
  )
}
