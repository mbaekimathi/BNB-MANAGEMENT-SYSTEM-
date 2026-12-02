import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import AppErrorBoundary from './components/AppErrorBoundary'
import { installCrashRecovery } from './lib/crash'
import { initPwa } from './lib/pwa'

// Registers /sw.js (installability + offline shell). Workers left over from
// other apps that once shared this port are unregistered first — a stale one
// served mismatched chunks and blanked the app.
initPwa()
installCrashRecovery()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
)
