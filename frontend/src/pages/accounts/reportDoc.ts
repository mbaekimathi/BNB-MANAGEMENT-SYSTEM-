import { share, type Employee } from '../../lib/api'
import { bnb } from '../../lib/bnb'
import { formatDate } from '../../lib/hr'

/** One name on the report's participant strip — who they are and their
 *  share of the money the report's window handled (0–100). */
export interface ReportParticipant {
  name: string
  pct: number
}

/** The branch manager's sign-off on a report's paper trail — prints as the
 *  APPROVED stamp at the document's top-right corner. */
export interface ReportApproval {
  /** The approving manager's full name. */
  by: string
  /** When they approved — the stamp() date-time text. */
  at: string
  /** The branch they manage — shown under their name. */
  branch?: string
}

/** Document identity for a printed/PDF report — every report page sets its title. */
export interface ReportDocMeta {
  title: string
  fromD: string
  toD: string
  me?: Employee
  /** Session/shift chip text — appended to the period line so an overnight
   *  till's report reads as its "5–6" span, not just the picked day. */
  session?: string
  /** The members whose work the report covers, biggest money share first —
   *  printed bold under the title. */
  participants?: ReportParticipant[]
  /** The manager's sign-off — set once their 6-digit code approves the
   *  print/download/share; the document carries their APPROVED stamp. */
  approval?: ReportApproval
  /** Wide ledgers print sideways so their columns fit the page. */
  landscape?: boolean
}

/** A report's participant strip — `[member, money]` pairs collapse to each
 *  member's share of the total handled, biggest first. Pages outside the
 *  session flow (kiosk, transactions, guest lists) build it from the very
 *  rows they print; session reports get the same figures from tillStaff. */
export const participantsOf = (entries: Iterable<readonly [string | null | undefined, number]>): ReportParticipant[] => {
  const per = new Map<string, number>()
  for (const [name, amount] of entries) {
    if (name) per.set(name, (per.get(name) ?? 0) + Math.abs(amount))
  }
  const total = [...per.values()].reduce((s, n) => s + n, 0)
  return [...per.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, money]) => ({ name, pct: total > 0 ? (money / total) * 100 : 0 }))
}

/** A share's print text — whole percents read clean, small ones keep a decimal. */
export const shareText = (pct: number) => `${pct < 10 && pct !== Math.round(pct) ? pct.toFixed(1) : Math.round(pct)}%`

/** The bold participant strip under the title — names with each one's
 *  money-handled share of the report, e.g. "Participants — Jane 62% · John 38%". */
const crewHtml = (doc: ReportDocMeta) =>
  doc.participants?.length
    ? `<p class="rp-crew">Participants — ${doc.participants.map((p) => `<b>${escHtml(p.name)} ${shareText(p.pct)}</b>`).join(' · ')}</p>`
    : ''

/** The manager's APPROVED stamp — sits at the document's top-right corner in
 *  normal flow (inside .rp-meta), so it can never overlap the letterhead. */
const approvalHtml = (doc: ReportDocMeta) => {
  const a = doc.approval
  if (!a) return ''
  const line = [a.branch, 'Branch Manager', a.at].filter(Boolean).join(' · ')
  return `
    <div class="rp-stamp">
      <span class="rp-stamp-in">
        <span class="rp-stamp-word">&#10003; Approved</span>
        <span class="rp-stamp-by">${escHtml(a.by)}</span>
        <span class="rp-stamp-at">${escHtml(line)}</span>
      </span>
    </div>`
}

export const escHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      default: return '&#39;'
    }
  })

export const mono = (name: string) =>
  name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('')

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

export const stamp = (d?: string | Date) =>
  (d ? new Date(d) : new Date()).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

export interface Company {
  name: string
  code: string
  contact: string
  photo: string | null
}

/** The caller's live branch profile — shared so print + PDF make one request. */
const fetchMyBranch = share(async () => {
  try {
    return await bnb.myBranch()
  } catch {
    return null
  }
})

/** Company letterhead details — the branch the signed-in user works at, read
 *  live from the branch profile with the session user as fallback. */
export async function companyOf(me?: Employee): Promise<Company> {
  const prof = await fetchMyBranch()
  const b = me?.branch_detail
  const contact = [prof?.location || b?.location, prof?.phone || b?.phone, prof?.email || b?.email].filter(Boolean).join(' · ')
  return {
    name: prof?.name || b?.name || me?.branch_name || 'Haven Stays',
    code: prof?.code || b?.code || '',
    contact,
    photo: prof?.photo || b?.photo || null,
  }
}

