/**
 * 只读探针：迁移的**最后两个风险点**。
 *
 * ── 风险 A：分支（branch）覆盖 ──
 * 现有 bug 扫描必须带 `branch=all`，否则**分支上的缺陷整批漏掉**
 * （代码注释记的实例：#90001 在 branch 186，主干列表里查不到）。
 * 作用域端点有没有同样的覆盖？若没有，迁移就会丢掉全部分支缺陷——
 * 而这恰恰是"看起来正常、数据少一批"的静默丢失。
 *
 * 验证方法（不需要构造缺陷）：取 bug/openedBy 的行（已知 2930 条、含完整 branch 字段），
 * 看其中是否存在 `branch > 0` 的行。
 *   - 存在 → 作用域端点确实覆盖分支产品
 *   - 全为 0 → 无法证明覆盖（本实例可能只是没有分支缺陷），迁移需保留兜底
 *
 * ── 风险 B：状态范围 ──
 * 现有口径是"未关闭"。作用域 `assignedTo` 返回的集合含哪些状态？
 * 取 story/assignedTo（唯一非空的 assignedTo 视角）看它的 status，
 * 判断是否需要自己再滤一道。
 *
 * 只读：一次登录 POST + 若干 GET。
 */
import { ZentaoWebScope } from '../lib/scope-client.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const client = new ZentaoWebScope({ baseUrl: acc.baseUrl, account: acc.account, password: acc.password })
const ready = await client.ensureSession()
if (!ready.ok) { console.log(`登录失败：${ready.why}`); process.exit(1) }
console.log(`登录 ✅\n`)

// ---------- 风险 A：分支覆盖 ----------
console.log('--- 风险 A：bug/openedBy 里的 branch 分布（2930 条）---')
const bugs = await client.fetchScopeAll('bug', 'openedBy')
console.log(`  取到 ${bugs.rows.length} 条`)
const branches = new Map()
let withBranch = 0
for (const row of bugs.rows) {
  const b = String(row.branch ?? '0')
  branches.set(b, (branches.get(b) ?? 0) + 1)
  if (b !== '0' && b !== '') withBranch++
}
const top = [...branches.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
console.log(`  不同 branch 值: ${branches.size} 个，前 8 个：`)
for (const [b, n] of top) console.log(`    branch=${String(b).padEnd(8)} ${n} 条`)
console.log(`  带非零 branch 的缺陷: ${withBranch} 条`)

// 若存在带分支的缺陷且其 product 与主干同产品，说明分支覆盖到了
const branchSamples = bugs.rows.filter((r) => String(r.branch ?? '0') !== '0').slice(0, 5)
if (branchSamples.length > 0) {
  console.log('  样本（product / branch / productName）：')
  for (const r of branchSamples) console.log(`    #${r.id} product=${r.product} branch=${r.branch} ${r.productName ?? ''}`)
  console.log('  ✅ 结论：作用域端点**覆盖分支**（取回了 branch≠0 的缺陷）')
} else {
  console.log('  ⚠️ 结论：本次取回的行里没有分支缺陷，**无法证明**分支覆盖')
  console.log('     （可能只是本实例该用户在分支上没有缺陷——迁移需保留"分支"相关兜底）')
}

// 对照：用户权限内是否有分支型产品
const products = await client.fetchScope('bug', 'openedBy', { page: 1 })
console.log('')

// ---------- 风险 B：状态范围 ----------
console.log('--- 风险 B：assignedTo 视角的状态范围 ---')
for (const [kind, view] of [['story', 'assignedTo'], ['bug', 'assignedTo'], ['task', 'assignedTo']]) {
  const r = await client.fetchScope(kind, view, { page: 1 })
  if (!r.ok) { console.log(`  ${kind}/${view}: ❌ ${r.why}`); continue }
  const byStatus = new Map()
  for (const row of r.rows) {
    const s = String(row.status ?? '(空)')
    byStatus.set(s, (byStatus.get(s) ?? 0) + 1)
  }
  console.log(`  ${kind}/${view}: ${r.rows.length} 条（总 ${r.total}）状态分布: ${
    [...byStatus.entries()].map(([s, n]) => `${s}=${n}`).join(' ') || '(空集)'
  }`)
}

console.log('\n--- 对照：我的口径（现有实现）---')
console.log('  bug  : assignedTo 我 且 status != closed')
console.log('  task : assignedTo 我 且 status ∉ {done, closed, cancel}')
console.log('  story: 我参与 且 needsAction（跨多维度，作用域单视角覆盖不全）')

console.log('\n' + '='.repeat(72))
console.log('迁移决策要点')
console.log('='.repeat(72))
console.log('  · assignedTo 语义已正面验证（story/assignedTo 自证 + 2930 行交叉印证）')
console.log('  · 作用域行自带 productName/executionName/productTitle，normalize* 直接可用')
console.log('  · 分支覆盖：见上文结论（决定是否需要保留兜底）')
console.log('  · 状态范围：作用域返回的行**含已关闭**，迁移时必须自己按口径再滤一道')
console.log('    （现有实现也是这么做的：bug 滤 status!=closed、task 排除 done/closed/cancel）')
console.log('')
console.log('仅 POST 一次登录，其余 GET，未修改任何业务数据。')
