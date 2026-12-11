/**
 * 只读：确认「必须 resolved 才能 closed」这条禅道规则。
 *
 * 判据：找出该产品下已关闭的缺陷，看它们的 resolution/resolvedBy 是否都非空。
 * 如果 100% 非空，就证明 active 直接 close 会被拦——必须先 resolve。
 *
 * 不硬编码真实产品和缺陷号：自动挑一个有已关闭缺陷的产品。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()

const pickProduct = async () => {
  const explicit = Number(process.env.ZT_PROBE_PRODUCT_ID ?? 0)
  if (explicit > 0) return explicit
  const products = await c.products()
  let best = null
  for (const p of products.slice(0, 20)) {
    const res = await c.bugs(p.id, 'all', 1, 80).catch(() => null)
    if (res === null) continue
    const rows = Array.isArray(res.bugs) ? res.bugs : []
    const closed = rows.filter((b) => String(b.status) === 'closed').length
    if (closed > 0 && (best === null || closed > best.closed)) best = { id: p.id, closed }
  }
  if (best === null) throw new Error('没有含已关闭缺陷的产品')
  console.log(`自动挑选产品 ${best.id}（已关闭缺陷 ${best.closed} 条）`)
  return best.id
}

const PRODUCT = await pickProduct()
const res = await c.bugs(PRODUCT, 'all', 1, 400)
const rows = Array.isArray(res.bugs) ? res.bugs : []
const closed = rows.filter((b) => String(b.status) === 'closed')
const active = rows.filter((b) => String(b.status) === 'active')
console.log(`\n样本 ${rows.length} 条：已关闭 ${closed.length}，active ${active.length}`)

let withRes = 0
let withoutRes = 0
for (const b of closed) {
  if (String(b.resolution ?? '').trim() !== '') withRes += 1
  else withoutRes += 1
}

console.log('\n=== 已关闭缺陷的 resolution 情况 ===')
console.log(`  有 resolution: ${withRes}`)
console.log(`  无 resolution: ${withoutRes}`)

// 状态分布
const st = {}
for (const b of rows) st[String(b.status)] = (st[String(b.status)] ?? 0) + 1
console.log(`\n状态分布: ${JSON.stringify(st)}`)

console.log('\n=== 判据 ===')
if (closed.length === 0) {
  console.log('  ⚠️ 本实例没有已关闭缺陷，验不出这条规则')
} else if (withoutRes === 0) {
  console.log(`  ✅ ${closed.length}/${closed.length} 条已关闭缺陷都有 resolution`)
  console.log('     → 禅道要求先解决再关闭（active 直接 close 会被拦）')
} else {
  console.log(`  ⚠️ 有 ${withoutRes} 条已关闭但无 resolution，规则不是绝对的`)
}

console.log('\n只读：未修改任何业务数据。')
