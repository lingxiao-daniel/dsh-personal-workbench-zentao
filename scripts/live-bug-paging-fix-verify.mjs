/**
 * 只读验证：方案 A 落地后，超出单页上限的那些条目**能否被真正取到**。
 *
 * 这个探针刻意**不复用** client.js 的 React 组件（那要在浏览器里跑），
 * 而是按 client.js 里那段翻页逻辑**同样的契约**直接打路由：
 *   page=1&limit=1000 → page=2&limit=1000 → … 直到取满 pager.recTotal
 *
 * 判据：
 *   - 循环取到的总数 == 服务端 recTotal
 *   - 且 > 单页上限（证明第 1001 条起确实可达）
 *   - 无重复 id
 *
 * 目标产品**动态挑选**（见 live-bug-target.mjs），不硬编码真实产品 id。
 * 若实例里没有超过单页上限的产品，会明确报"无法复现"而不是假装通过。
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

const PAGE_SIZE = 1000
// 必须挑一个"作用域内超过单页上限"的产品，否则这个探针证明不了任何事。
// 动态挑选时按 recTotal 取最大；若最大也没超过 1000，说明本实例复现不了。
const BIG = targetProductFromEnv() ?? (await pickLargestProduct(c, { status: 'all' })).id
const status = 'all'
const MAX_PAGES = 50

// 统计真实 HTTP 往返：验证"第 2 页是缓存命中"这个前提。
let calls = 0
const orig = c.request.bind(c)
c.request = async (...args) => { calls += 1; return orig(...args) }

/**
 * 清掉缺陷列表缓存。
 *
 * 必须做：上面的 pickLargestProduct 为了拿 recTotal 调过 `c.bugs(...)`，
 * 会把该 (账号,产品,视图) 的结果**灌进缓存**。不清就直接计时，
 * 两个阶段都会读成 0ms / 0 请求——数字看着漂亮，实际什么都没测到。
 * 这类"测量工具自己把被测对象预热了"的坑，比测不准更糟：它会伪造结论。
 */
const clearBugCache = () => { c.bugsCache = new (c.bugsCache.constructor)() }

console.log('=== 修复前（只取第 1 页）===')
clearBugCache()
calls = 0
let t = Date.now()
const before = await c.bugs(BIG, status, 1, PAGE_SIZE)
const beforeMs = Date.now() - t
console.log(`   前端 request 次数 1，服务端 handler 内 request 次数 ${calls}`)
console.log(`   返回 ${before.bugs.length} 条，recTotal=${before.pager.recTotal}，耗时 ${beforeMs} ms`)
console.log(`   → 第 ${before.bugs.length + 1} ~ ${before.pager.recTotal} 条无法到达\n`)

console.log('=== 修复后（循环取满，模拟 client.js 的新逻辑）===')
const collected = []
const seen = new Set()
let recTotal = 0
clearBugCache()
calls = 0
t = Date.now()
let pageID = 1
for (; pageID <= MAX_PAGES; pageID += 1) {
  const res = await c.bugs(BIG, status, pageID, PAGE_SIZE)
  if (pageID === 1) recTotal = res.pager.recTotal
  const rows = res.bugs ?? []
  for (const bug of rows) {
    const id = Number(bug.id)
    if (seen.has(id)) continue
    seen.add(id)
    collected.push(bug)
  }
  if (rows.length === 0) break
  if (recTotal > 0 && collected.length >= recTotal) break
  if (rows.length < PAGE_SIZE) break
}
const afterMs = Date.now() - t

console.log(`   实际翻页 ${pageID} 页（循环请求 ${pageID} 次），服务端 handler 内 request 次数 ${calls}`)
console.log(`   取到 ${collected.length} 条，recTotal=${recTotal}，耗时 ${afterMs} ms`)
console.log(`   去重后唯一 id ${seen.size} 个`)

console.log('\n=== 判据 ===')
const ok = collected.length === recTotal && collected.length > before.bugs.length
console.log(`   取满 recTotal（${collected.length} == ${recTotal}）: ${collected.length === recTotal ? '✅' : '❌'}`)
console.log(`   多于修复前（${collected.length} > ${before.bugs.length}）: ${collected.length > before.bugs.length ? '✅' : '❌'}`)
console.log(`   无重复 id: ${seen.size === collected.length ? '✅' : '❌'}`)
console.log(`   总体: ${ok ? '✅ 方案 A 生效' : '❌ 仍未取满'}`)

const oldIds = new Set(before.bugs.map((b) => Number(b.id)))
const newly = collected.filter((b) => !oldIds.has(Number(b.id)))
console.log(`\n=== 新增可达的 ${newly.length} 条（旧实现看不到）===`)
// 只打印**条数与状态分布**，不打印编号与标题：
// 这些是真实业务数据，探针的输出会进终端回滚 / CI 日志 / 聊天记录。
// 要确认"确实多拿到了条目"，条数与状态分布已经足够，不需要内容本身。
const byStatus = {}
for (const b of newly) {
  const k = String(b.statusText ?? b.status ?? '')
  byStatus[k] = (byStatus[k] ?? 0) + 1
}
console.log(`   状态分布: ${JSON.stringify(byStatus)}`)
console.log('   （刻意不打印编号与标题：真实业务内容不该出现在任何输出里）')

console.log('\n只读：仅 POST 一次登录，其余 GET，未修改任何业务数据。')
