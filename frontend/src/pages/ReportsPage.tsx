import { Building2 } from 'lucide-react'
import { useState, type ComponentType } from 'react'
import { useLocation } from 'react-router-dom'
import { Empty, PageHeader, Panel, Select } from '../components/hr/ui'
import type { Employee } from '../lib/api'
import { bnb } from '../lib/bnb'
import { useApi } from '../lib/hr'
import { isBranchRole } from '../lib/roles'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'
import ClientReport from './accounts/ClientReport'
import CreditReport from './accounts/CreditReport'
import ExpensesReport from './accounts/ExpensesReport'
import KraStatement from './accounts/KraStatement'
import MoneyFlowReport from './accounts/MoneyFlowReport'
import MpesaStatement from './accounts/MpesaStatement'
import PackageReport from './accounts/PackageReport'
import PrepaymentReport from './accounts/PrepaymentReport'
import ReferralReport from './accounts/ReferralReport'
import Report from './accounts/Report'
import RoomReport from './accounts/RoomReport'
import WithdrawalStatement from './accounts/WithdrawalStatement'
import type { AccountPageProps } from './accounts/types'

/** Reports section pages — one per sidebar link. '' is the money flow report. */
const PAGES: Record<string, ComponentType<AccountPageProps>> = {
  '': MoneyFlowReport,
  cash: Report,
  expenses: ExpensesReport,
  rooms: RoomReport,
  clients: ClientReport,
  referrals: ReferralReport,
  packages: PackageReport,
  prepayments: PrepaymentReport,
  credit: CreditReport,
  'mpesa-statement': MpesaStatement,
  'withdrawal-statement': WithdrawalStatement,
  'kra-statement': KraStatement,
}

export default function ReportsPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const Page = PAGES[item.slug] ?? Report
  /** Company roles have no branch — they report across all of them and filter per branch. */
  const companyWide = !isBranchRole(me.role)
  const branches = useApi(() => (companyWide ? bnb.branches() : Promise.resolve(null)), [companyWide])
  /** A room tile on the company board links here with the room's branch in
   *  router state — the picker opens already scoped to it. */
  const { state } = useLocation()
  const [branch, setBranch] = useState(() => String((state as { branch?: number } | null)?.branch ?? ''))
  const scope = branch
    ? ((branches.data ?? []).find((b) => String(b.id) === branch)?.name ?? 'Branch')
    : 'All branches'

  return (
    <div className="space-y-5">
      {companyWide ? (
        <>
          <Panel t={t} title="Branch">
            <div className="sm:max-w-xs">
              <Select
                t={t}
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                aria-label="Filter reports by branch"
              >
                <option value="">All branches</option>
                {(branches.data ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </div>
          </Panel>
          <div data-report-root className="space-y-5">
            <Page t={t} me={me} item={item} branch={branch ? Number(branch) : undefined} scope={scope} />
          </div>
        </>
      ) : !me.branch ? (
        <>
          <PageHeader t={t} icon={item.icon} title={item.label} text={item.description} />
          <Panel t={t}>
            <Empty
              t={t}
              icon={Building2}
              title="No branch allocated yet"
              text="Your account isn't assigned to a BnB branch, so there are no reports to show. Ask your manager or IT support to allocate you."
            />
          </Panel>
        </>
      ) : (
        <div data-report-root className="space-y-5">
          <Page t={t} me={me} item={item} />
        </div>
      )}
    </div>
  )
}
