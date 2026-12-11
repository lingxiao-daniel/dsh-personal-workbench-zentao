/**
 * 只读核对：哪些字段网页端标了 required，以及「影响版本」的候选形态。
 * 这决定 UI 上该给哪些字段加必填、以及 module 能不能传 0。
 *
 * 不硬编码真实产品 ID：默认自动挑第一个能打开提单页的产品，
 * 也可用 `ZT_PROBE_PRODUCT_ID` 指定。
 */
import { ZentaoWebScope } from '../lib/scope-client.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const w = new ZentaoWebScope({ baseUrl: acc.baseUrl, account: acc.account, password: acc.password, cookies: acc.cookie })
const ready = await w.ensureSession()
if (!ready.ok) { console.log('登录失败:', ready.why); process.exit(1) }

/** 挑一个能打开提单页的产品。 */
const pickProduct = async () => {
  const explicit = Number(process.env.ZT_PROBE_PRODUCT_ID ?? 0)
  if (explicit > 0) return explicit
  const products = await fetch(`${w.webRoot}/product-browse-0-id_desc-0-50-1.json`, {
    headers: { Cookie: w.jar.header(), 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(25000),
  }).then((r) => r.text()).then((t) => {
    try {
      const o = JSON.parse(t)
      const d = typeof o.data === 'string' ? JSON.parse(o.data) : o.data
      return Object.keys(d?.products ?? {}).map(Number).filter((n) => n > 0)
    } catch { return [] }
  }).catch(() => [])
  for (const pid of products) {
    const probe = await fetch(`${w.webRoot}/bug-create-${pid}.html`, {
      headers: { Cookie: w.jar.header(), 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(20000),
    }).then((r) => r.text()).catch(() => '')
    if (probe.includes('form-bug-create')) {
      console.log(`自动挑选产品 ${pid}`)
      return pid
    }
  }
  throw new Error('没有能打开提单页的产品')
}

const PRODUCT = await pickProduct()
const res = await fetch(`${w.webRoot}/bug-create-${PRODUCT}.html`, {
  headers: { Cookie: w.jar.header(), 'User-Agent': 'Mozilla/5.0' },
  signal: AbortSignal.timeout(30000),
})
const html = await res.text()

console.log('=== 全部 form-group 的 required 状态 ===')
const re = /<div class="(form-group[^"]*)"[^>]*data-name="([^"]+)"/g
let m
const required = []
const optional = []
while ((m = re.exec(html)) !== null) {
  const name = m[2]
  if (/\brequired\b/.test(m[1])) required.push(name)
  else optional.push(name)
}
console.log(`  必填(${required.length}): ${required.join(', ')}`)
console.log(`  可选(${optional.length}): ${optional.join(', ')}`)

console.log('\n=== openedBuild 是否真的 required ===')
const obIdx = html.indexOf('data-name="openedBuild"')
if (obIdx >= 0) {
  const seg = html.slice(obIdx, obIdx + 900).replace(/\s+/g, ' ')
  const req = seg.match(/"required":(true|false)/)
  console.log('  picker required =', req ? req[1] : '(未找到)')
  console.log('  ' + seg.slice(0, 420))
}

console.log('\n=== module 的 items 前 6 条（确认 0 是根）===')
const modIdx = html.indexOf('data-name="module"')
const modSeg = html.slice(modIdx, modIdx + 1400)
const items = modSeg.match(/"items":\[(.*?)\]/)
if (items) {
  const pairs = [...items[1].matchAll(/\{"text":"([^"]*)","value":"([^"]*)"/g)].slice(0, 6)
  pairs.forEach((p) => console.log(`  value=${p[2]} text=${p[1].replace(/\\\//g, '/')}`))
}
