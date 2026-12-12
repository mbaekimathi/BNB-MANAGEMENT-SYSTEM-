import type { Employee, Role } from './api'

export const ROLE_SLUGS: Record<Role, string> = {
  admin: 'admin',
  company_manager: 'company-manager',
  it_support: 'it-support',
  company_store_manager: 'company-store-manager',
  branch_store_manager: 'branch-store-manager',
  branch_manager: 'branch-manager',
  branch_receptionist: 'branch-receptionist',
  branch_employee: 'branch-employee',
  branch_housekeeping: 'branch-housekeeping',
}

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  company_manager: 'Company Manager',
  it_support: 'IT Support',
  company_store_manager: 'Company Store Manager',
  branch_store_manager: 'Branch Store Manager',
  branch_manager: 'Branch Manager',
  branch_receptionist: 'Branch Receptionist',
  branch_employee: 'Branch Employee',
  branch_housekeeping: 'Branch Housekeeping',
}

/** Roles that work at a single BnB branch (rather than company-wide). */
export const BRANCH_ROLES: Role[] = ['branch_manager', 'branch_receptionist', 'branch_store_manager', 'branch_employee', 'branch_housekeeping']

export const isBranchRole = (role: Role) => BRANCH_ROLES.includes(role)

/** The personal receptionist's portal slug — they sign in with an employee
 *  code while /branch-receptionist stays the shared front desk's own URL. */
export const PORTAL_SLUG = 'receptionist'

/** Slugs that open a role workspace without being the role's own slug. */
const EXTRA_SLUGS: Record<string, Role> = { [PORTAL_SLUG]: 'branch_receptionist' }

export const rolePath = (role: Role) => `/${ROLE_SLUGS[role]}`

/** The shared front-desk account signs in with the shop's code and carries
 *  `reception_of`; a personal receptionist (employee code) never does. */
export const isDeskAccount = (u: Pick<Employee, 'reception_of'>) => u.reception_of != null

/** The signed-in user's home — a personal receptionist lands on their own
 *  view-only portal; the shared desk account keeps the standalone front desk. */
export const homePath = (u: Pick<Employee, 'role' | 'reception_of'>) =>
  u.role === 'branch_receptionist' && !isDeskAccount(u) ? `/${PORTAL_SLUG}` : rolePath(u.role)

/** Base URL of the role's client list/portal section. The manager reaches it
 *  through "Guest history"; the receptionist through "Clients". */
export const clientPath = (u: Pick<Employee, 'role' | 'reception_of'>) =>
  `${homePath(u)}/${u.role === 'branch_manager' ? 'guest-history' : 'clients'}`

export const roleFromSlug = (slug: string | undefined) =>
  (Object.keys(ROLE_SLUGS) as Role[]).find((r) => ROLE_SLUGS[r] === slug) ??
  (slug ? EXTRA_SLUGS[slug] : undefined)
