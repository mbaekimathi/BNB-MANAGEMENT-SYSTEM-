import { AnimatePresence, motion } from 'framer-motion'
import { BadgeCheck, Banknote, Building2, CheckCircle2, CreditCard, Minus, Package, Plus, Printer, Search, ShieldCheck, ShoppingCart, Smartphone, Store, Trash2, Wallet, X, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button, Empty, ErrorNote, Flash, Loading, PageHeader, Panel, Pill, Select, type Tone } from '../components/hr/ui'
import { parseApiError, type Employee, type FieldErrors } from '../lib/api'
import { bnb, enabledMethods, KIOSK_CATEGORIES, KIOSK_METHODS, useBranchProfile, validMethod, type KioskCategory, type KioskItem, type KioskMethod, type KioskReceipt } from '../lib/bnb'
import { formatMoney, useApi } from '../lib/hr'
import type { NavItem, WorkspaceTheme } from '../lib/workspaces'
import { companyOf, escHtml, stamp } from './accounts/reportDoc'

/** Stock-level pill tone — out of stock is red, low (5 or fewer) is amber. */
const stockTone = (qty: number): Tone => (qty === 0 ? 'red' : qty <= 5 ? 'amber' : 'green')

/** Payment channel → its icon on the checkout chips. */
const METHOD_ICON: Record<KioskMethod, LucideIcon> = {
  cash: Banknote,
  mpesa: Smartphone,
  visa: CreditCard,
  other: Wallet,
}

interface CartLine {
  item: number
  quantity: number
}

