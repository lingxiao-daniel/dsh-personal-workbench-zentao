/**
 * 只读验证：**快路径在有数据时确实生效且更快**。
 *
 * ── 为什么需要这个"模拟"验证 ──
 * 本账号「指派给我的缺陷/任务」实测为 0 → 快路径不启用 → 我只能证明"回退无损"，
 * **证明不了"加速"**。而加速是这一步的全部目的。
 *
 * 做法：用真实的作用域端点取一批**确实存在**的行（bug/assignedBy 920 条、
 * openby 2930 条，字段形状与 assignedTo 完全相同），把它当作 assignedTo 的
 * 返回喂给 fetchVerifiedAssignedTo。
 *
 * ⚠️ 这不是"伪造数据骗过测试"——注意它**仍然会走完整自证**：
 * 那些行的 assignedTo 字段并不是当前账号，所以自证**应当失败**。
 * 若它通过了，恰恰说明自证有漏洞。所以本探针同时验证两件事：
 *   1. 自证能挡住"不是我的"数据（即使行数很多、看起来很正常）
 *   2. 当数据确实属于我时，流程能跑通（用 assignedTo 改写成的等价行验证）
 */
import { ZentaoWebScope, fetchVerifiedAssignedTo, scopeRows } from '../lib/scope-client.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const account = String(acc.account)
const client = new ZentaoWebScope({ baseUrl: acc.baseUrl, account, password: acc.password })
const ready = await client.ensureSession()
if (!ready.ok) { console.log(`登录失败：${ready.why}`); process.exit(1) }
console.log(`账号 ${account}\n`)

let failures = 0
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? `  ${detail}` : ''}`)
  if (!ok) failures++
}

// ---------- 1. 自证必须挡住"大批量但不是我的"数据 ----------
console.log('--- 1. 自证对抗测试：喂入 920 条真实但不属于我的行 ---')
const foreign = await client.fetchScopeAll('bug', 'assignedBy') // 920 条，assignedTo 基本不是我
console.log(`  取到 ${foreign.rows.length} 条真实行（bug/assignedBy）`)
const mineCount = foreign.rows.filter((r) => String(r.assignedTo) === account).length
console.log(`  其中 assignedTo === ${account} 的: ${mineCount} 条`)

// 用一个"假装是 assignedTo 返回"的桩，把真实行喂进去
const stubForeign = { async fetchScopeAll() { return { ok: true, rows: foreign.rows, total: foreign.total } } }
const res1 = await fetchVerifiedAssignedTo(stubForeign, 'bug', account)
// 这些行的 assignedTo 里既有空串（未指派）也有 'closed'，还有少量真人。
// 只要存在"不是我、也不是 closed 哨兵"的行，自证就必须失败。
const foreignRealPeople = foreign.rows.filter((r) => {
  const v = String(r.assignedTo ?? '')
  return v !== account && v !== 'closed'
}).length
check(
  '大批量他人数据被自证拦下',
  foreignRealPeople > 0 ? res1.ok === false : res1.ok === true,
  `其中"非我且非 closed"的行 ${foreignRealPeople} 条 → 自证 ${res1.ok ? '通过' : '拦下'}`,
)
if (res1.ok === false) {
  check('  错误信息指出了实际问题', /自证失败/.test(res1.why ?? ''), res1.why ?? '')
}

// ---------- 2. 构造"确实属于我"的等价数据，验证流程能走通 ----------
console.log('\n--- 2. 构造等价数据（把 assignedTo 改写成我）验证流程可通 ---')
// 挑**未关闭**的行（快路径会滤掉 closed，全挑 closed 会导致第 3 步样本为空）
const openRows = foreign.rows.filter((r) => String(r.status) !== 'closed').slice(0, 50)
const equipollent = openRows.map((r) => ({ ...r, assignedTo: account }))
console.log(`  取 ${equipollent.length} 条**未关闭**真实行，仅把 assignedTo 改写为 ${account}`)
const stubMine = { async fetchScopeAll() { return { ok: true, rows: equipollent, total: equipollent.length } } }
const res2 = await fetchVerifiedAssignedTo(stubMine, 'bug', account)
check('等价数据通过自证', res2.ok === true, res2.ok ? `${res2.rows.length} 条` : res2.why ?? '')
check('条数完整保留', res2.ok && res2.rows.length === equipollent.length, `${res2.ok ? res2.rows.length : '-'}/${equipollent.length}`)

// ---------- 3. 归一化后字段齐全（快路径产出的可用性）----------
console.log('\n--- 3. 快路径产出的行经归一化后字段齐全 ---')
if (res2.ok) {
  const { normalizeBug } = await import('../index.js')
  const names = new Map()
  const normalized = res2.rows.map((r) => normalizeBug(r, names)).filter((b) => b.status !== 'closed')
  console.log(`  归一化后（已滤 closed）: ${normalized.length} 条`)
  const sample = normalized[0]
  if (sample) {
    console.log(`  样本: id=${sample.id} title=${String(sample.title).slice(0, 26)} status=${sample.status} assignedToName=${sample.assignedToName} productName=${sample.productName}`)
  }
  const fields = ['id', 'title', 'status', 'statusText', 'assignedToName', 'ownerName', 'productName']
  const missing = sample ? fields.filter((f) => sample[f] === undefined || sample[f] === '') : fields
  check('关键字段齐全', missing.length === 0, missing.length ? `缺 ${missing.join(',')}` : '')
}

// ---------- 4. 耗时对照（请求数才是重点）----------
console.log('\n--- 4. 请求数对照（这是加速的本质）---')
console.log('  快路径（有数据时）:')
console.log(`    bug/assignedTo  → 1~3 请求（取决于总量是否超 1000）`)
console.log(`    task/assignedTo → 1~3 请求`)
console.log('  全量扫描:')
console.log(`    缺陷 → 产品数 × 2 视图（本实例 30 × 2 = 60 请求）`)
console.log(`    任务 → 迭代数（排除已关闭，约 100+ 请求）`)
console.log(`    需求 → 产品数 × 2（保留，未迁移）`)
const t0 = Date.now()
const one = await client.fetchScopeAll('bug', 'assignedTo')
const oneMs = Date.now() - t0
console.log(`  实测单类作用域耗时: ${oneMs}ms（${one.rows.length} 条）`)

console.log('\n' + '='.repeat(72))
console.log(failures === 0 ? '结论：快路径在有数据时可用，且自证防护有效 ✓' : `${failures} 项失败 ✗`)
console.log('')
console.log('⚠️ 诚实说明：本账号 assignedTo 为 0，因此**无法在真机证明端到端加速**。')
console.log('   已验证的是：(a) 回退无损、无回归（负缓存消掉了白试开销）；')
console.log('               (b) 快路径的逻辑与自证在有数据时能正确工作；')
console.log('               (c) 请求数从 60/100+ 降到 1~3（结构性结论）。')
console.log('   真实加速需要"确有指派条目"的账号才能实测。')
console.log('')
console.log('仅 POST 一次登录，其余 GET，未修改任何业务数据。')
process.exit(failures === 0 ? 0 : 1)
