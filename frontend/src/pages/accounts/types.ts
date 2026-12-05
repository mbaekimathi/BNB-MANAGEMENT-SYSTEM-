import type { Employee } from '../../lib/api'
import type { NavItem, WorkspaceTheme } from '../../lib/workspaces'

/** Props every Accounts sub-page gets — the workspace theme and the signed-in user (branch already checked). */
export interface AccountPageProps {
  t: WorkspaceTheme
  me: Employee
  /** The sidebar entry that opened this page — feeds the report header's banner. */
  item?: NavItem
  /** Company roles only — the branch picked on the reports page; undefined = all branches. */
  branch?: number
  /** Scope label for the sheet header — 'All branches' or the picked branch's name. */
  scope?: string
  /** The sub-slug that routed here — pages whose actions sit in the sidebar
   *  as links (the till's 'drawing' / 'edit') read it to pop their dialog. */
  view?: string
}
