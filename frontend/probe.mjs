import puppeteer from 'puppeteer-core'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://localhost:5174'
const [,, routeArg = '/admin/branch-setup', code = '424242', password = 'Test123!', width = '375'] = process.argv
// MSYS turns '/x/y' into 'C:/Program Files/Git/x/y' — pull the route back out if so.
const route = routeArg.includes('Git/') ? '/' + routeArg.split('Git/').pop() : routeArg

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] })
const page = await browser.newPage()
await page.setViewport({ width: +width, height: 812 })
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 30000 })
const ins = await page.$$('input')
await ins[0].click()
await page.keyboard.type(code, { delay: 10 })
const pw = (await page.$('input[type="password"]')) ?? ins[ins.length - 1]
await pw.click()
await pw.type(password, { delay: 10 })
await page.click('button[type="submit"]').catch(() => {})
await page.waitForFunction(() => !location.pathname.endsWith('/login'), { timeout: 20000 }).catch(() => {})
await new Promise((r) => setTimeout(r, 1000))
console.log('after login:', page.url())
const resp = await page.goto(BASE + route, { waitUntil: 'domcontentloaded', timeout: 30000 })
console.log('goto status:', resp?.status(), '->', page.url())
await new Promise((r) => setTimeout(r, 4000))
console.log('on:', page.url())

const out = await page.evaluate(() => {
  const vw = innerWidth
  const res = [`scrollW=${document.documentElement.scrollWidth} vw=${vw}`]
  const desc = (el) => {
    const cls = (el.className?.baseVal ?? el.className ?? '').toString().split(' ').filter(Boolean).slice(0, 5).join('.')
    return `${el.tagName.toLowerCase()} .${cls}`
  }
  const walk = (el, depth) => {
    const r = el.getBoundingClientRect()
    if (r.width === 0) return
    if (!(r.right > vw + 1 && r.left < vw) && !(r.left >= vw + 2)) return
    const style = getComputedStyle(el)
    if (style.pointerEvents === 'none') return
    res.push(`${'  '.repeat(depth)}${desc(el)} l=${Math.round(r.left)} r=${Math.round(r.right)} w=${Math.round(r.width)}`)
    for (const c of el.children) walk(c, depth + 1)
  }
  for (const c of document.body.children) walk(c, 0)
  return res.slice(0, 60).join('\n')
})
console.log(out)
await page.screenshot({ path: 'probe.png' })
await browser.close()
