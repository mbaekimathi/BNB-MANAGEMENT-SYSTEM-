import { AnimatePresence, motion } from 'framer-motion'
import { useState, type KeyboardEvent } from 'react'
import { Input } from '../../components/hr/ui'
import type { Supplier } from '../../lib/bnb'
import type { WorkspaceTheme } from '../../lib/workspaces'

type Field = 'name' | 'phone'

/** Subscriber digits — phones are stored normalized (+254…) while staff type
 *  local format (0712…); both reduce to the same digits for matching. */
const subscriber = (v: string) => {
  const d = v.replace(/\D/g, '').replace(/^0+/, '')
  return d.startsWith('254') ? d.slice(3) : d
}

/** Supplier name + phone with live suggestions — typing in either field
 *  filters the branch's known suppliers on both name and phone; picking a
 *  row fills both fields. A new name is registered into the system on save
 *  (the backend upserts suppliers by branch + name). */
export function SupplierFields({ t, suppliers, name, phone, onName, onPhone, nameError, phoneError, autoFocus = true, required = true }: {
  t: WorkspaceTheme
  suppliers: Supplier[]
  name: string
  phone: string
  onName: (value: string) => void
  onPhone: (value: string) => void
  nameError?: string
  phoneError?: string
  autoFocus?: boolean
  required?: boolean
}) {
  const [open, setOpen] = useState<Field | null>(null)
  const query = (open === 'phone' ? phone : name).trim().toLowerCase()
  const filtered = query
    ? suppliers.filter((s) => s.name.toLowerCase().includes(query) || s.phone.toLowerCase().includes(query))
    : []

  const pick = (s: Supplier) => {
    onName(s.name)
    onPhone(s.phone)
    setOpen(null)
  }

  const menu = (field: Field) => (
    <AnimatePresence>
      {open === field && filtered.length > 0 && (
        <motion.ul
          role="listbox"
          aria-label="Supplier suggestions"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.15 }}
          className={`absolute left-0 top-full z-30 mt-1 max-h-56 w-full overflow-y-auto py-1 shadow-xl ${t.radius} ${t.card}`}
        >
          {filtered.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                role="option"
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(s)
                }}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition hover:bg-slate-900/5 dark:hover:bg-white/5"
              >
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <span className={`shrink-0 text-xs ${t.muted}`}>{s.phone}</span>
              </button>
            </li>
          ))}
        </motion.ul>
      )}
    </AnimatePresence>
  )

  const fieldProps = (field: Field) => ({
    autoComplete: 'off',
    onFocus: () => setOpen(field),
    onBlur: () => setOpen((o) => (o === field ? null : o)),
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => e.key === 'Escape' && setOpen(null),
  })

  return (
    <>
      <div className="relative">
        <Input t={t} label="Supplier phone number" autoFocus={autoFocus}
          placeholder="e.g. 0712 345 678"
          value={phone}
          onChange={(e) => {
            const value = e.target.value
            onPhone(value)
            setOpen('phone')
            const digits = subscriber(value)
            const match = digits ? suppliers.find((s) => subscriber(s.phone) === digits) : undefined
            if (match) onName(match.name)
          }}
          {...fieldProps('phone')}
          error={phoneError} />
        {menu('phone')}
      </div>
      <div className="relative">
        <Input t={t} label="Supplier name" required={required}
          placeholder="e.g. Naivas wholesalers"
          value={name}
          onChange={(e) => {
            const value = e.target.value
            onName(value)
            setOpen('name')
            const match = suppliers.find((s) => s.name.toLowerCase() === value.trim().toLowerCase())
            if (match?.phone) onPhone(match.phone)
          }}
          {...fieldProps('name')}
          error={nameError} />
        {menu('name')}
      </div>
    </>
  )
}
