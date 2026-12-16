import puppeteer from 'puppeteer-core'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://localhost:5174'
const [,, code = '434343', password = 'Test123!'] = process.argv

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] })
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900 })
await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 })
const ins = await page.$$('input')
await ins[0].click()
await page.keyboard.type(code, { delay: 10 })
const pw = (await page.$('input[type="password"]')) ?? ins[ins.length - 1]
await pw.click()
await pw.type(password, { delay: 10 })
await page.click('button[type="submit"]').catch(() => {})
await new Promise((r) => setTimeout(r, 4000))
console.log('on:', page.url())
const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')))
console.log(links.join('\n'))
await browser.close()
