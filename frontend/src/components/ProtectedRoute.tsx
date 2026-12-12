import type { ReactNode } from 'react'
import { Navigate, useParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { homePath } from '../lib/roles'
import { PageLoader } from './PageLoader'

export function FullScreenLoader() {
  return <PageLoader />
}

/** Only lets an employee open their own role's page; anyone else is sent to
 *  theirs (or to login). The receptionist role owns two workspaces — the
 *  shared desk's /branch-receptionist and the member's /receptionist portal —
 *  so the check runs against the user's home path, not just the role. */
export function RoleRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const { roleSlug } = useParams()
  if (loading) return <FullScreenLoader />
  if (!user) return <Navigate to="/login" replace />
  const home = homePath(user)
  if (`/${roleSlug}` !== home) return <Navigate to={home} replace />
  return children
}

export function GuestRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <FullScreenLoader />
  if (user) return <Navigate to={homePath(user)} replace />
  return children
}