export default function KioskSellPage({ item, t, me }: { item: NavItem; t: WorkspaceTheme; me: Employee }) {
  const { data, error, loading, reload, setData } = useApi(bnb.kioskItems)
  const [q, setQ] = useState('')
  const [cat, setCat] = useState<KioskCategory | ''>('')
  const [cart, setCart] = useState<CartLine[]>([])
  const [method, setMethod] = useState<KioskMethod>('cash')
  const [approveOpen, setApproveOpen] = useState(false)
  const [receipt, setReceipt] = useState<KioskReceipt | null>(null)
  const [flash, setFlash] = useState({ text: '', bad: false })

  /** Sale channels the branch accepts — a method switched off in branch
   *  settings drops out of the picker and can't be paid through it. */
  const profile = useBranchProfile().data
  const methods = useMemo(() => enabledMethods(profile, KIOSK_METHODS), [profile])
  const picked = validMethod(methods, method) as KioskMethod

  const byId = useMemo(() => new Map((data ?? []).map((i) => [i.id, i])), [data])
  const items = useMemo(
    () =>
      (data ?? []).filter(
        (i) =>
          (!cat || i.category === cat) &&
          (!q || `${i.name} ${i.category_label}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [data, q, cat],
  )
  const cats = useMemo(
    () => KIOSK_CATEGORIES.filter((c) => (data ?? []).some((i) => i.category === c.value)),
    [data],
  )

  const lines = cart.map((l) => ({ line: l, it: byId.get(l.item) })).filter((x) => x.it)
  const units = cart.reduce((s, l) => s + l.quantity, 0)
  const total = lines.reduce((s, { line, it }) => s + Number(it!.price) * line.quantity, 0)

  /** Tap an item — goes in the cart (or one more of it), capped at stock. */
  function add(it: KioskItem) {
    if (it.quantity === 0) return
    setFlash({ text: '', bad: false })
    setCart((c) => {
      const row = c.find((l) => l.item === it.id)
      if (row) return c.map((l) => (l.item === it.id ? { ...l, quantity: Math.min(l.quantity + 1, it.quantity) } : l))
      return [...c, { item: it.id, quantity: 1 }]
    })
  }

  /** − steps the quantity down; hitting zero drops the line off the cart. */
  function dec(id: number) {
    setCart((c) =>
      c.flatMap((l) => (l.item === id ? (l.quantity > 1 ? [{ ...l, quantity: l.quantity - 1 }] : []) : [l])),
    )
  }

  function inc(id: number) {
    const it = byId.get(id)
    setCart((c) => c.map((l) => (l.item === id ? { ...l, quantity: Math.min(l.quantity + 1, it?.quantity ?? l.quantity) } : l)))
  }

  function sold(r: KioskReceipt) {
    // Stock the sold lines out locally — no refetch needed.
    setData((l) => l?.map((x) => ({ ...x, quantity: r.lines.find((m) => m.item === x.id)?.balance_after ?? x.quantity })) ?? null)
    setCart([])
    setReceipt(r)
    setFlash({
      text: `Sale approved by ${r.created_by_name ?? 'staff'} — receipt ${r.number} for ${formatMoney(r.total)} (${r.method_label}).`,
      bad: false,
    })
  }

  return (
    <div className="space-y-5">
      <PageHeader
        t={t}
        icon={item.icon}
        title={item.label}
        text={item.description}
        actions={
          units > 0 ? (
            <span className={`inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-xs font-semibold ${t.chip}`}>
              <ShoppingCart className="size-3.5" />
              {units} {units === 1 ? 'item' : 'items'} · <span className={t.accentText}>{formatMoney(total)}</span>
            </span>
          ) : undefined
        }
      />

      {!me.branch ? (
        <Panel t={t}>
          <Empty
            t={t}
            icon={Building2}
            title="No branch allocated yet"
            text="Your account isn't assigned to a BnB branch, so there is no kiosk to sell from. Ask your manager or IT support to allocate you from HR → Branch allocation."
          />
        </Panel>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_24rem]">
          {/* ------------------------------------------------ catalogue */}
          <section className={`min-w-0 p-4 sm:p-5 ${t.radius} ${t.card}`}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h3 className={`text-sm ${t.heading}`}>Catalogue</h3>
              <span className={`text-[11px] ${t.muted}`}>{items.length} {items.length === 1 ? 'item' : 'items'}</span>
            </div>
            <div className="mb-4 flex flex-col gap-2.5">
              <div className="relative sm:max-w-xs">
                <Search className={`pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 ${t.muted}`} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search the kiosk…"
                  className={`h-10 w-full rounded-full bg-transparent pl-10 pr-4 text-sm outline-none transition focus:ring-2 ${t.chip} ${t.ring}`}
                />
              </div>
              <div className="flex gap-1.5 overflow-x-auto pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <button
                  type="button" onClick={() => setCat('')}
                  className={`h-8 shrink-0 rounded-full px-4 text-[11px] font-semibold transition ${cat === '' ? t.brandMark : `${t.chip} hover:brightness-95 dark:hover:brightness-125`}`}
                >
                  All
                </button>
                {cats.map((c) => (
                  <button
                    key={c.value} type="button" onClick={() => setCat(cat === c.value ? '' : c.value)}
                    className={`h-8 shrink-0 rounded-full px-4 text-[11px] font-semibold transition ${cat === c.value ? t.brandMark : `${t.chip} hover:brightness-95 dark:hover:brightness-125`}`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            {error ? (
              <ErrorNote t={t} message={error} onRetry={reload} />
            ) : loading && !data ? (
              <Loading t={t} />
            ) : !items.length ? (
              <Empty
                t={t}
                icon={Package}
                title={data?.length ? 'No items match' : 'No kiosk items yet'}
                text={data?.length ? 'Try a different search or category.' : 'Register items under Items & stock first, then stock them in.'}
              />
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
                <AnimatePresence initial={false}>
                  {items.map((it) => {
                    const inCart = cart.find((l) => l.item === it.id)
                    const soldOut = it.quantity === 0 || (inCart?.quantity ?? 0) >= it.quantity
                    return (
                      <motion.button
                        key={it.id}
                        type="button"
                        layout
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96 }}
                        disabled={soldOut}
                        onClick={() => add(it)}
                        className={`group relative flex flex-col overflow-hidden text-left transition-all duration-300 disabled:cursor-not-allowed ${t.radius} ${t.card} ${
                          inCart
                            ? `ring-2 ${t.ring} shadow-lg`
                            : soldOut
                              ? 'opacity-60'
                              : `${t.cardHover} hover:-translate-y-0.5 hover:shadow-lg`
                        }`}
                      >
                        <div className={`relative aspect-[4/3] w-full overflow-hidden ${t.iconBox}`}>
                          {it.image ? (
                            <img
                              src={it.image} alt="" loading="lazy"
                              className={`size-full object-cover transition-transform duration-500 ${soldOut ? 'grayscale' : 'group-hover:scale-105'}`}
                            />
                          ) : (
                            <span className="grid size-full place-items-center"><Package className={`size-9 opacity-40 ${soldOut ? 'grayscale' : ''}`} /></span>
                          )}
                          <span className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/50 to-transparent" />
                          <span className="absolute left-2 top-2"><Pill tone={stockTone(it.quantity)}>{it.quantity === 0 ? 'Out' : it.quantity}</Pill></span>
                          <span className="absolute bottom-2 left-2 rounded-full bg-black/55 px-2.5 py-1 text-xs font-bold text-white backdrop-blur-sm">
                            {formatMoney(it.price)}
                          </span>
                          {inCart ? (
                            <span className={`absolute right-2 top-2 grid size-7 place-items-center rounded-full text-[11px] font-bold text-white shadow-lg ${t.brandMark}`}>
                              ×{inCart.quantity}
                            </span>
                          ) : (
                            !soldOut && (
                              <span className="absolute bottom-2 right-2 grid size-8 place-items-center rounded-full bg-white/90 text-slate-800 shadow-lg backdrop-blur-sm transition group-hover:scale-110 dark:bg-white/15 dark:text-white">
                                <Plus className="size-4" />
                              </span>
                            )
                          )}
                          {it.quantity === 0 && (
                            <span className="absolute inset-0 grid place-items-center bg-black/35">
                              <span className="rounded-full bg-black/60 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-white backdrop-blur-sm">Out of stock</span>
                            </span>
                          )}
                        </div>
                        <div className="flex w-full flex-1 flex-col gap-0.5 p-3">
                          <p className="truncate text-xs font-semibold sm:text-sm">{it.name}</p>
                          <p className={`truncate text-[11px] ${t.muted}`}>{it.category_label}</p>
                        </div>
                      </motion.button>
                    )
                  })}
                </AnimatePresence>
              </div>
            )}
          </section>

          {/* ------------------------------------------------------ cart */}
          <section className={`lg:sticky lg:top-4 ${t.radius} ${t.card}`}>
            <div className="flex items-center gap-2.5 border-b border-slate-900/10 px-4 py-3.5 dark:border-white/10">
              <span className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
                <ShoppingCart className="size-4" />
              </span>
              <h3 className={`flex-1 text-sm ${t.heading}`}>Cart</h3>
              {units > 0 && (
                <>
                  <Pill tone="blue">{units} {units === 1 ? 'item' : 'items'}</Pill>
                  <button
                    type="button"
                    onClick={() => setCart([])}
                    className={`text-[11px] font-semibold ${t.muted} hover:text-rose-500`}
                  >
                    Clear
                  </button>
                </>
              )}
            </div>
            <div className="p-4">
              <div className="mb-3"><Flash message={flash.text} tone={flash.bad ? 'red' : 'green'} /></div>

              {!lines.length ? (
                <Empty t={t} icon={ShoppingCart} title="Cart is empty" text="Tap items on the left to build the sale." />
              ) : (
                <ul className="-mx-1 max-h-[22rem] space-y-1.5 overflow-y-auto px-1">
                  <AnimatePresence initial={false}>
                    {lines.map(({ line, it }) => (
                      <motion.li
                        key={line.item}
                        layout
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, x: -12 }}
                        className={`flex items-center gap-2.5 p-2 ${t.radius} ${t.chip}`}
                      >
                        <span className={`grid size-11 shrink-0 place-items-center overflow-hidden ${t.radius} ${t.iconBox}`}>
                          {it!.image ? <img src={it!.image} alt="" className="size-full object-cover" /> : <Package className="size-4 opacity-60" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold">{it!.name}</p>
                          <p className={`text-[11px] ${t.muted}`}>{formatMoney(it!.price)} each</p>
                        </div>
                        <div className={`flex shrink-0 items-center rounded-full p-0.5 ${t.card}`}>
                          <button
                            type="button" aria-label={`One less ${it!.name}`}
                            onClick={() => dec(line.item)}
                            className={`grid size-6.5 place-items-center rounded-full transition hover:bg-rose-500/10 hover:text-rose-500 ${t.radius}`}
                          >
                            <Minus className="size-3.5" />
                          </button>
                          <span className={`w-6 text-center text-xs font-bold tabular-nums ${t.heading}`}>{line.quantity}</span>
                          <button
                            type="button" aria-label={`One more ${it!.name}`}
                            disabled={line.quantity >= it!.quantity}
                            onClick={() => inc(line.item)}
                            className={`grid size-6.5 place-items-center rounded-full transition disabled:opacity-40 hover:bg-emerald-500/10 hover:text-emerald-500 ${t.radius}`}
                          >
                            <Plus className="size-3.5" />
                          </button>
                        </div>
                        <span className={`w-16 shrink-0 text-right text-xs font-bold tabular-nums ${t.heading}`}>
                          {formatMoney(Number(it!.price) * line.quantity)}
                        </span>
                        <button
                          type="button" aria-label={`Remove ${it!.name} from cart`}
                          onClick={() => setCart((c) => c.filter((l) => l.item !== line.item))}
                          className={`grid size-7 shrink-0 place-items-center ${t.radius} ${t.muted} hover:text-rose-500`}
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
              )}

              <div className={`mt-4 space-y-3.5 border-t pt-4 ${t.sidebarDivider}`}>
                <Select t={t} label="Paid through" value={picked} onChange={(e) => setMethod(e.target.value as KioskMethod)}>
                  {methods.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </Select>
                <div className={`flex items-center justify-between px-1 py-1.5 ${t.radius} ${t.iconBox}`}>
                  <span className={`pl-2 text-sm font-medium ${t.muted}`}>Total</span>
                  <span className={`pr-2 text-xl font-bold tabular-nums ${t.heading}`}>{formatMoney(total)}</span>
                </div>
                <Button t={t} className="h-11 w-full text-sm" disabled={!lines.length} onClick={() => setApproveOpen(true)}>
                  <BadgeCheck className="size-4" /> Charge {formatMoney(total)}
                </Button>
                <p className={`flex items-center justify-center gap-1.5 text-center text-[10px] ${t.muted}`}>
                  <ShieldCheck className="size-3" /> A staff member approves with their 6-digit code
                </p>
              </div>
            </div>
          </section>
        </div>
      )}

      <ApproveDialog
        t={t}
        open={approveOpen}
        total={total}
        lines={lines.length}
        method={picked}
        cart={cart}
        onClose={() => setApproveOpen(false)}
        onDone={sold}
      />
      <ReceiptSheet t={t} me={me} receipt={receipt} onClose={() => setReceipt(null)} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Approve with a 6-digit staff code                                   */
/* ------------------------------------------------------------------ */

function ApproveDialog({ t, open, total, lines, method, cart, onClose, onDone }: {
  t: WorkspaceTheme
  open: boolean
  total: number
  lines: number
  method: KioskMethod
  cart: CartLine[]
  onClose: () => void
  onDone: (receipt: KioskReceipt) => void
}) {
  return (
    <AnimatePresence>
      {open && (
        <ApproveForm
          key={cart.map((l) => `${l.item}:${l.quantity}`).join(',')}
          t={t} total={total} lines={lines} method={method} cart={cart} onClose={onClose} onDone={onDone}
        />
      )}
    </AnimatePresence>
  )
}

function ApproveForm({ t, total, lines, method, cart, onClose, onDone }: {
  t: WorkspaceTheme
  total: number
  lines: number
  method: KioskMethod
  cart: CartLine[]
  onClose: () => void
  onDone: (receipt: KioskReceipt) => void
}) {
  const [code, setCode] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const codeRef = useRef<HTMLInputElement>(null)
  const ready = /^\d{6}$/.test(code)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function save(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    setMessage('')
    try {
      onDone(await bnb.sellKiosk({
        method,
        staff_code: code,
        sale_lines: cart.map((l) => ({ item: l.item, quantity: l.quantity })),
      }))
      onClose()
    } catch (err) {
      const { message, fields } = parseApiError(err)
      setErrors(fields)
      setMessage(message)
    } finally {
      setSaving(false)
    }
  }

  const MethodIcon = METHOD_ICON[method] ?? Wallet
  return (
    <motion.div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    >
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm" />
      <motion.form
        onSubmit={save}
        role="dialog" aria-modal="true" aria-label="Approve the sale"
        initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        className={`relative my-auto flex w-full max-w-sm flex-col overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10">
          <div className="flex min-w-0 items-center gap-3">
            <span className={`grid size-10 shrink-0 place-items-center ${t.radius} ${t.iconBox}`}>
              <ShieldCheck className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className={`truncate text-base ${t.heading}`}>Approve the sale</h3>
              <p className={`flex items-center gap-1.5 text-xs ${t.muted}`}>
                {lines} {lines === 1 ? 'line' : 'lines'} · <MethodIcon className="size-3" /> {KIOSK_METHODS.find((m) => m.value === method)?.label} · {formatMoney(total)}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`grid size-9 shrink-0 place-items-center ${t.radius} ${t.iconButton}`}>
            <X className="size-4" />
          </button>
        </header>

        <div className="px-5 py-6">
          <p className={`mb-3 text-center text-[11px] font-medium ${t.muted}`}>Staff 6-digit code</p>
          {/* Segmented PIN — an invisible input carries the value while the
              boxes mirror each digit. */}
          <div className="relative mx-auto w-fit cursor-text" onClick={() => codeRef.current?.focus()}>
            <input
              ref={codeRef}
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              maxLength={6}
              aria-label="Staff 6-digit code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              required
              className="absolute inset-0 z-10 w-full opacity-0"
            />
            <div className="grid grid-cols-6 gap-2">
              {Array.from({ length: 6 }, (_, i) => (
                <span
                  key={i}
                  className={`grid size-10 place-items-center text-lg font-bold tabular-nums transition sm:size-11 ${t.radius} ${t.chip} ${
                    i === code.length ? `${t.ring} ring-2` : ''
                  } ${code[i] ? t.heading : t.muted}`}
                >
                  {code[i] ? '●' : ''}
                </span>
              ))}
            </div>
          </div>
          {errors.staff_code && <p className="mt-3 text-center text-[11px] text-rose-500">{errors.staff_code}</p>}
        </div>

        <footer className="space-y-3 border-t border-slate-900/10 px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <Flash message={message} tone="red" />
          <div className="flex justify-end gap-2">
            <Button t={t} variant="ghost" onClick={onClose}>Cancel</Button>
            <Button t={t} type="submit" busy={saving} disabled={!ready}>
              <Store className="size-3.5" /> Sell {formatMoney(total)}
            </Button>
          </div>
        </footer>
      </motion.form>
    </motion.div>
  )
}

/* ------------------------------------------------------------------ */
/* Receipt sheet after a sale                                          */
/* ------------------------------------------------------------------ */

/** Opens a print tab with the receipt formatted like a till slip — the button
 *  click opens the window, then the letterhead resolves and the ticket's own
 *  load handler fires the print dialog. */
async function printKioskReceipt(receipt: KioskReceipt, me: Employee) {
  const win = window.open('', '_blank', 'width=420,height=640')
  if (!win) return
  const c = await companyOf(me)
  const dt = new Date(receipt.created_at).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const rows = receipt.lines
    .map(
      (l) => `<tr>
        <td class="item">${escHtml(l.item_name)} <span class="muted">×${l.quantity} @ ${escHtml(formatMoney(l.unit_price ?? 0))}</span></td>
        <td class="amt">${escHtml(formatMoney(l.amount ?? 0))}</td>
      </tr>`,
    )
    .join('')
  win.document.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escHtml(receipt.number)} — Kiosk receipt</title>
    <style>
      * { margin: 0; box-sizing: border-box; }
      body { font: 12px/1.5 'Courier New', monospace; color: #0f172a; padding: 2mm 0 0; }
      .ticket { width: 72mm; max-width: 100%; margin: 0 auto; }
      .center { text-align: center; }
      .company { font-size: 15px; font-weight: 700; letter-spacing: .04em; }
      .muted { color: #64748b; }
      .rule { border-top: 1px dashed #94a3b8; margin: 10px 0; }
      table { width: 100%; border-collapse: collapse; }
      td { padding: 3px 0; vertical-align: top; }
      .amt { text-align: right; white-space: nowrap; }
      .total td { font-size: 14px; font-weight: 700; padding-top: 8px; }
      h1 { font-size: 13px; letter-spacing: .08em; margin-top: 4px; }
      .ref { font-size: 15px; font-weight: 800; letter-spacing: .08em; margin-top: 2px; }
      .foot { margin-top: 12px; }
    </style>
  </head>
  <body>
    <div class="ticket">
      <div class="center">
        ${c.photo ? `<img src="${escHtml(c.photo)}" alt="" style="display:block;width:44px;height:44px;object-fit:cover;border-radius:10px;margin:0 auto 6px" />` : ''}
        <p class="company">${escHtml(c.name)}</p>
        ${c.contact ? `<p class="muted">${escHtml(c.contact)}</p>` : ''}
        <h1>KIOSK RECEIPT</h1>
        <p class="ref">${escHtml(receipt.number)}</p>
      </div>
      <div class="rule"></div>
      <table>
        <tr><td class="muted">Receipt</td><td class="amt">${escHtml(receipt.number)}</td></tr>
        <tr><td class="muted">Date</td><td class="amt">${escHtml(dt)}</td></tr>
        <tr><td class="muted">Served by</td><td class="amt">${escHtml(receipt.created_by_name ?? '—')}</td></tr>
        <tr><td class="muted">Paid via</td><td class="amt">${escHtml(receipt.method_label)}</td></tr>
      </table>
      <div class="rule"></div>
      <table>${rows}</table>
      ${receipt.note ? `<p class="muted" style="margin-top:6px">${escHtml(receipt.note)}</p>` : ''}
      <div class="rule"></div>
      <table><tr class="total"><td>Total</td><td class="amt">${escHtml(formatMoney(receipt.total))}</td></tr></table>
      <div class="rule"></div>
      <p class="center muted foot">Thank you for shopping with us · ${escHtml(stamp())}</p>
    </div>
    <script>
      // An 80 mm roll has no fixed page length and 'size: 80mm auto' is
      // invalid CSS browsers drop — measure the ticket and declare a real
      // page size so the printer feeds exactly this far and cuts once.
      window.addEventListener('load', () => {
        var mm = document.body.getBoundingClientRect().height / 3.7795275591 + 3
        var tag = document.createElement('style')
        tag.textContent = '@page { size: 80mm ' + mm.toFixed(1) + 'mm; margin: 0 }'
        document.head.appendChild(tag)
        window.print()
      })
    </script>
  </body>
</html>`)
  win.document.close()
}

function ReceiptSheet({ t, me, receipt, onClose }: { t: WorkspaceTheme; me: Employee; receipt: KioskReceipt | null; onClose: () => void }) {
  return (
    <AnimatePresence>
      {receipt && (
        <motion.div
          key={receipt.id}
          className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        >
          <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm" />
          <motion.div
            role="dialog" aria-modal="true" aria-label={`Receipt ${receipt.number}`}
            initial={{ scale: 0.94, y: 12 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 340, damping: 30 }}
            className={`relative my-auto w-full max-w-sm overflow-hidden shadow-2xl ${t.radius} ${t.root}`}
          >
            <div className="flex flex-col items-center gap-1.5 px-5 pb-4 pt-6 text-center">
              <motion.span
                initial={{ scale: 0 }} animate={{ scale: 1 }}
                transition={{ type: 'spring', stiffness: 380, damping: 18, delay: 0.08 }}
                className="grid size-12 place-items-center rounded-full bg-emerald-500/15 text-emerald-500"
              >
                <CheckCircle2 className="size-6" />
              </motion.span>
              <h3 className={`font-mono text-base ${t.heading}`}>{receipt.number}</h3>
              <p className={`text-xs ${t.muted}`}>Served by {receipt.created_by_name ?? '—'} · {receipt.method_label}</p>
            </div>
            <ul className="divide-y divide-dashed divide-slate-900/10 border-y border-dashed border-slate-900/15 px-5 dark:divide-white/10 dark:border-white/15">
              {receipt.lines.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
                  <span className="min-w-0 truncate font-semibold">{l.item_name} <span className={t.muted}>×{l.quantity}</span></span>
                  <span className="shrink-0 tabular-nums">{formatMoney(l.amount ?? 0)}</span>
                </li>
              ))}
            </ul>
            <footer className="flex items-center justify-between px-5 py-4">
              <span className={`text-sm ${t.heading}`}>Total</span>
              <span className={`text-xl font-bold tabular-nums ${t.heading}`}>{formatMoney(receipt.total)}</span>
            </footer>
            <div className="flex gap-2 border-t border-slate-900/10 px-5 py-3 dark:border-white/10">
              <Button t={t} variant="ghost" onClick={onClose}>Done</Button>
              <Button t={t} className="flex-1" onClick={() => void printKioskReceipt(receipt, me)}>
                <Printer className="size-3.5" /> Print receipt
              </Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
