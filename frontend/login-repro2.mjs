import puppeteer from 'puppeteer-core'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const [,, code, password] = process.argv

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] })
const page = await browser.newPage()
await page.setViewport({ width: 1280, height: 900 })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`) })
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}\n${(e.stack||'').split('\n').slice(0,8).join('\n')}`))
page.on('requestfailed', (r) => errors.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`))

await page.goto('http://localhost:5173/login', { waitUntil: 'networkidle2', timeout: 30000 })
const codeInput = (await page.$$('input'))[0]
await codeInput.click()
await page.keyboard.type(code, { delay: 20 })
const pw = await page.$('input[type="password"]')
await pw.click()
await pw.type(password, { delay: 15 })
await page.click('button[type="submit"]').catch(() => page.keyboard.press('Enter'))
await new Promise((r) => setTimeout(r, 8000))
console.log('url:', page.url())
const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 500))
console.log('body:', JSON.stringify(bodyText))
console.log('---ERRORS---')
console.log(errors.join('\n') || '(none)')
await page.screenshot({ path: `after-login-${code}.png` })
await browser.close()
