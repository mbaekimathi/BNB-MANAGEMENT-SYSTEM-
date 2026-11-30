import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import ChatApp from './ChatApp.tsx'
import { initPwa } from './lib/pwa'

// Same PWA setup as the portal — this entry carries the Haven Chat manifest,
// so the browser offers it as its own installable app.
initPwa()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ChatApp />
  </StrictMode>,
)
