import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import ChatApp from './ChatApp.tsx'
import AppErrorBoundary from './components/AppErrorBoundary'
import { installCrashRecovery } from './lib/crash'
import { initPwa } from './lib/pwa'

// Same PWA setup as the portal — this entry carries the Haven Chat manifest,
// so the browser offers it as its own installable app.
initPwa()
installCrashRecovery()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary signInPath="/chat.html">
      <ChatApp />
    </AppErrorBoundary>
  </StrictMode>,
)
