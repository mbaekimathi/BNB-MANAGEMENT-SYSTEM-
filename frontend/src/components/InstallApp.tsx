import { ArrowUpRight, Check, Download } from 'lucide-react'
import type { ReactNode } from 'react'
import { useInstallPrompt } from '../lib/pwa'

/** The two installable apps, keyed by the entry page that serves them. */
export const APPS = {
  portal: { name: 'Haven Stays', sub: 'Employee portal', icon: '/icons/icon-192.png', url: '/' },
  chat: { name: 'Haven Chat', sub: 'Front-desk chat', icon: '/icons/chat-192.png', url: '/chat.html' },
} as const

export type AppKey = keyof typeof APPS

/**
 * The "Get the apps" row on the sign-in screens — one tile per installable
 * app. The tile for the page we're on can fire the real install prompt; the
 * other opens its own entry, where its own manifest and prompt take over.
 */
export function GetApps({ here = 'portal' }: { here?: AppKey }) {
  const { canInstall, installed, prompt, manualOnly } = useInstallPrompt()
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4 text-xs uppercase tracking-[0.2em] text-slate-400 dark:text-slate-500">
        <span className="h-px flex-1 bg-slate-300/70 dark:bg-white/10" /> Get the apps
        <span className="h-px flex-1 bg-slate-300/70 dark:bg-white/10" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        {(Object.keys(APPS) as AppKey[]).map((key) => {
          const app = APPS[key]
          const own = key === here
          const badge =
            own && installed ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                <Check className="size-3.5" /> Installed
              </span>
            ) : own && canInstall ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3 py-1 text-[11px] font-semibold text-white dark:bg-white dark:text-slate-900">
                <Download className="size-3.5" /> Install
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-900/5 px-3 py-1 text-[11px] font-semibold text-slate-600 ring-1 ring-inset ring-slate-300/70 dark:bg-white/[0.06] dark:text-slate-300 dark:ring-white/15">
                <ArrowUpRight className="size-3.5" /> {own ? 'Open' : 'Get it'}
              </span>
            )
          const inner = (
            <>
              <img src={app.icon} alt="" className="size-12 rounded-2xl shadow-md shadow-black/10" />
              <span className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">{app.name}</span>
              <span className="-mt-1 text-[11px] text-slate-500 dark:text-slate-400">{app.sub}</span>
              <span className="mt-1.5">{badge}</span>
            </>
          )
          const tile =
            'flex flex-col items-center rounded-2xl border border-slate-200 bg-white px-3 py-4 text-center transition hover:border-gold-500/50 hover:bg-gold-400/10 dark:border-white/10 dark:bg-white/[0.03] dark:hover:border-gold-300/40 dark:hover:bg-white/[0.06]'
          return own && canInstall && !installed ? (
            <button key={key} type="button" onClick={() => void prompt()} className={tile}>
              {inner}
            </button>
          ) : (
            <a key={key} href={app.url} className={tile}>
              {inner}
            </a>
          )
        })}
      </div>
      {!canInstall && !installed && (
        <p className="text-center text-[11px] leading-relaxed text-slate-400 dark:text-slate-500">
          {manualOnly
            ? 'On iPhone or iPad: open the app, then Share → Add to Home Screen.'
            : "Already installed — or open the app and use your browser's install option."}
        </p>
      )}
    </div>
  )
}

/** A plain button that fires the install prompt — renders nothing when the
 *  browser can't install this page (or it's already installed). */
export function InstallAppButton({ className, children }: { className?: string; children: ReactNode }) {
  const { canInstall, installed, prompt } = useInstallPrompt()
  if (!canInstall || installed) return null
  return (
    <button type="button" onClick={() => void prompt()} className={className}>
      {children}
    </button>
  )
}
