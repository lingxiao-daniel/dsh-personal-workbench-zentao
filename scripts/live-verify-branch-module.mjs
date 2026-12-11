/**
 * 只读验证：createOptions(productID, branchID) 的 branch/module 级联。
 *
 * 目标产品**动态挑选**（不硬编码真实产品 ID）：
 * 默认取模块数最多的那个产品——模块多才验得出"不同分支模块集不同"这件事。
 * 需要指定时用环境变量 `ZT_PROBE_PRODUCT_ID`。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()

/** 挑一个"分支多且模块多"的产品：分支数是级联验证的前提。 */
const pickProduct = async () => {
  const explicit = Number(process.env.ZT_PROBE_PRODUCT_ID ?? 0)
  if (explicit > 0) return explicit
  const products = await c.products()
  let best = null
  for (const p of products.slice(0, 12)) {
    const o = await c.createOptions(p.id, 0).catch(() => null)
    if (o === null) continue
    const score = o.branches.length * 1000 + o.modules.length
    if (best === null || score > best.score) best = { id: p.id, score, branches: o.branches.length, modules: o.modules.length }
  }
  if (best === null) throw new Error('没有可用产品')
  console.log(`自动挑选产品 ${best.id}（${best.branches} 个分支 / ${best.modules} 个模块）`)
  return best.id
}

const PRODUCT = await pickProduct()
const base = await c.createOptions(PRODUCT, 0)
console.log(`\n=== 产品 ${PRODUCT} / 分支 0(主干) ===`)
console.log(`  branches=${base.branches.length} projects=${base.projects.length} executions=${base.executions.length} builds=${base.builds.length} modules=${base.modules.length}`)

console.log('\n=== 分支列表 ===')
base.branches.forEach((b) => console.log(`  ${b.id}: ${b.name}`))

console.log('\n=== 各分支的 模块数 / 版本数（验证级联真的生效）===')
const counts = []
for (const b of base.branches) {
  const o = await c.createOptions(PRODUCT, b.id)
  counts.push(o.modules.length)
  console.log(`  branch ${String(b.id).padStart(3)} ${b.name.padEnd(18)} modules=${String(o.modules.length).padStart(3)} builds=${String(o.builds.length).padStart(3)}`)
}
const distinct = new Set(counts).size
console.log(`\n  判据：各分支模块数是否互不相同 → ${distinct > 1 ? '✅ 是，级联真实生效' : '⚠️ 全相同，本实例验不出级联'}`)

// 取模块最多的那个分支看内容
const richest = base.branches
  .map((b, i) => ({ b, n: counts[i] }))
  .sort((x, y) => y.n - x.n)[0]
const top = await c.createOptions(PRODUCT, richest.b.id)
console.log(`\n=== 模块最多的分支 ${richest.b.id} "${richest.b.name}" 前 8 条 ===`)
top.modules.slice(0, 8).forEach((m) => console.log(`  ${m.id} → ${m.path}`))

console.log('\n=== 确认 0 是根节点（可选"不指定模块"）===')
console.log('  ', JSON.stringify(top.modules.find((m) => m.id === '0')))

console.log('\n=== 缓存 ===')
const t = Date.now()
await c.createOptions(PRODUCT, richest.b.id)
console.log(`  二次调用: ${Date.now() - t}ms`)

console.log('\n只读：未修改任何业务数据。')