const reportRoot = () => document.querySelector<HTMLElement>('[data-report-root]')

/** Clone of the live report area with toolbars and form controls stripped. */
function reportClone(root: HTMLElement) {
  const clone = root.cloneNode(true) as HTMLElement
  clone.querySelectorAll('[data-report-toolbar], button, input, select, textarea').forEach((el) => el.remove())
  return clone
}

/** The document markup shared by print and PDF — company letterhead, the
 *  report snapshot and the footer — so both outputs are the same page. The
 *  classes are styled by the shared #report-print/.report-doc rules in
 *  index.css. */
function docHtml(doc: ReportDocMeta, c: Company, generated: string, bodyHtml: string) {
  const prepared = doc.me ? `by ${doc.me.full_name} · ${doc.me.role_label}` : ''
  return `
    <header class="rp-head">
      <div class="rp-brand">
        ${c.photo
          ? `<img class="rp-logo" src="${escHtml(c.photo)}" alt="" />`
          : `<span class="rp-logo rp-mono">${escHtml(mono(c.name) || 'HS')}</span>`}
        <div>
          <p class="rp-company">${escHtml(c.name)}</p>
          ${c.contact ? `<p class="rp-contact">${escHtml(c.contact)}</p>` : ''}
        </div>
      </div>
      <div class="rp-meta">
        ${approvalHtml(doc)}
        <p class="rp-title">${escHtml(doc.title)}</p>
        ${crewHtml(doc)}
        <p class="rp-sub">${escHtml((doc.fromD === doc.toD ? formatDate(doc.fromD) : `${formatDate(doc.fromD)} — ${formatDate(doc.toD)}`) + (doc.session ? ` · ${doc.session}` : ''))}</p>
        <p class="rp-sub">Generated ${escHtml(generated)}${prepared ? ` · ${escHtml(prepared)}` : ''}</p>
      </div>
    </header>
    <div class="rp-rule"></div>
    <main class="rp-body">${bodyHtml}</main>
    <footer class="rp-foot">
      <span>${escHtml(c.name)}${c.code ? ` · Branch ${escHtml(c.code)}` : ''}</span>
      <span>Haven Stays · Generated ${escHtml(generated)}</span>
    </footer>`
}

/** Print: snapshot the report into a clean document (company letterhead +
 *  report + footer) and print only that — the app chrome is hidden by the
 *  print stylesheet in index.css. Dark mode is lifted so the printout is light. */
export async function printReport(doc: ReportDocMeta) {
  const root = reportRoot()
  if (!root) {
    window.print()
    return
  }
  const c = await companyOf(doc.me)
  const clone = reportClone(root)

  let host = document.getElementById('report-print')
  if (!host) {
    host = document.createElement('div')
    host.id = 'report-print'
    document.body.appendChild(host)
  }
  host.innerHTML = docHtml(doc, c, stamp(), clone.innerHTML)

  const htmlEl = document.documentElement
  const dark = htmlEl.classList.contains('dark')
  const restore = () => {
    if (dark) htmlEl.classList.add('dark')
    window.removeEventListener('afterprint', restore)
  }
  window.addEventListener('afterprint', restore)
  if (dark) htmlEl.classList.remove('dark')
  window.print()
}

const MM_TO_PX = 96 / 25.4
const MM_TO_PT = 72 / 25.4

/** Colours html2canvas can't parse (Tailwind v4 emits oklch() and
 *  color-mix()) get a canvas-rendered rgba() equivalent inlined, and CSS
 *  grids (unsupported) flatten to fixed-width flex rows. Runs on the staged
 *  PDF document inside its iframe — the live page is untouched. `var(--x)`
 *  and `currentcolor` inside a colour are resolved against the element first,
 *  so opacity utilities like `bg-slate-800/50` keep their real tone. */
