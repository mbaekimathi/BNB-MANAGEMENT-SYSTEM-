import { Building2 } from 'lucide-react'
import { useState, type ComponentType } from 'react'
import { Empty, PageHeader, Panel, Select } from '../components/hr/ui'
import type { Employee } from '../lib/api'
import { bnb } from '../lib/bnb'
import { useApi } from '../lib/hr'
import { isBranchRole } from '../lib/roles'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'
import ClientReport from './accounts/ClientReport'
import MoneyFlowReport from './accounts/MoneyFlowReport'
import PackageReport from './accounts/PackageReport'
import ReferralReport from './accounts/ReferralReport'
import Report from './accounts/Report'
import RoomReport from './accounts/RoomReport'
import type { AccountPageProps } from './accounts/types'

/** Reports section pages — one per sidebar link. '' is the money flow report. */
const PAGES: Record<string, ComponentType<AccountPageProps>> = {
  '': MoneyFlowReport,
  cash: Report,
  rooms: RoomReport,
  clients: ClientReport,
  referrals: ReferralReport,
  packages: PackageReport,
}

export default function ReportsPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const Page = PAGES[item.slug] ?? Report
  /** Company roles have no branch — they report across all of them and filter per branch. */
  const companyWide = !isBranchRole(me.role)
  const branches = useApi(() => (companyWide ? bnb.branches() : Promise.resolve(null)), [companyWide])
  const [branch, setBranch] = useState('')
  const scope = branch
    ? ((branches.data ?? []).find((b) => String(b.id) === branch)?.name ?? 'Branch')
    : 'All branches'

  return (
    <div className="space-y-5">
      <PageHeader t={t} icon={item.icon} title={item.label} text={item.description} />
      {companyWide ? (
        <>
          <Panel t={t} title="Branch">
            <Select
              t={t}
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              aria-label="Filter reports by branch"
              className="sm:max-w-xs"
            >
              <option value="">All branches</option>
              {(branches.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Panel>
          <div data-report-root className="space-y-5">
            <Page t={t} me={me} branch={branch ? Number(branch) : undefined} scope={scope} />
          </div>
        </>
      ) : !me.branch ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there are no reports to show. Ask your manager or IT support to allocate you."
          />
        </Panel>
      ) : (
        <div data-report-root className="space-y-5">
          <Page t={t} me={me} />
        </div>
      )}
    </div>
  )
}
