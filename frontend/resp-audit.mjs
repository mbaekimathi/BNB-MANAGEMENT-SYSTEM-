import puppeteer from 'puppeteer-core'
import fs from 'node:fs'

const [,, code = '424242', password = 'Test123!', tag = 'run', base = 'http://localhost:5174'] = process.argv
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = base
const OUT = `resp-audit-${tag}`
fs.mkdirSync(OUT, { recursive: true })

const VIEWPORTS = [
  { name: 'mobile', width: 375, height: 812 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'desktop', width: 1440, height: 900 },
]

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--window-size=1440,900'],
})
const page = await browser.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`))

await page.setViewport({ width: 1440, height: 900 })
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 30000 })

// ---- login ----
const inputs = await page.$$('input')
await inputs[0].click()
await page.keyboard.type(code, { delay: 15 })
const pw = (await page.$('input[type="password"]')) ?? (await page.$('input[aria-label="6-digit password"]')) ?? inputs[inputs.length - 1]
await pw.click()
await pw.type(password, { delay: 10 })
await Promise.all([
  page.click('button[type="submit"]').catch(() => page.keyboard.press('Enter')),
  page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {}),
])
await new Promise((r) => setTimeout(r, 2000))
console.log('landed on:', page.url())

// ---- crawl every in-app route reachable from nav links ----
const base2 = '/' + page.url().split('/')[3]
const seen = new Set()
const queue = [base2]
const linksOf = async () =>
  page.evaluate((b) => {
    return [...document.querySelectorAll('a[href]')]
      .map((a) => a.getAttribute('href').split('#')[0].split('?')[0])
      .filter((h) => h.startsWith(b))
  }, base2)

// collect links from the landing page at desktop width (sidebar visible)
for (const h of await linksOf()) if (!seen.has(h)) { seen.add(h); queue.push(h) }
// also crawl one level deeper via module landing pages
for (const r of [...queue]) {
  await page.goto(BASE + r, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {})
  await new Promise((res) => setTimeout(res, 600))
  for (const h of await linksOf()) if (!seen.has(h)) { seen.add(h); queue.push(h) }
}
console.log('routes found:', queue.length)

const report = []

async function audit(url, vp) {
  await page.setViewport({ width: vp.width, height: vp.height })
  await page.goto(url.startsWith('http') ? url : BASE + url, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {})
  await new Promise((r) => setTimeout(r, 900))
  const res = await page.evaluate(() => {
    const doc = document.documentElement
    const vw = window.innerWidth
    const scrollW = doc.scrollWidth
    const desc = (el) => {
      const cls = (el.className?.baseVal ?? el.className ?? '').toString()
      return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} .${cls.split(' ').filter(Boolean).slice(0, 5).join('.')}`
    }
    const hasXScroller = (el) => {
      for (let n = el.parentElement; n; n = n.parentElement) {
        const s = getComputedStyle(n)
        if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && n.scrollWidth > n.clientWidth + 1) return true
      }
      return false
    }
    // elements poking past the right edge with NO scrollable ancestor = truly cut off
    const offenders = []
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect()
      if (r.width === 0) continue
      const style = getComputedStyle(el)
      if (style.position === 'fixed') continue
      if (style.pointerEvents === 'none' || el.closest('[aria-hidden="true"], .pointer-events-none')) continue
      const pokesOut = r.right > vw + 1 && r.left < vw
      const fullyOff = r.left >= vw + 2
      if (!pokesOut && !fullyOff) continue
      if (hasXScroller(el)) continue
      const p = el.parentElement
      if (p) {
        const pr = p.getBoundingClientRect()
        if ((pr.right > vw + 1 && pr.left < vw) || pr.left >= vw + 2) continue // outermost only
      }
      offenders.push(`${desc(el)} l=${Math.round(r.left)} r=${Math.round(r.right)} w=${Math.round(r.width)}`)
      if (offenders.length >= 10) break
    }
    return { scrollW, vw, offenders }
  })
  return res
}

for (const route of queue) {
  for (const vp of VIEWPORTS) {
    const res = await audit(route, vp)
    const bad = res.offenders.length
    report.push({ route, vp: vp.name, ...res })
    const slug = route.replace(/\//g, '_') || '_root'
    if (bad) {
      await page.screenshot({ path: `${OUT}/BAD_${slug}__${vp.name}.png` })
      console.log(`\n!! ${route} @ ${vp.name}: scrollW=${res.scrollW} vw=${res.vw}`)
      res.offenders.forEach((o) => console.log('   ', o))
    } else {
      console.log(`ok ${route} @ ${vp.name}`)
    }
  }
}

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2))
if (errors.length) console.log('\nJS ERRORS:\n' + errors.slice(0, 10).join('\n'))
await browser.close()
console.log('\nDone.')
