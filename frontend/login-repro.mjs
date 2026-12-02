import puppeteer from 'puppeteer-core'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const URL = 'http://localhost:5173/login'

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--window-size=1280,900'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1280, height: 900 })

const errors = []
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`[console.${m.type()}] ${m.text()}`)
})
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`))
page.on('requestfailed', (r) => errors.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`))

await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 })
console.log('loaded login:', page.url())

// Fill the 6-digit code (CodeInput renders 6 boxes or one input) and password.
const typed = await page.evaluate(() => {
  const inputs = [...document.querySelectorAll('input')]
  return inputs.map((i) => ({ type: i.type, name: i.name, ph: i.placeholder, aria: i.getAttribute('aria-label'), inputmode: i.inputMode, maxlength: i.maxLength }))
})
console.log('inputs:', JSON.stringify(typed))

// Type the code into the first text-ish input and password into the password field.
const codeInput = (await page.$$('input'))[0]
await codeInput.click()
await page.keyboard.type('424242', { delay: 30 })
const pw = await page.$('input[type="password"]')
await pw.click()
await pw.type('Test123!', { delay: 20 })

await Promise.all([
  page.click('button[type="submit"]').catch(() => page.keyboard.press('Enter')),
])

// Wait for navigation/SPA route change.
await new Promise((r) => setTimeout(r, 6000))
console.log('after login url:', page.url())

const state = await page.evaluate(() => ({
  title: document.title,
  bodyText: document.body.innerText.slice(0, 800),
  rootChildren: document.getElementById('root')?.children.length,
  html: document.documentElement.outerHTML.length,
}))
console.log('title:', state.title)
console.log('rootChildren:', state.rootChildren)
console.log('bodyText:', JSON.stringify(state.bodyText))

await page.screenshot({ path: 'after-login.png' })
console.log('---ERRORS---')
console.log(errors.join('\n') || '(none)')
await browser.close()
