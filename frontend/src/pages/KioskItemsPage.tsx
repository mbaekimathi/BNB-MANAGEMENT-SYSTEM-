import { AnimatePresence, motion } from 'framer-motion'
import { ArrowDownToLine, ArrowUpFromLine, Boxes, Building2, ImagePlus, Minus, Package, Pencil, Plus, ReceiptText, Search, ShoppingCart, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button, Empty, ErrorNote, Flash, Input, Loading, PageHeader, Panel, Pill, Select, Stat, Textarea, type Tone } from '../components/hr/ui'
import { parseApiError, type Employee, type FieldErrors } from '../lib/api'
import { bnb, enabledMethods, KIOSK_CATEGORIES, KIOSK_IN_REASONS, KIOSK_METHODS, KIOSK_OUT_REASONS, KIOSK_PAY_STATUSES, useBranchProfile, validMethod, type KioskCategory, type KioskItem, type KioskItemEdit, type KioskMethod, type KioskMoveKind, type KioskMoveReason, type KioskPayStatus, type KioskPurchase, type KioskReceipt } from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import { shrinkPhoto } from '../lib/image'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'

const IMG_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const blank = { category: 'other' as KioskCategory, name: '', price: '' }

/** Stock-level pill tone — out of stock is red, low (5 or fewer) is amber. */
const stockTone = (qty: number): Tone => (qty === 0 ? 'red' : qty <= 5 ? 'amber' : 'green')

