/**
 * 只读：确认「解决版本」候选该用哪个分支取。
 *
 * 判据：`branch 0`（主干）返回的是该产品的**全量 build 合集**，
 * 而具体分支只回自己那几条。缺陷记录没有 `branch` 字段，
 * 所以解决版本应当用 branch 0 的合集。
 *
 * 不硬编码真实产品：自动挑一个有多个分支的产品。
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
  for (const p of products.slice(0, 15)) {
    const o = await c.createOptions(p.id, 0).catch(() => null)
    if (o && o.branches.length >= 2 && o.builds.length > 0) {
      console.log(`自动挑选产品 ${p.id}（${o.branches.length} 分支 / ${o.builds.length} 版本）`)
      return p.id
    }
  }
  throw new Error('没有多分支且有版本的产品')
}

const PRODUCT = await pickProduct()
const base = await c.createOptions(PRODUCT, 0)

console.log(`\n=== 各分支的 build 数（判据：branch 0 是否为全量合集）===`)
console.log(`  branch 0(主干): ${base.builds.length} 个`)
for (const b of base.branches) {
  if (b.id === 0) continue
  const o = await c.createOptions(PRODUCT, b.id)
  console.log(`  branch ${String(b.id).padStart(3)}: ${String(o.builds.length).padStart(3)} 个`)
}

// 验证：主干是否真的覆盖了其它分支的 build
const mainIds = new Set(base.builds.map((b) => String(b.id)))
let covered = 0
let total = 0
for (const b of base.branches) {
  if (b.id === 0) continue
  const o = await c.createOptions(PRODUCT, b.id)
  for (const item of o.builds) {
    total += 1
    if (mainIds.has(String(item.id))) covered += 1
  }
}
console.log(`\n=== 覆盖判据 ===`)
console.log(`  其它分支的 build 共 ${total} 个，其中 ${covered} 个能在主干里找到`)
console.log(`  → ${total > 0 && covered === total ? '✅ 主干是全量合集，解决版本用它正确' : '⚠️ 主干不完整，需要按分支取'}`)

console.log('\n=== 主干 builds 前 6 个（注意名字带分支前缀）===')
base.builds.slice(0, 6).forEach((b) => console.log(`  ${b.id} → ${b.name}`))

console.log('\n只读：未修改任何业务数据。')
