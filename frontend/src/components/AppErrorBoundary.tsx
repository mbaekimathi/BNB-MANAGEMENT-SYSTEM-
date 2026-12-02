import { Component, type ReactNode } from 'react'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import { tokens } from '../lib/api'
import { isChunkLoadError, reloadOnce } from '../lib/crash'

interface Props {
  children: ReactNode
  /** Where "sign in again" lands — the chat entry signs in at /chat.html,
   *  the portal at /. */
  signInPath?: string
}

interface State {
  error: Error | null
  reloading: boolean
}

/** Last line of defence — without it any render crash (typically a lazy
 *  chunk that failed to fetch) leaves a blank page. Chunk failures reload
 *  once to pick up the new build; anything else gets a recoverable screen. */
export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, reloading: false }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    if (isChunkLoadError(error) && reloadOnce()) this.setState({ reloading: true })
  }

  signInAgain = () => {
    tokens.clear()
    location.assign(this.props.signInPath ?? '/')
  }

  render() {
    const { error, reloading } = this.state
    if (!error) return this.props.children
    if (reloading) {
      return (
        <div className="grid min-h-dvh place-items-center p-6 text-sm text-slate-500 dark:text-slate-400">
          Updating to the latest version…
        </div>
      )
    }
    return (
      <div className="grid min-h-dvh place-items-center p-6">
        <div className="glass w-full max-w-sm rounded-3xl p-8 text-center">
          <TriangleAlert className="mx-auto size-10 text-gold-500" />
          <h1 className="font-display mt-4 text-2xl font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            The page ran into an unexpected error. Reloading usually fixes it — if it keeps happening, sign in
            again.
          </p>
          <button
            type="button"
            onClick={() => location.reload()}
            className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-gold-300 via-gold-400 to-gold-500 font-semibold text-ink-950 shadow-xl shadow-gold-500/25 transition-shadow hover:shadow-gold-500/40"
          >
            <RefreshCw className="size-4" />
            Reload
          </button>
          <button
            type="button"
            onClick={this.signInAgain}
            className="mt-3 h-12 w-full rounded-2xl text-sm font-medium text-slate-500 transition-colors hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
          >
            Sign in again
          </button>
        </div>
      </div>
    )
  }
}