export default function KioskItemsPage({ item, t, me, view = 'list' }: { item: NavItem; t: WorkspaceTheme; me: Employee; view?: 'list' | 'register' }) {
  const { data, error, loading, reload, setData } = useApi(bnb.kioskItems)
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<KioskItem | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [deleting, setDeleting] = useState<KioskItem | null>(null)
  const [moving, setMoving] = useState<{ item: KioskItem; kind: KioskMoveKind } | null>(null)
  const [stockIn, setStockIn] = useState<{ seed: KioskItem | null } | null>(null)
  const [saleOpen, setSaleOpen] = useState(false)
  const [flash, setFlash] = useState({ text: '', bad: false })
  const navigate = useNavigate()
  const { pathname } = useLocation()

  /** Register is a dialog over this list — the /register URL opens it, closing
   *  returns to the items list at /kiosk/items. */
  const kioskBase = pathname.replace(/\/(items|register)$/, '')
  const listPath = `${kioskBase}/items`
  const editingItem = view === 'register' ? null : editing

  const items = useMemo(
    () => (data ?? []).filter((i) => !q || `${i.name} ${i.category_label}`.toLowerCase().includes(q.toLowerCase())),
    [data, q],
  )
  const units = useMemo(() => (data ?? []).reduce((s, i) => s + i.quantity, 0), [data])
  const stockValue = useMemo(() => (data ?? []).reduce((s, i) => s + i.quantity * Number(i.price), 0), [data])

  /** After a stock move or sale, patch the item's level locally — no refetch. */
  function applyStock(itemId: number, balance: number) {
    setData((l) => l?.map((x) => (x.id === itemId ? { ...x, quantity: balance } : x)) ?? null)
  }

  return (
    <div className="space-y-5">
      <PageHeader
        t={t}
        icon={item.icon}
        title={item.label}
        text={item.description}
        actions={
          me.branch ? (
            <div className="flex flex-wrap gap-2">
              <Button t={t} variant="ghost" onClick={() => setStockIn({ seed: null })}>
                <ArrowDownToLine className="size-3.5" /> Stock in
              </Button>
              <Button t={t} variant="ghost" onClick={() => setSaleOpen(true)}>
                <ShoppingCart className="size-3.5" /> Record sale
              </Button>
              <Button t={t} onClick={() => { setEditing(null); navigate(`${kioskBase}/register`) }}>
                <Plus className="size-3.5" /> Register item
              </Button>
            </div>
          ) : undefined
        }
      />

      {!me.branch ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there is no kiosk to manage. Ask your manager or IT support to allocate you from HR → Branch allocation."
          />
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
            <Stat t={t} i={0} icon={Package} label="Kiosk items" value={data?.length ?? '—'} />
            <Stat t={t} i={1} icon={Boxes} label="Units in stock" value={data ? units : '—'} />
            <Stat t={t} i={2} icon={ReceiptText} label="Stock value" value={data ? formatMoney(stockValue) : '—'} />
          </div>

          <Panel t={t} title={`Kiosk items at ${me.branch_name ?? 'your branch'}`}>
            <div className="relative mb-4 sm:max-w-xs">
              <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by name or category"
                className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
              />
            </div>
            <div className="mb-3"><Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} /></div>
            {error ? (
              <ErrorNote t={t} message={error} onRetry={reload} />
            ) : loading && !data ? (
              <Loading t={t} />
            ) : !items.length ? (
              <Empty
                t={t}
                icon={Package}
                title={data?.length ? 'No items match your search' : 'No kiosk items registered yet'}
                text={data?.length ? 'Try a different search.' : 'Use the Register item button to add the first item the kiosk sells.'}
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:gap-4 sm:grid-cols-2 xl:grid-cols-3">
                <AnimatePresence initial={false}>
                  {items.map((it, i) => (
                    <motion.div
                      key={it.id}
                      layout
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.96 }}
                      transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
                    >
                      <article className={`flex h-full flex-col overflow-hidden transition-all duration-300 ${t.radius} ${t.card} ${t.cardHover}`}>
                        <div className={`relative h-32 overflow-hidden ${t.iconBox}`}>
                          {it.image ? (
                            <img src={it.image} alt={it.name} className="size-full object-cover" />
                          ) : (
                            <span className="grid size-full place-items-center"><Package className="size-10 opacity-50" /></span>
                          )}
                          <span className="absolute left-3 top-3"><Pill tone={stockTone(it.quantity)}>{it.quantity === 0 ? 'Out of stock' : `${it.quantity} in stock`}</Pill></span>
                          <span className="absolute right-3 top-3 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur">
                            {formatMoney(it.price)}
                          </span>
                        </div>
                        <div className="flex flex-1 flex-col gap-2 p-4">
                          <div className="flex items-start justify-between gap-2">
                            <p className="truncate text-sm font-semibold">{it.name}</p>
                            <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${t.chip}`}>{it.category_label}</span>
                          </div>
                          <div className={`flex items-center justify-between gap-1 border-t pt-2 ${t.sidebarDivider}`}>
                            <div className="flex gap-1">
                              <button
                                type="button"
                                title={`Stock ${it.name} in`}
                                onClick={() => setStockIn({ seed: it })}
                                className={`inline-flex h-8 items-center gap-1.5 px-2.5 text-xs font-semibold ${t.radius} ${t.chip} ${t.cardHover}`}
                              >
                                <ArrowDownToLine className="size-3.5 text-emerald-500" /> In
                              </button>
                              <button
                                type="button"
                                title={`Stock ${it.name} out`}
                                onClick={() => setMoving({ item: it, kind: 'out' })}
                                className={`inline-flex h-8 items-center gap-1.5 px-2.5 text-xs font-semibold ${t.radius} ${t.chip} ${t.cardHover}`}
                              >
                                <ArrowUpFromLine className="size-3.5 text-rose-500" /> Out
                              </button>
                            </div>
                            <div className="flex gap-1">
                              <button
                                type="button" aria-label={`Edit ${it.name}`} title="Edit"
                                onClick={() => { setEditing(it); setFormOpen(true) }}
                                className={`grid size-8 place-items-center ${t.radius} ${t.muted} hover:text-sky-500`}
                              >
                                <Pencil className="size-4" />
                              </button>
                              <button
                                type="button" aria-label={`Delete ${it.name}`} title="Delete"
                                onClick={() => setDeleting(it)}
                                className={`grid size-8 place-items-center ${t.radius} ${t.muted} hover:text-rose-500`}
                              >
                                <Trash2 className="size-4" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </article>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            )}
          </Panel>
        </>
      )}

      <ItemForm
        t={t}
        open={formOpen || view === 'register'}
        editing={editingItem}
        onClose={() => {
          setFormOpen(false)
          setEditing(null)
          if (view === 'register') navigate(listPath)
        }}
        onSaved={(it) => {
          setData((l) => (editingItem ? (l?.map((x) => (x.id === it.id ? it : x)) ?? null) : [...(l ?? []), it].sort((a, b) => a.name.localeCompare(b.name))))
          setFormOpen(false)
          setEditing(null)
          if (view === 'register') navigate(listPath)
          setFlash({ text: editingItem ? `${it.name} was updated.` : `${it.name} was registered.`, bad: false })
        }}
      />
      <StockMoveDialog
        t={t}
        move={moving}
        onClose={() => setMoving(null)}
        onDone={(itemId, balance, text) => {
          applyStock(itemId, balance)
          setMoving(null)
          setFlash({ text, bad: false })
        }}
      />
      <StockInDialog
        t={t}
        items={data ?? []}
        state={stockIn}
        onClose={() => setStockIn(null)}
        onDone={(purchase) => {
          for (const line of purchase.lines) applyStock(line.item, line.balance_after)
          setStockIn(null)
          setFlash({ text: `Delivery recorded — ${purchase.number} for ${formatMoney(purchase.total)} (${purchase.payment_status_label}).`, bad: false })
        }}
      />
      <SaleDialog
        t={t}
        items={data ?? []}
        open={saleOpen}
        onClose={() => setSaleOpen(false)}
        onDone={(receipt) => {
          for (const line of receipt.lines) applyStock(line.item, line.balance_after)
          setSaleOpen(false)
          setFlash({ text: `Sale recorded — receipt ${receipt.number} for ${formatMoney(receipt.total)}.`, bad: false })
        }}
      />
      <ConfirmDelete t={t} item={deleting} onClose={() => setDeleting(null)} onDeleted={(id) => setData((l) => l?.filter((x) => x.id !== id) ?? null)} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Register / edit item                                                */
/* ------------------------------------------------------------------ */

function ItemForm({ t, open, editing, onClose, onSaved }: {
  t: WorkspaceTheme
  open: boolean
  editing: KioskItem | null
  onClose: () => void
  onSaved: (i: KioskItem) => void
}) {
  return (
    <AnimatePresence>
      {open && <ItemFormDialog key={editing?.id ?? 'new'} t={t} editing={editing} onClose={onClose} onSaved={onSaved} />}
    </AnimatePresence>
  )
}

function ItemFormDialog({ t, editing, onClose, onSaved }: { t: WorkspaceTheme; editing: KioskItem | null; onClose: () => void; onSaved: (i: KioskItem) => void }) {
  const [form, setForm] = useState(() =>
    editing
      ? { category: editing.category, name: editing.name, price: editing.price }
      : { ...blank },
  )
  const [file, setFile] = useState<File | null>(null)
  const [imageRemoved, setImageRemoved] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => {
    if (!preview) return
    return () => URL.revokeObjectURL(preview)
  }, [preview])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const shown = preview ?? (imageRemoved ? null : editing?.image ?? null)

  async function pick(f: File | undefined) {
    if (!f) return
    if (!IMG_TYPES.includes(f.type)) return setErrors((e) => ({ ...e, image: 'Use a JPG, PNG or WebP picture.' }))
    try {
      setFile(await shrinkPhoto(f))
      setImageRemoved(false)
      setErrors((e) => ({ ...e, image: '' }))
    } catch {
      setErrors((e) => ({ ...e, image: "This picture couldn't be read. Try another one." }))
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    setMessage('')
    try {
      if (editing) {
        const changes: KioskItemEdit = {}
        if (form.category !== editing.category) changes.category = form.category
        if (form.name !== editing.name) changes.name = form.name
        if (Number(form.price) !== Number(editing.price)) changes.price = form.price
        // `file` replaces the picture, `imageRemoved` clears it — undefined keeps it.
        const image = file ?? (imageRemoved ? null : undefined)
        if (!Object.keys(changes).length && image === undefined) return onClose()
        onSaved(await bnb.updateKioskItem(editing.id, changes, image))
      } else {
        onSaved(await bnb.registerKioskItem(
          { category: form.category, name: form.name, price: form.price },
          file,
        ))
      }
    } catch (err) {
      const { message, fields } = parseApiError(err)
      setErrors(fields)
      setMessage(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.form
        onSubmit={save}
        role="dialog"
        aria-modal="true"
        aria-label={editing ? 'Edit kiosk item' : 'Register kiosk item'}
        initial={{ scale: 0.94, y: 12 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <Package className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>{editing ? `Edit ${editing.name}` : 'Register item'}</h3>
              <p className={`text-xs ${t.muted}`}>{editing ? 'Update the item details or its picture.' : 'Add an item the kiosk sells — stock it in afterwards.'}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Item image (optional)</legend>
            <div className="flex items-center gap-3">
              <div className={`relative size-20 shrink-0 overflow-hidden ${t.radius} ${t.iconBox}`}>
                {shown ? <img src={shown} alt="" className="size-full object-cover" /> : <span className="grid size-full place-items-center"><ImagePlus className="size-6 opacity-50" /></span>}
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex gap-2">
                  <Button t={t} type="button" variant="ghost" onClick={() => fileRef.current?.click()}>
                    <ImagePlus className="size-3.5" /> {shown ? 'Change image' : 'Upload image'}
                  </Button>
                  {shown && (
                    <Button
                      t={t} type="button" variant="ghost"
                      onClick={() => { setFile(null); setImageRemoved(true) }}
                    >
                      <Trash2 className="size-3.5" /> Remove
                    </Button>
                  )}
                </div>
                <p className={`text-[11px] ${t.muted}`}>JPG, PNG or WebP — shown on the item card.</p>
              </div>
            </div>
            <input ref={fileRef} type="file" accept={IMG_TYPES.join(',')} hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = '' }} />
            {errors.image && <p className="mt-1.5 text-[11px] text-rose-500">{errors.image}</p>}
          </section>

          <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Item details</legend>
            <Select t={t} label="Item category" value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as KioskCategory }))} error={errors.category}>
              {KIOSK_CATEGORIES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </Select>
            <Input t={t} label="Item name" placeholder="e.g. Soda 500ml" value={form.name} onChange={set('name')} error={errors.name} required maxLength={120} />
            <Input t={t} label="Item price (KES)" type="number" inputMode="decimal" min={0} step="0.01" placeholder="e.g. 150" value={form.price} onChange={set('price')} error={errors.price} required />
          </fieldset>
        </div>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Flash message={message} tone="red" />
          <div className="flex justify-end gap-2">
            <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
            <Button t={t} type="submit" busy={saving}>{editing ? 'Save changes' : 'Register item'}</Button>
          </div>
        </footer>
      </motion.form>
    </motion.div>
  )
}

/* ------------------------------------------------------------------ */
/* Stock in / out                                                      */
/* ------------------------------------------------------------------ */

function StockMoveDialog({ t, move, onClose, onDone }: {
  t: WorkspaceTheme
  move: { item: KioskItem; kind: KioskMoveKind } | null
  onClose: () => void
  onDone: (itemId: number, balance: number, text: string) => void
}) {
  return (
    <AnimatePresence>
      {move && <StockMoveForm key={`${move.item.id}-${move.kind}`} t={t} move={move} onClose={onClose} onDone={onDone} />}
    </AnimatePresence>
  )
}

function StockMoveForm({ t, move, onClose, onDone }: {
  t: WorkspaceTheme
  move: { item: KioskItem; kind: KioskMoveKind }
  onClose: () => void
  onDone: (itemId: number, balance: number, text: string) => void
}) {
  const { item, kind } = move
  const reasons = kind === 'in' ? KIOSK_IN_REASONS : KIOSK_OUT_REASONS
  const [quantity, setQuantity] = useState('')
  const [reason, setReason] = useState<KioskMoveReason>(reasons[0].value)
  const [method, setMethod] = useState<KioskMethod>('cash')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const selling = kind === 'out' && reason === 'sale'
  /** Sale channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker and can't be paid through it. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, KIOSK_METHODS), [profile])
  const picked = validMethod(methods, method) as KioskMethod

  async function save(e: FormEvent) {
    e.preventDefault()
    const qty = Number(quantity)
    setSaving(true)
    setErrors({})
    setMessage('')
    try {
      if (selling) {
        const receipt = await bnb.sellKiosk({ method: picked, note, sale_lines: [{ item: item.id, quantity: qty }] })
        onDone(item.id, receipt.lines[0]?.balance_after ?? item.quantity - qty, `Sold ${qty} × ${item.name} — receipt ${receipt.number} for ${formatMoney(receipt.total)}.`)
      } else {
        const mv = await bnb.moveKioskStock({ item: item.id, kind, reason, quantity: qty, note })
        onDone(item.id, mv.balance_after, `${item.name} — ${mv.quantity} stocked ${mv.kind === 'in' ? 'in' : 'out'} (${mv.reason_label}). Now ${mv.balance_after} in stock.`)
      }
    } catch (err) {
      const { message, fields } = parseApiError(err)
      setErrors(fields)
      setMessage(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.form
        onSubmit={save}
        role="dialog" aria-modal="true"
        aria-label={`Stock ${item.name} ${kind}`}
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-md flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${kind === 'in' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-rose-500/10 text-rose-600 dark:text-rose-300'}`}>
              {kind === 'in' ? <ArrowDownToLine className="size-5" /> : <ArrowUpFromLine className="size-5" />}
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Stock {kind === 'in' ? 'in' : 'out'} — {item.name}</h3>
              <p className={`text-xs ${t.muted}`}>{item.quantity} in stock · {formatMoney(item.price)} each</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="grid grid-cols-1 gap-3 px-5 py-5 sm:grid-cols-2">
          <Input t={t} label="Quantity" type="number" inputMode="numeric" min={1} max={kind === 'out' ? item.quantity : undefined} step={1} placeholder="e.g. 24" value={quantity} onChange={(e) => setQuantity(e.target.value)} error={errors.quantity} required autoFocus />
          <Select t={t} label="Reason" value={reason} onChange={(e) => setReason(e.target.value as KioskMoveReason)} error={errors.reason}>
            {reasons.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </Select>
          {selling && (
            <Select t={t} label="Paid through" value={picked} onChange={(e) => setMethod(e.target.value as KioskMethod)} error={errors.method}>
              {methods.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </Select>
          )}
          <div className={selling ? '' : 'sm:col-span-2'}>
            <Textarea t={t} label="Note (optional)" rows={2} placeholder="e.g. Supplier delivery, broken bottles…" value={note} onChange={(e) => setNote(e.target.value)} error={errors.note} />
          </div>
        </div>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Flash message={message} tone="red" />
          <div className="flex justify-end gap-2">
            <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
            <Button t={t} type="submit" busy={saving}>{selling ? 'Sell & print receipt' : kind === 'in' ? 'Stock in' : 'Stock out'}</Button>
          </div>
        </footer>
      </motion.form>
    </motion.div>
  )
}

/* ------------------------------------------------------------------ */
/* Stock in (supplier delivery)                                        */
/* ------------------------------------------------------------------ */

interface StockRow {
  item: number
  quantity: string
  cost: string
}

function StockInDialog({ t, items, state, onClose, onDone }: {
  t: WorkspaceTheme
  items: KioskItem[]
  state: { seed: KioskItem | null } | null
  onClose: () => void
  onDone: (purchase: KioskPurchase) => void
}) {
  return (
    <AnimatePresence>
      {state && <StockInForm key={state.seed?.id ?? 'blank'} t={t} items={items} seed={state.seed} onClose={onClose} onDone={onDone} />}
    </AnimatePresence>
  )
}

function StockInForm({ t, items, seed, onClose, onDone }: {
  t: WorkspaceTheme
  items: KioskItem[]
  seed: KioskItem | null
  onClose: () => void
  onDone: (purchase: KioskPurchase) => void
}) {
  const suppliers = useApi(bnb.suppliers)
  const [supplierName, setSupplierName] = useState('')
  const [supplierPhone, setSupplierPhone] = useState('')
  const [pickOpen, setPickOpen] = useState(false)
  const [itemQ, setItemQ] = useState('')
  const [rows, setRows] = useState<StockRow[]>(() => (seed ? [{ item: seed.id, quantity: '1', cost: '' }] : []))
  const [pay, setPay] = useState<KioskPayStatus>('paid')
  const [paid, setPaid] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])

  /** Registered suppliers matching the name being typed — autocomplete suggestions. */
  const matches = useMemo(() => {
    const q = supplierName.trim().toLowerCase()
    const digits = q.replace(/\D/g, '')
    if (!q || !suppliers.data) return []
    return suppliers.data
      .filter((s) => s.name.toLowerCase() !== q && (s.name.toLowerCase().includes(q) || (digits !== '' && s.phone.replace(/\D/g, '').includes(digits))))
      .slice(0, 6)
  }, [suppliers.data, supplierName])

  /** Items not yet on the delivery that match the picker search. */
  const candidates = useMemo(() => {
    const taken = new Set(rows.map((r) => r.item))
    const q = itemQ.trim().toLowerCase()
    if (!q) return []
    return items
      .filter((i) => !taken.has(i.id) && `${i.name} ${i.category_label}`.toLowerCase().includes(q))
      .slice(0, 6)
  }, [items, rows, itemQ])

  const total = rows.reduce((s, r) => s + (Number(r.quantity) || 0) * (Number(r.cost) || 0), 0)
  const due = pay === 'partial' ? Math.max(0, total - (Number(paid) || 0)) : 0
  const setRow = (i: number, patch: Partial<StockRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const addItem = (it: KioskItem) => {
    setRows((rs) => [...rs, { item: it.id, quantity: '1', cost: '' }])
    setItemQ('')
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    setMessage('')
    try {
      onDone(await bnb.buyKioskStock({
        supplier_name: supplierName,
        supplier_phone: supplierPhone || undefined,
        payment_status: pay,
        amount_paid: pay === 'partial' ? paid : undefined,
        note,
        stock_lines: rows.map((r) => ({ item: r.item, quantity: Number(r.quantity), unit_price: r.cost })),
      }))
    } catch (err) {
      const { message, fields } = parseApiError(err)
      setErrors(fields)
      setMessage(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.form
        onSubmit={save}
        role="dialog" aria-modal="true" aria-label="Stock in a supplier delivery"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} bg-emerald-500/10 text-emerald-600 dark:text-emerald-300`}>
              <ArrowDownToLine className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Stock in — supplier delivery</h3>
              <p className={`text-xs ${t.muted}`}>Each line stocks in with its buying price — the delivery lands in Kiosk reports → Stock movement.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <legend className={`mb-1 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Supplier</legend>
            <div className="relative">
              <Input
                t={t} label="Supplier name" placeholder="e.g. Naivas Distributors"
                value={supplierName}
                onFocus={() => setPickOpen(true)}
                onBlur={() => setPickOpen(false)}
                onChange={(e) => { setSupplierName(e.target.value); setPickOpen(true) }}
                error={errors.supplier_name} required maxLength={120} autoFocus
              />
              {pickOpen && matches.length > 0 && (
                <ul className={`absolute inset-x-0 top-full z-10 mt-1 overflow-hidden shadow-xl ${t.radius} ${t.root} ring-1 ring-slate-900/10 dark:ring-white/10`}>
                  {matches.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        onMouseDown={(e) => { e.preventDefault(); setSupplierName(s.name); setSupplierPhone(s.phone); setPickOpen(false) }}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs ${t.cardHover}`}
                      >
                        <span className="truncate font-semibold">{s.name}</span>
                        <span className={`shrink-0 font-mono ${t.muted}`}>{s.phone || '—'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Input
              t={t} label="Supplier phone" placeholder="e.g. 0712 345 678"
              value={supplierPhone} onChange={(e) => setSupplierPhone(e.target.value)}
              error={errors.supplier_phone} maxLength={30}
            />
          </fieldset>

          <section>
            <legend className={`mb-2 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Items stocked in</legend>
            {errors.stock_lines && <p className="mb-1.5 text-[11px] text-rose-500">{errors.stock_lines}</p>}
            {rows.length > 0 && (
              <div className="mb-3 space-y-2">
                {rows.map((row, i) => {
                  const it = byId.get(row.item)
                  return (
                    <div key={row.item} className={`flex items-end gap-2 p-3 ${t.radius} ${t.chip}`}>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold">{it?.name ?? `Item #${row.item}`}</p>
                        <p className={`text-[11px] ${t.muted}`}>{it ? `${it.category_label} · ${it.quantity} in stock · sells at ${formatMoney(it.price)}` : ''}</p>
                      </div>
                      <div className="w-20">
                        <Input t={t} label="Qty" type="number" inputMode="numeric" min={1} step={1} value={row.quantity} onChange={(e) => setRow(i, { quantity: e.target.value })} required />
                      </div>
                      <div className="w-28">
                        <Input t={t} label="Buying price" type="number" inputMode="decimal" min={0} step="0.01" placeholder="0.00" value={row.cost} onChange={(e) => setRow(i, { cost: e.target.value })} required />
                      </div>
                      <span className={`grid h-10 min-w-16 place-items-center px-2 text-xs font-semibold ${t.radius} ${t.iconBox}`}>
                        {formatMoney((Number(row.quantity) || 0) * (Number(row.cost) || 0))}
                      </span>
                      <button
                        type="button" aria-label="Remove line"
                        onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                        className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.muted} hover:text-rose-500`}
                      >
                        <Minus className="size-4" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
            <div className="relative">
              <Search className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
              <input
                value={itemQ}
                onChange={(e) => setItemQ(e.target.value)}
                placeholder="Search an item to add to this delivery…"
                className={`h-10 w-full bg-transparent pl-9 pr-3 text-sm outline-none focus:ring-2 ${t.radius} ${t.chip} ${t.ring}`}
              />
            </div>
            {itemQ.trim() !== '' && (
              <div className="mt-1.5 space-y-1">
                {candidates.length ? (
                  candidates.map((it) => (
                    <button
                      key={it.id} type="button" onClick={() => addItem(it)}
                      className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs ${t.radius} ${t.cardHover}`}
                    >
                      <Plus className="size-3.5 shrink-0 text-emerald-500" />
                      <span className="min-w-0 flex-1 truncate font-semibold">{it.name}</span>
                      <span className={`shrink-0 ${t.muted}`}>{it.category_label} · {it.quantity} in stock</span>
                    </button>
                  ))
                ) : (
                  <p className={`px-1 py-2 text-xs ${t.muted}`}>No matching item — register it first, then stock it in.</p>
                )}
              </div>
            )}
          </section>

          <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <legend className={`mb-1 text-xs font-semibold uppercase tracking-wider ${t.muted}`}>Supplier payment</legend>
            <Select t={t} label="Payment" value={pay} onChange={(e) => setPay(e.target.value as KioskPayStatus)} error={errors.payment_status}>
              {KIOSK_PAY_STATUSES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </Select>
            {pay === 'partial' && (
              <Input
                t={t} label="Amount paid (KES)" type="number" inputMode="decimal" min={0} step="0.01"
                placeholder={`of ${formatMoney(total)}`} value={paid}
                onChange={(e) => setPaid(e.target.value)} error={errors.amount_paid} required
              />
            )}
            <div className="sm:col-span-2">
              <Input t={t} label="Note (optional)" placeholder="e.g. Delivery note DN-1042" value={note} onChange={(e) => setNote(e.target.value)} error={errors.note} />
            </div>
          </fieldset>
        </div>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Flash message={message} tone="red" />
          <div className="flex items-center justify-between gap-2">
            <p className={`text-sm ${t.heading}`}>
              Total: <span className={t.accentText}>{formatMoney(total)}</span>
              {pay === 'partial' && <span className={`ml-2 text-xs font-normal ${t.muted}`}>· still owes {formatMoney(due)}</span>}
            </p>
            <div className="flex gap-2">
              <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
              <Button t={t} type="submit" busy={saving} disabled={!rows.length || !supplierName.trim()}>Stock in</Button>
            </div>
          </div>
        </footer>
      </motion.form>
    </motion.div>
  )
}

/* ------------------------------------------------------------------ */
/* Record sale (basket)                                                */
/* ------------------------------------------------------------------ */

interface SaleRow {
  item: number | ''
  quantity: string
}

function SaleDialog({ t, items, open, onClose, onDone }: {
  t: WorkspaceTheme
  items: KioskItem[]
  open: boolean
  onClose: () => void
  onDone: (receipt: KioskReceipt) => void
}) {
  return (
    <AnimatePresence>
      {open && <SaleForm t={t} items={items} onClose={onClose} onDone={onDone} />}
    </AnimatePresence>
  )
}

function SaleForm({ t, items, onClose, onDone }: { t: WorkspaceTheme; items: KioskItem[]; onClose: () => void; onDone: (receipt: KioskReceipt) => void }) {
  const sellable = items.filter((i) => i.quantity > 0)
  const [rows, setRows] = useState<SaleRow[]>([{ item: '', quantity: '1' }])
  const [method, setMethod] = useState<KioskMethod>('cash')
  /** Sale channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker and can't be paid through it. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, KIOSK_METHODS), [profile])
  const picked = validMethod(methods, method) as KioskMethod
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const total = rows.reduce((s, r) => s + (r.item ? Number(byId.get(r.item)?.price ?? 0) * (Number(r.quantity) || 0) : 0), 0)

  const setRow = (i: number, patch: Partial<SaleRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  async function save(e: FormEvent) {
    e.preventDefault()
    const lines = rows.filter((r) => r.item !== '').map((r) => ({ item: r.item as number, quantity: Number(r.quantity) }))
    setSaving(true)
    setErrors({})
    setMessage('')
    try {
      onDone(await bnb.sellKiosk({ method: picked, note, sale_lines: lines }))
    } catch (err) {
      const { message, fields } = parseApiError(err)
      setErrors(fields)
      setMessage(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
      <motion.form
        onSubmit={save}
        role="dialog" aria-modal="true" aria-label="Record a kiosk sale"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-lg flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <ShoppingCart className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Record a sale</h3>
              <p className={`text-xs ${t.muted}`}>Each line stocks out — the receipt lands in Kiosk reports → Receipts.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-5">
          {errors.sale_lines && <p className="text-[11px] text-rose-500">{errors.sale_lines}</p>}
          {rows.map((row, i) => {
            const it = row.item !== '' ? byId.get(row.item) : undefined
            return (
              <div key={i} className={`flex items-end gap-2 p-3 ${t.radius} ${t.chip}`}>
                <div className="min-w-0 flex-1">
                  <Select
                    t={t} label="Item" value={row.item}
                    onChange={(e) => setRow(i, { item: e.target.value === '' ? '' : Number(e.target.value) })}
                  >
                    <option value="">Pick an item…</option>
                    {items.map((x) => (
                      <option key={x.id} value={x.id} disabled={x.quantity === 0}>
                        {x.name} — {x.quantity ? `${x.quantity} in stock` : 'out of stock'} · {formatMoney(x.price)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="w-20">
                  <Input t={t} label="Qty" type="number" inputMode="numeric" min={1} max={it?.quantity} step={1} value={row.quantity} onChange={(e) => setRow(i, { quantity: e.target.value })} required />
                </div>
                <span className={`grid h-10 min-w-16 place-items-center px-2 text-xs font-semibold ${t.radius} ${t.iconBox}`}>
                  {it ? formatMoney(Number(it.price) * (Number(row.quantity) || 0)) : '—'}
                </span>
                <button
                  type="button" aria-label="Remove line"
                  disabled={rows.length === 1}
                  onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                  className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.muted} hover:text-rose-500 disabled:opacity-40`}
                >
                  <Minus className="size-4" />
                </button>
              </div>
            )
          })}
          <Button t={t} type="button" variant="ghost" onClick={() => setRows((rs) => [...rs, { item: '', quantity: '1' }])} disabled={!sellable.length}>
            <Plus className="size-3.5" /> Add another item
          </Button>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select t={t} label="Paid through" value={picked} onChange={(e) => setMethod(e.target.value as KioskMethod)} error={errors.method}>
              {methods.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </Select>
            <Input t={t} label="Note (optional)" placeholder="e.g. Room 12 guest" value={note} onChange={(e) => setNote(e.target.value)} error={errors.note} />
          </div>
        </div>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Flash message={message} tone="red" />
          <div className="flex items-center justify-between gap-2">
            <p className={`text-sm ${t.heading}`}>Total: <span className={t.accentText}>{formatMoney(total)}</span></p>
            <div className="flex gap-2">
              <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
              <Button t={t} type="submit" busy={saving} disabled={!rows.some((r) => r.item !== '')}>Record sale</Button>
            </div>
          </div>
        </footer>
      </motion.form>
    </motion.div>
  )
}

/* ------------------------------------------------------------------ */
/* Delete                                                              */
/* ------------------------------------------------------------------ */

function ConfirmDelete({ t, item, onClose, onDeleted }: { t: WorkspaceTheme; item: KioskItem | null; onClose: () => void; onDeleted: (id: number) => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function remove() {
    if (!item) return
    setBusy(true)
    setErr('')
    try {
      await bnb.deleteKioskItem(item.id)
      onDeleted(item.id)
      onClose()
    } catch (e) {
      setErr(parseApiError(e).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {item && (
        <motion.div
          key={item.id}
          className="fixed inset-0 z-[60] grid place-items-center p-4"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        >
          <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" />
          <motion.div
            role="alertdialog" aria-modal="true" aria-label={`Delete ${item.name}`}
            initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 340, damping: 30 }}
            className={`relative w-full max-w-sm p-5 shadow-2xl ${t.radius} ${t.root}`}
          >
            <span className={`grid size-10 place-items-center ${t.radius} bg-rose-500/10 text-rose-500`}>
              <Trash2 className="size-5" />
            </span>
            <h3 className={`mt-3 text-base ${t.heading}`}>Delete {item.name}?</h3>
            <p className={`mt-1 text-xs ${t.muted}`}>
              This permanently removes the item, its image and its stock history — sales already made keep the item's name and price on their receipts.
            </p>
            <div className="mt-3"><Flash message={err} tone="red" /></div>
            <div className="mt-4 flex justify-end gap-2">
              <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
              <Button t={t} variant="danger" busy={busy} onClick={() => void remove()}>Delete item</Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
