import { ArrowUpRight, LogOut, MessageCircle } from 'lucide-react'
import { Suspense } from 'react'
import { BrowserRouter } from 'react-router-dom'
import { OfflineBanner } from './components/OfflineBanner'
import { FullScreenLoader } from './components/ProtectedRoute'
import { useAuth, AuthProvider } from './context/AuthContext'
import { ThemeProvider } from './context/ThemeContext'
import type { Employee } from './lib/api'
import { isDeskAccount } from './lib/roles'
import { THEMES, WORKSPACES } from './lib/workspaces'
import { BotPanel } from './pages/reception/AssistantWidget'
import LoginPage from './pages/LoginPage'

/**
 * Haven Chat — the standalone, separately installable front-desk app
 * (/chat.html). Same WhatsApp-style desk as the portal's /chat section, but
 * full-window with its own manifest and icon.
 */
function Gate() {
  const { user, loading, logout } = useAuth()
  if (loading) return <FullScreenLoader />
  if (!user) return <LoginPage app="chat" onSuccess={() => undefined} />

  // A branch may override the role theme (Branch settings → Company theme).
  const t =
    (user.branch_detail?.theme && THEMES[user.branch_detail.theme]) ||
    WORKSPACES[user.role]?.theme ||
    WORKSPACES.branch_receptionist.theme

  /** The chat desk belongs to the shared front-desk account — a personal
   *  receptionist's portal has no check-in tools, this one included. */
  if (!isDeskAccount(user)) return <WrongRole user={user} onLogout={logout} />

  return (
    <div className="flex h-dvh w-full flex-col">
      <OfflineBanner t={t} className="mx-4 mt-4 mb-4 shrink-0 sm:mx-6" />
      <div className="min-h-0 flex-1">
        <Suspense fallback={<FullScreenLoader />}>
          <BotPanel me={user} t={t} full onClose={() => (window.location.href = '/')} />
        </Suspense>
      </div>
    </div>
  )
}

/** Signed in with a non-receptionist role — the desk is front-desk only. */
function WrongRole({ user, onLogout }: { user: Employee; onLogout: () => Promise<void> }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-[#efeae2] p-4 dark:bg-[#0b141a]">
      <div className="w-full max-w-sm rounded-2xl bg-white p-8 text-center shadow-xl dark:bg-[#111b21]">
        <span className="mx-auto grid size-14 place-items-center rounded-full bg-[#00a884]/15 text-[#008069] dark:text-[#00a884]">
          <MessageCircle className="size-7" />
        </span>
        <h1 className="mt-4 text-lg font-semibold text-[#111b21] dark:text-[#e9edef]">Haven Chat is for the front desk</h1>
        <p className="mt-2 text-sm leading-relaxed text-[#54656f] dark:text-[#8696a0]">
          The shop's shared reception sign-in opens the chat desk — you're signed in as {user.role_label}. Continue in
          the main portal instead.
        </p>
        <div className="mt-6 flex flex-col gap-2">
          <a
            href="/"
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#00a884] text-sm font-semibold text-white transition hover:bg-[#008069]"
          >
            Open Haven Stays <ArrowUpRight className="size-4" />
          </a>
          <button
            type="button"
            onClick={() => void onLogout()}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl text-sm font-medium text-[#54656f] transition hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/10"
          >
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      </div>
    </div>
  )
}

export default function ChatApp() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <Gate />
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  )
}
