import { useEffect, useReducer } from 'react'

/** Chrome/Edge's install-prompt event — not in the standard DOM lib types. */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferredPrompt: BeforeInstallPromptEvent | null = null
let installed = false
let started = false
const listeners = new Set<() => void>()

const notify = () => listeners.forEach((fn) => fn())

const runningInstalled = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  // iOS Safari's own flag
  (navigator as { standalone?: boolean }).standalone === true

/**
 * Call once from each entry (main.tsx / chat.tsx). Registers /sw.js — any
 * worker left over from another app on this port is removed first (a stale
 * one once served mismatched chunks and blanked the app) — and captures the
 * browser's install prompt for the current page's manifest.
 */
export function initPwa() {
  installed = installed || runningInstalled()
  if (!started) {
    started = true
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault()
      deferredPrompt = e as BeforeInstallPromptEvent
      notify()
    })
    window.addEventListener('appinstalled', () => {
      installed = true
      deferredPrompt = null
      notify()
    })
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) =>
        Promise.all(regs.filter((r) => !r.active?.scriptURL.endsWith('/sw.js')).map((r) => r.unregister())).then(() =>
          navigator.serviceWorker.register('/sw.js'),
        ),
      )
      .catch(() => undefined)
  }
}

/** Live view of the browser's install state for the current page's app. */
export function useInstallPrompt() {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    listeners.add(bump)
    return () => {
      listeners.delete(bump)
    }
  }, [])
  return {
    /** The browser granted an install prompt for this page's manifest. */
    canInstall: Boolean(deferredPrompt),
    /** Running as an installed app (or the install just completed). */
    installed: installed || runningInstalled(),
    /** Browsers that never fire beforeinstallprompt (iOS Safari, Firefox)
     *  install via the browser menu instead. */
    manualOnly: !('BeforeInstallPromptEvent' in window) && !deferredPrompt,
    /** Show the install prompt; resolves true if the user accepted. */
    async prompt() {
      if (!deferredPrompt) return false
      await deferredPrompt.prompt()
      const { outcome } = await deferredPrompt.userChoice
      deferredPrompt = null
      notify()
      return outcome === 'accepted'
    },
  }
}
