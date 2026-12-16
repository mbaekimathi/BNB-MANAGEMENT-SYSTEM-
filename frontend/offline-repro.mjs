import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

/** E2E: real built bundle + stub API. Verifies the offline layer end to end:
 *  login → GETs cache to IndexedDB → offline reload keeps the session →
 *  clock-in write queues in the outbox → reconnect drains it server-side. */

const DIST = path.resolve('dist')
const PORT = 8099
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64')
const jwt = (uid = 42) => `${b64({ alg: 'none' })}.${b64({ user_id: uid, exp: 9999999999, token_type: 'access' })}.x`

const USER = {
  id: 42, code: '424242', email: 'test@haven.co', first_name: 'Tess', last_name: 'Staff',
  full_name: 'Tess Staff', phone: '0700000000', photo: null,
  role: 'branch_employee', role_label: 'Branch Employee',
  status: 'active', status_label: 'Active', branch: 1, branch_name: 'Test Branch',
  branch_detail: null, reception_of: null, last_login: null, created_at: '2026-01-01T00:00:00Z',
}
const RECORD = {
  id: 7, employee: { id: 42, code: '424242', first_name: 'Tess', last_name: 'Staff', full_name: 'Tess Staff', role: 'branch_employee', role_label: 'Branch Employee', photo: null },
  date: '2026-12-16', status: 'present', status_label: 'Present',
  clock_in: '09:00:00', clock_out: null, system_clock_out: false, note: '',
}
let clockedIn = false
const posts = []

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const body = await new Promise((ok) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => ok(b))
  })
  if (url.pathname.startsWith('/api/')) {
    const p = url.pathname.slice(5)
    if (req.method === 'POST' && p === 'auth/login/') return send(res, 200, { access: jwt(), refresh: jwt(), user: USER })
    if (req.method === 'POST' && p === 'auth/refresh/') return send(res, 200, { access: jwt(), refresh: jwt() })
    if (req.method === 'POST' && p === 'auth/logout/') return send(res, 200, {})
    if (req.method === 'GET' && p === 'auth/me/') return send(res, 200, USER)
    if (req.method === 'GET' && p === 'auth/roles/') return send(res, 200, [])
    if (p === 'hr/my-attendance/') {
      if (req.method === 'POST') { clockedIn = true; posts.push(p + ' ' + body); return send(res, 200, RECORD) }
      return send(res, 200, { record: clockedIn ? RECORD : null, server_now: new Date().toISOString(), shift: null })
    }
    if (req.method === 'GET' && p === 'bnb/my-branch/') return send(res, 200, { id: 1, name: 'Test Branch' })
    if (req.method === 'GET') return send(res, 200, [])
    posts.push(`${req.method} ${p} ${body}`)
    return send(res, 200, {})
  }
  // static + SPA fallback (mirrors the production Django spa() view)
  let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
  let file = path.join(DIST, rel)
  if (!file.startsWith(DIST)) return send(res, 403, 'no', 'text/plain')
  if (!existsSync(file) || !statSync(file).isFile()) {
    file = path.extname(rel) ? file : path.join(DIST, 'index.html')
    if (!existsSync(file)) return send(res, 404, 'not found', 'text/plain')
  }
  send(res, 200, await readFile(file), MIME[path.extname(file)] ?? 'application/octet-stream')
})
await new Promise((r) => server.listen(PORT, r))

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--window-size=1280,900'] })
const page = await browser.newPage()
await page.setViewport({ width: 1280, height: 900 })
const errors = []
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`))
page.on('console', (m) => m.type() === 'error' && errors.push(`[console.error] ${m.text()}`))

const idbCounts = () => page.evaluate(() => new Promise((ok) => {
  const req = indexedDB.open('haven-offline')
  req.onsuccess = async () => {
    const db = req.result
    const count = (s) => new Promise((r) => { const q = db.transaction(s).objectStore(s).count(); q.onsuccess = () => r(q.result); q.onerror = () => r(-1) })
    ok({ gets: await count('gets'), outbox: await count('outbox') })
  }
  req.onerror = () => ok({ gets: -1, outbox: -1 })
}))
const bodyText = () => page.evaluate(() => document.body.innerText)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = true
const check = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!cond) pass = false }

// --- 1. Login while online ---
await page.goto(`http://localhost:${PORT}/login`, { waitUntil: 'networkidle2', timeout: 30000 })
await (await page.$$('input'))[0].click()
await page.keyboard.type('424242', { delay: 20 })
await (await page.$('input[type="password"]')).click()
await page.keyboard.type('Test123!', { delay: 20 })
await page.click('button[type="submit"]').catch(() => page.keyboard.press('Enter'))
await sleep(5000)
console.log('url after login:', page.url())
console.log('body after login:', JSON.stringify((await bodyText()).slice(0, 500)))
check('landed on employee workspace', page.url().includes('/branch-employee'))
const t1 = await bodyText()
check('attendance gate shows (clock-in modal)', /clock in to start your shift/i.test(t1))
const c1 = await idbCounts()
check('GET responses cached to IndexedDB', c1.gets >= 2, JSON.stringify(c1))

// --- 2. Reload while OFFLINE: session must survive via cached /auth/me/ ---
await page.setOfflineMode(true)
await sleep(300)
await page.reload({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => sleep(3000))
await sleep(4000)
const t2 = await bodyText()
check('offline reload keeps the workspace (not bounced to login)', page.url().includes('/branch-employee') && /clock in/i.test(t2))
check('offline banner visible', /offline/i.test(t2))

// --- 3. Clock in while offline → write queues ---
const btn = await page.$('button')
const buttons = await page.$$('button')
let clicked = false
for (const b of buttons) { const txt = await b.evaluate((el) => el.innerText); if (/clock in/i.test(txt)) { await b.click(); clicked = true; break } }
check('clock-in button found & clicked', clicked)
await sleep(1500)
const c2 = await idbCounts()
check('write parked in outbox', c2.outbox === 1, JSON.stringify(c2))
const t3 = await bodyText()
check('queued notice shows', /saved offline|queue|send when|waiting to send/i.test(t3), '')

// --- 4. Reconnect → outbox drains to the stub server ---
await page.setOfflineMode(false)
await sleep(4000)
const c3 = await idbCounts()
check('outbox drained', c3.outbox === 0, JSON.stringify(c3))
check('clock-in POST reached the server', posts.some((p) => p.includes('hr/my-attendance')), JSON.stringify(posts))
await sleep(2500)
const t4 = await bodyText()
check('gate cleared after synced clock-in', !/clock in to start your shift/i.test(t4))

console.log('---ERRORS---')
console.log(errors.slice(0, 15).join('\n') || '(none)')
console.log(pass ? 'ALL PASS' : 'FAILURES PRESENT')
await browser.close()
server.close()
process.exit(pass ? 0 : 1)
