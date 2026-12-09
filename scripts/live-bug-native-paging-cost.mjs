/**
 * 只读探针：为「B 服务端真分页」测出**最小可能的单页成本**。
 *
 * 上面 live-bug-paging-perf.mjs 已证明：当前路由无论 limit 多小都全量扫
 * （limit=20 与 limit=1000 耗时/请求数几乎相同），因为它是"全量扫 → 本地筛 → 切片"。
 * 所以那个数字**不能**用来评价 B —— B 的卖点恰恰是不全量扫。
 *
 * 这里直接打禅道原生分页参数（pageID/recPerPage），测：
 *   - 单请求拿 20 条的真实耗时（B 的首屏成本下界）
 *   - 拿 1000 条、翻到第 2 页的耗时（B 换页成本）
 * 同时剥离「本地筛」这一步，因为 B 若不下推筛选条件，仍要自己筛。
 *
 * 目标产品**动态挑选**（见 live-bug-target.mjs），不硬编码真实产品 id。
 * 只读。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'
import { pickLargestProduct, targetProductFromEnv } from './live-bug-target.mjs'

const acc = loadSavedAccount()
const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()

const BIG = targetProductFromEnv() ?? (await pickLargestProduct(c, { status: 'all' })).id
const rowsOf = (payload) => {
  const raw = payload?.bugs
  return Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : []
}

const measure = async (label, url) => {
  const times = []
  let last = null
  for (let i = 0; i < 3; i += 1) {
    const t = Date.now()
    last = await c.request(url)
    times.push(Date.now() - t)
  }
  const rows = rowsOf(last)
  times.sort((a, b) => a - b)
  console.log(
    `   ${label.padEnd(42)} 中位 ${String(times[1]).padStart(4)} ms  ` +
    `[${times.map((x) => String(x).padStart(4)).join(', ')}]  行数 ${String(rows.length).padStart(4)}  ` +
    `recTotal=${last?.pager?.recTotal ?? '-'}`,
  )
  return rows.length
}

console.log('=== 禅道原生分页：单请求成本（3 次取中位）===')
console.log(`   产品 #${BIG}，browseType=all\n`)

await measure('B 首屏下界 recPerPage=20  pageID=1', `/products/${BIG}/bugs?browseType=all&branch=all&pageID=1&recPerPage=20`)
await measure('B 首屏     recPerPage=200 pageID=1', `/products/${BIG}/bugs?browseType=all&branch=all&pageID=1&recPerPage=200`)
await measure('B 首屏     recPerPage=1000 pageID=1', `/products/${BIG}/bugs?browseType=all&branch=all&pageID=1&recPerPage=1000`)
await measure('B 换页     recPerPage=1000 pageID=2', `/products/${BIG}/bugs?browseType=all&branch=all&pageID=2&recPerPage=1000`)
await measure('B 换页     recPerPage=1000 pageID=3', `/products/${BIG}/bugs?browseType=all&branch=all&pageID=3&recPerPage=1000`)

console.log('\n=== 对照：当前 A 路径（全量扫 → 缓存）===')
c.bugsCache = new (c.bugsCache.constructor)()
let t = Date.now()
const first = await c.bugs(BIG, 'all', 1, 1000)
const firstMs = Date.now() - t
t = Date.now()
const second = await c.bugs(BIG, 'all', 2, 1000)
const secondMs = Date.now() - t
console.log(`   首屏 page=1 → ${first.bugs.length} 条，${firstMs} ms`)
console.log(`   翻页 page=2 → ${second.bugs.length} 条，${secondMs} ms（缓存命中）`)

console.log('\n只读：仅 POST 一次登录，其余 GET，未修改任何业务数据。')
