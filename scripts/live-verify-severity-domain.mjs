/**
 * 只读交叉验证：用真实缺陷数据验证 severity / pri 的**实际取值域**。
 *
 * 禅道页面给的枚举是：
 *   severity: {"0":"","2":"严重","3":"较大","4":"一般","5":"较小"}
 *   pri:      {"1":"P0","2":"P1","3":"P2"}
 *
 * 如果代码里写的是 1-4 的 severity、1-4 的 pri，那和真实数据对不上。
 * 这里统计真实缺陷的取值分布来确认。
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
  for (const p of products.slice(0, 20)) {
    const r = await c.bugs(p.id, 'all', 1, 40).catch(() => null)
    if (r && Array.isArray(r.bugs) && r.bugs.length >= 20) {
      console.log(`自动挑选产品 ${p.id}（${r.bugs.length}+ 条缺陷）`)
      return p.id
    }
  }
  throw new Error('没有样本足够的产品')
}

const PRODUCT = await pickProduct()
const res = await c.bugs(PRODUCT, 'all', 1, 300)
const rows = Array.isArray(res.bugs) ? res.bugs : []
console.log(`样本：产品 ${PRODUCT} 的缺陷 ${rows.length} 条\n`)

const count = (pick) => {
  const m = new Map()
  for (const b of rows) {
    const v = String(pick(b) ?? '')
    m.set(v, (m.get(v) ?? 0) + 1)
  }
  return [...m.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))
}

console.log('=== severity 原始值分布 ===')
for (const [v, n] of count((b) => b.severity)) console.log(`  severity=${JSON.stringify(v)}  x${n}`)

console.log('\n=== pri 原始值分布 ===')
for (const [v, n] of count((b) => b.pri)) console.log(`  pri=${JSON.stringify(v)}  x${n}`)

console.log('\n=== 归一化后的 severityText（插件当前映射）===')
for (const [v, n] of count((b) => b.severityText)) console.log(`  ${JSON.stringify(v)}  x${n}`)

console.log('\n=== 归一化后的 priText ===')
for (const [v, n] of count((b) => b.priText)) console.log(`  ${JSON.stringify(v)}  x${n}`)

console.log('\n只读：未修改任何业务数据。')