function compatForCanvas(frameDoc: Document) {
  const win = frameDoc.defaultView
  if (!win) return
  const probe = document.createElement('canvas')
  probe.width = probe.height = 1
  const ctx = probe.getContext('2d', { willReadFrequently: true })
  const HAS_FN = /\b(?:oklch|oklab|color-mix|lch|lab|hwb|color)\(/i
  const FN = /\b(?:oklch|oklab|color-mix|lch|lab|hwb|color)\((?:[^()"']|\([^()]*\))*\)/gi
  const rgbOf = (css: string, cs: CSSStyleDeclaration): string => {
    if (!ctx) return 'rgb(0, 0, 0)'
    const resolved = css
      .replace(/var\((--[\w-]+)(?:\s*,[^)]*)?\)/g, (_m, name: string) => cs.getPropertyValue(name).trim())
      .replace(/currentcolor/gi, cs.color)
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#010203'
    ctx.fillStyle = resolved
    if (ctx.fillStyle === '#010203') return 'rgb(0, 0, 0)'
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return `rgba(${d[0]}, ${d[1]}, ${d[2]}, ${(d[3] / 255).toFixed(3)})`
  }
  const PROPS = [
    'color', 'background-color', 'background-image',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'outline-color', 'text-decoration-color', 'caret-color', 'column-rule-color',
    'fill', 'stroke', 'stop-color', 'box-shadow', 'text-shadow',
  ]
  const grids: {
    el: HTMLElement
    kids: { el: HTMLElement; w: string }[]
    row: string
    col: string
    jc: string
    ai: string
  }[] = []
  const flexPos = (v: string) => (v === 'center' ? 'center' : v === 'end' || v === 'flex-end' ? 'flex-end' : 'flex-start')
  for (const el of Array.from(frameDoc.querySelectorAll<HTMLElement>('.report-doc *'))) {
    const cs = win.getComputedStyle(el)
    for (const p of PROPS) {
      const v = cs.getPropertyValue(p)
      if (v && HAS_FN.test(v)) {
        FN.lastIndex = 0
        el.style.setProperty(p, v.replace(FN, (m) => rgbOf(m, cs)))
      }
    }
    if (cs.display === 'grid' || cs.display === 'inline-grid') {
      grids.push({
        el,
        kids: Array.from(el.children).map((k) => ({ el: k as HTMLElement, w: win.getComputedStyle(k).width })),
        row: cs.rowGap,
        col: cs.columnGap,
        jc: flexPos(cs.justifyContent === 'normal' ? cs.justifyItems : cs.justifyContent),
        ai: cs.alignItems === 'normal' ? '' : cs.alignItems,
      })
    }
  }
  for (const g of grids) {
    g.el.style.display = 'flex'
    g.el.style.flexWrap = 'wrap'
    g.el.style.justifyContent = g.jc
    if (g.ai) g.el.style.alignItems = g.ai
    if (g.row !== 'normal') g.el.style.rowGap = g.row
    if (g.col !== 'normal') g.el.style.columnGap = g.col
    for (const k of g.kids) {
      k.el.style.flex = '0 0 auto'
      k.el.style.width = k.w
    }
  }
}

/** The report's PDF file name — Download and Share hand out the same file. */
const pdfName = (doc: ReportDocMeta) => `${slug(doc.title)}-${doc.fromD}-to-${doc.toD}.pdf`

/** PDF: render the very document Print produces — same letterhead, same
 *  report snapshot, same compact stat strip — staged off-screen in an iframe
 *  sized to the paper so media queries resolve exactly as they do when
 *  printing. The staged page is rasterised and sliced into A4 pages, with
 *  each cut snapped to a blank row so no text line is split. Download and
 *  Share share this pipeline — the built document comes back unsaved so the
 *  caller picks where it goes. */
async function buildReportPdf(doc: ReportDocMeta) {
  const root = reportRoot()
  if (!root) return null
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')])
  const c = await companyOf(doc.me)
  const clone = reportClone(root)

  /** Paper at 96 dpi: A4 portrait is 794×1123 px, landscape 1123×794 px.
   *  The 5 mm margin mirrors the print stylesheet's @page rule. */
  const landscape = !!doc.landscape
  const pagePx = {
    w: Math.round((landscape ? 297 : 210) * MM_TO_PX),
    h: Math.round((landscape ? 210 : 297) * MM_TO_PX),
  }
  const marginPx = Math.round(5 * MM_TO_PX)
  const contentPx = pagePx.w - marginPx * 2

  const iframe = document.createElement('iframe')
  iframe.style.cssText = `position:fixed; left:${-pagePx.w - 64}px; top:0; width:${pagePx.w}px; height:${pagePx.h}px; border:0; visibility:hidden;`
  const styles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]')).map((el) => el.outerHTML).join('')
  const loaded = new Promise<void>((resolve) => {
    iframe.addEventListener('load', () => resolve(), { once: true })
    setTimeout(resolve, 4000)
  })
  iframe.srcdoc =
    `<!doctype html><html><head><base href="${location.href}">${styles}</head>` +
    `<body style="margin:0"><div class="report-doc" style="width:${contentPx}px">${docHtml(doc, c, stamp(), clone.innerHTML)}</div></body></html>`
  document.body.appendChild(iframe)
  try {
    await loaded
    /** The srcdoc document replaces the iframe's initial about:blank, so the
     *  document must be read after load — a reference grabbed earlier goes
     *  stale and every lookup misses. A short poll covers engines whose load
     *  event fires ahead of the new document settling. */
    let idoc = iframe.contentDocument
    let host = idoc?.querySelector<HTMLElement>('.report-doc') ?? null
    for (let i = 0; !host && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100))
      idoc = iframe.contentDocument
      host = idoc?.querySelector<HTMLElement>('.report-doc') ?? null
    }
    if (!idoc || !host) return null
    await idoc.fonts?.ready
    await Promise.all(
      Array.from(host.querySelectorAll('img')).map((img) =>
        img.complete ? null : new Promise<void>((r) => { img.onload = img.onerror = () => r() }),
      ),
    )
    compatForCanvas(idoc)

    /** Raster height is capped so very long reports stay inside the
     *  browser's canvas limits — scale drops before the canvas does. */
    const scale = Math.min(2, Math.sqrt(80_000_000 / (host.offsetWidth * Math.max(host.scrollHeight, 1))), 30_000 / Math.max(host.scrollHeight, 1))
    const canvas = await html2canvas(host, { scale, useCORS: true, backgroundColor: '#ffffff', logging: false })

    const pdf = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' })
    const PW = pdf.internal.pageSize.getWidth()
    const PH = pdf.internal.pageSize.getHeight()
    const M = 5 * MM_TO_PT
    const imgW = PW - M * 2
    const pxPerPt = canvas.width / imgW
    const sliceH = (PH - M * 2) * pxPerPt

    /** Fully-blank rows of the render — page cuts snap to the nearest one so
     *  a page never ends mid-text or mid-row. */
    const blankRow = (() => {
      const g = canvas.getContext('2d')
      if (!g) return () => false
      const { data, width } = g.getImageData(0, 0, canvas.width, canvas.height)
      const blank = new Uint8Array(canvas.height)
      for (let y = 0; y < canvas.height; y++) {
        let ok = 1
        for (let x = Math.floor(width * 0.02); x < Math.floor(width * 0.98); x += 3) {
          const i = (y * width + x) * 4
          if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) { ok = 0; break }
        }
        blank[y] = ok
      }
      return (y: number) => blank[y] === 1
    })()

    let start = 0
    while (start < canvas.height) {
      if (start) pdf.addPage()
      let end = Math.min(canvas.height, start + Math.round(sliceH))
      if (end < canvas.height) {
        let y = end - 1
        const earliest = start + Math.round(sliceH * 0.55)
        while (y > earliest && !blankRow(y)) y--
        if (y > earliest) end = y
      }
      const h = end - start
      const pc = document.createElement('canvas')
      pc.width = canvas.width
      pc.height = h
      pc.getContext('2d')!.drawImage(canvas, 0, start, canvas.width, h, 0, 0, canvas.width, h)
      pdf.addImage(pc.toDataURL('image/png'), 'PNG', M, M, imgW, h / pxPerPt)
      start = end
    }
    return pdf
  } finally {
    iframe.remove()
  }
}

export async function downloadReportPdf(doc: ReportDocMeta) {
  const pdf = await buildReportPdf(doc)
  pdf?.save(pdfName(doc))
}

/** Share: the same rendered PDF handed to the OS share sheet as a file —
 *  WhatsApp, Mail, Drive and friends pick it up there. Browsers that can't
 *  share files fall back to a plain download so the report still leaves as
 *  a PDF either way; the user dismissing the sheet (AbortError) cancels
 *  quietly, any other share failure drops to a download instead. */
export async function shareReportPdf(doc: ReportDocMeta) {
  const pdf = await buildReportPdf(doc)
  if (!pdf) return
  const name = pdfName(doc)
  const file = new File([pdf.output('blob')], name, { type: 'application/pdf' })
  if (!navigator.canShare?.({ files: [file] })) {
    pdf.save(name)
    return
  }
  const period = doc.fromD === doc.toD ? formatDate(doc.fromD) : `${formatDate(doc.fromD)} — ${formatDate(doc.toD)}`
  try {
    await navigator.share({ files: [file], title: doc.title, text: `${doc.title} · ${period}` })
  } catch (e) {
    if ((e as DOMException)?.name !== 'AbortError') pdf.save(name)
  }
}
