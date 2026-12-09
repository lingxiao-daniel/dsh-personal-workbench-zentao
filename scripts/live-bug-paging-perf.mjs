/**
 * 只读探针：为「A 前端循环翻页」vs「B 服务端真分页」给出**实测**性能数据。
 *
 * 先纠正一个前提（读代码发现的）：`paged()` 本身已经会翻页到 50 页，
 * 所以大产品的全部条目**已经全部从禅道取回来了**，
 * 超出单页上限的部分是 `pageOf()` 里 `list.slice(0, limit)` 丢掉的，不是没取。
 * 这决定了 A/B 的对比维度——真正要测的是「禅道往返」而不是「切片」。
 *
 * 测三件事：
 *   1. 单个大产品（all 视图）真实耗时与请求数
 *   2. `bugs()` 路由在不同 limit 下的耗时（验证服务端是否每次都在重扫）
 *   3. 缓存命中后的耗时（决定「前端多翻几页」的实际代价）
 *
 * 目标产品**动态挑选**（见 live-bug-target.mjs），不硬编码真实产品 id。
 * 全部只读。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'
import { pickLargestProduct, targetProductFromEnv } from './live-bug-target.mjs'

const acc = loadSavedAccount()
const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()
await c.products()

// 统计真实 HTTP 往返数：包一层 request，不改行为。
let calls = 0
let httpMs = 0
const orig = c.request.bind(c)
c.request = async (...args) => {
  calls += 1
  const t = Date.now()
  try {
    return await orig(...args)
  } finally {
    httpMs += Date.now() - t
  }
}
const reset = () => { calls = 0; httpMs = 0 }

const BIG = targetProductFromEnv() ?? (await pickLargestProduct(c, { status: 'all' })).id

console.log(`=== 1. 单产品 / all（大产品）底层扫描 ===`)
reset()
let t = Date.now()
const raw = await c.paged(`/products/${BIG}/bugs?browseType=all&branch=all`, 'bugs', { size: 1000 })
const scanMs = Date.now() - t
console.log(`   取回 ${raw.length} 条，耗时 ${scanMs} ms，请求 ${calls} 次，纯 HTTP ${httpMs} ms`)

console.log('\n=== 2. 路由 bugs() 在不同 limit 下（清缓存后各测一次）===')
for (const limit of [20, 200, 1000]) {
  // 清掉该 key 的缓存，强制重扫，暴露「服务端是否每次都全量扫」
  c.bugsCache = new (c.bugsCache.constructor)()
  reset()
  t = Date.now()
  const res = await c.bugs(BIG, 'all', 1, limit)
  const ms = Date.now() - t
  console.log(
    `   limit=${String(limit).padStart(4)} → 返回 ${res.bugs.length} 条, recTotal=${res.pager.recTotal}, ` +
    `耗时 ${ms} ms, 请求 ${calls} 次`,
  )
}

console.log('\n=== 3. 缓存命中（同一 limit 连打两次）===')
c.bugsCache = new (c.bugsCache.constructor)()
reset()
t = Date.now()
await c.bugs(BIG, 'all', 1, 1000)
const first = Date.now() - t
reset()
t = Date.now()
const again = await c.bugs(BIG, 'all', 1, 1000)
const second = Date.now() - t
console.log(`   首次 ${first} ms（请求 ${calls} 次 → 已重置统计，第二次见下）`)
console.log(`   二次 ${second} ms，返回 ${again.bugs.length} 条`)
console.log(`   结论：同一 key 的重复请求 ${second < 50 ? '命中缓存，几乎免费' : '仍在重扫'}`)

console.log('\n=== 4. 翻页代价：模拟前端「第2页」请求 ===')
reset()
t = Date.now()
const page2 = await c.bugs(BIG, 'all', 2, 1000)
const p2ms = Date.now() - t
console.log(`   page=2 limit=1000 → 返回 ${page2.bugs.length} 条, 耗时 ${p2ms} ms, 请求 ${calls} 次`)
console.log(`   （若 ≈0ms 且 0 请求，说明服务端全量已在缓存里，前端多翻一页几乎不花钱）`)

console.log('\n只读：仅 POST 一次登录，其余 GET，未修改任何业务数据。')
