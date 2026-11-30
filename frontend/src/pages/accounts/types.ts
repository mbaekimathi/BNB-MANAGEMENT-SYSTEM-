import type { Employee } from '../../lib/api'
import type { WorkspaceTheme } from '../../lib/workspaces'

/** Props every Accounts sub-page gets — the workspace theme and the signed-in user (branch already checked). */
export interface AccountPageProps {
  t: WorkspaceTheme
  me: Employee
  /** Company roles only — the branch picked on the reports page; undefined = all branches. */
  branch?: number
  /** Scope label for the sheet header — 'All branches' or the picked branch's name. */
  scope?: string
}
